use std::fmt;

/// 書き出しの対象にする通信方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Radio {
    Lte,
    Nr,
}

impl Radio {
    pub const ALL: [Self; 2] = [Self::Lte, Self::Nr];

    fn parse(s: &str) -> Option<Self> {
        match s {
            "LTE" => Some(Self::Lte),
            "NR" => Some(Self::Nr),
            _ => None,
        }
    }
}

impl fmt::Display for Radio {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Lte => "lte",
            Self::Nr => "nr",
        })
    }
}

/// 回線を持つ携帯電話会社。サブブランドや MVNO の計測は回線元の PLMN で記録される。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Carrier {
    Docomo,
    Au,
    Softbank,
    Rakuten,
}

impl Carrier {
    pub const ALL: [Self; 4] = [Self::Docomo, Self::Au, Self::Softbank, Self::Rakuten];

    pub fn from_plmn(mcc: u16, mnc: u16) -> Option<Self> {
        match (mcc, mnc) {
            (440, 10) => Some(Self::Docomo),
            (440, 11) => Some(Self::Rakuten),
            (440, 20) => Some(Self::Softbank),
            (440, 50 | 51 | 54 | 78) => Some(Self::Au),
            _ => None,
        }
    }
}

impl fmt::Display for Carrier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Docomo => "docomo",
            Self::Au => "au",
            Self::Softbank => "softbank",
            Self::Rakuten => "rakuten",
        })
    }
}

/// 会社と通信方式の組。1組が1つの .sid になる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Layer {
    pub carrier: Carrier,
    pub radio: Radio,
}

impl Layer {
    pub fn file_name(self) -> String {
        format!("{}-{}.sid", self.carrier, self.radio)
    }
}

/// OpenCelliD の 1 行（1 セル）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cell {
    pub radio: Radio,
    pub mcc: u16,
    pub mnc: u16,
    pub lon: f64,
    pub lat: f64,
    pub range_m: f64,
    pub samples: u32,
    /// 平均の受信電力 (dBm)。記録のない行は `None`
    pub signal_dbm: Option<i16>,
}

impl Cell {
    /// .sid で「強さ不明」を表す値。受信電力は負なので実測値と重ならない
    pub const UNKNOWN_SIGNAL: i16 = 0;

    /// 実測としてありうる受信電力の範囲。外れた値は ASU など別単位の誤記録として捨てる
    const SIGNAL_RANGE: std::ops::RangeInclusive<i16> = -150..=-20;

    /// CSV の 1 行を読む。対象外の方式や壊れた行は `None`。
    ///
    /// 列は radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,created,updated,averageSignal。
    pub fn parse(line: &str) -> Option<Self> {
        let cols: Vec<&str> = line.trim_end().split(',').collect();
        if cols.len() < 14 {
            return None;
        }
        let signal = cols[13].parse::<i16>().ok();
        Some(Self {
            radio: Radio::parse(cols[0])?,
            mcc: cols[1].parse().ok()?,
            mnc: cols[2].parse().ok()?,
            lon: cols[6].parse().ok().filter(|v: &f64| v.is_finite())?,
            lat: cols[7].parse().ok().filter(|v: &f64| v.is_finite())?,
            range_m: cols[8].parse().ok()?,
            samples: cols[9].parse().ok()?,
            signal_dbm: signal.filter(|s| Self::SIGNAL_RANGE.contains(s)),
        })
    }

    pub fn carrier(&self) -> Option<Carrier> {
        Carrier::from_plmn(self.mcc, self.mnc)
    }

    pub fn layer(&self) -> Option<Layer> {
        Some(Layer {
            carrier: self.carrier()?,
            radio: self.radio,
        })
    }

    /// 重なる場所でどちらの値を残すかの順位。大きいほうが残る。強さの分かるセルは不明より優先する。
    pub fn priority(&self) -> (bool, i16) {
        (
            self.signal_dbm.is_some(),
            self.signal_dbm.unwrap_or(i16::MIN),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROW: &str = "LTE,440,10,1234,5678,100,139.767,35.681,850,12,1,1600000000,1700000000,-95";

    /// 列の並びどおりに値を読み取れる
    #[test]
    fn parse_reads_columns_in_order() {
        let cell = Cell::parse(ROW).unwrap();
        assert_eq!(cell.radio, Radio::Lte);
        assert_eq!((cell.mcc, cell.mnc), (440, 10));
        assert_eq!((cell.lon, cell.lat), (139.767, 35.681));
        assert_eq!(cell.range_m, 850.0);
        assert_eq!(cell.samples, 12);
        assert_eq!(cell.signal_dbm, Some(-95));
    }

    /// 強さが 0・空・範囲外なら不明として扱う
    #[test]
    fn parse_treats_invalid_signal_as_unknown() {
        for signal in ["0", "", "31", "-3000"] {
            let line = format!("{},{signal}", ROW.rsplit_once(',').unwrap().0);
            let cell = Cell::parse(&line).unwrap();
            assert_eq!(cell.signal_dbm, None, "{signal}");
        }
    }

    /// 見出し行・対象外の方式・列不足は読まない
    #[test]
    fn parse_skips_non_target_rows() {
        let header = "radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,created,updated,averageSignal";
        assert!(Cell::parse(header).is_none());
        assert!(Cell::parse(&ROW.replacen("LTE", "GSM", 1)).is_none());
        assert!(Cell::parse("LTE,440,10,1,2").is_none());
    }

    /// 不明は既知より先、既知は弱い順に並ぶ
    #[test]
    fn priority_orders_unknown_then_weak_to_strong() {
        let mut cells: Vec<Cell> = ["-80", "0", "-110"]
            .iter()
            .map(|s| Cell::parse(&format!("{},{s}", ROW.rsplit_once(',').unwrap().0)).unwrap())
            .collect();
        cells.sort_by_key(Cell::priority);
        let signals: Vec<Option<i16>> = cells.iter().map(|c| c.signal_dbm).collect();
        assert_eq!(signals, [None, Some(-110), Some(-80)]);
    }
}
