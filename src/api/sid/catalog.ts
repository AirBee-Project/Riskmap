import type { DiskValueType } from "@airbee-project/spatial-id/collection/http";

/** 数値として読めない型（empty, boolean, string, 列挙型）は色に変換できないので扱わない */
export type NumericValueType = Extract<
  DiskValueType,
  | "uint8"
  | "uint16"
  | "uint32"
  | "uint64"
  | "int8"
  | "int16"
  | "int32"
  | "int64"
>;

export type SidTable = {
  id: string;
  name: string;
  description: string;
  /** Worker からも読めるよう絶対URLにしてある */
  url: string;
  valueType: NumericValueType;
};

/** 最大ズーム。ファイルに記録された ID の細かさに合わせる */
export const SID_MAX_ZOOM = 25;

/**
 * 中継せずに直接読む。配信元は HTTP/2 に対応しているので、同時に多くの Range 要求を出せる。
 * CORS を許可しているので、並列実行に要る COEP: require-corp の下でも読める
 */
const BASE_URL = "https://s3.airbee.jp/public";

export const SID_TABLES: readonly SidTable[] = [
  {
    id: "sample",
    name: "サンプル（東京駅周辺）",
    description: "data/sample-sid が書き出す確認用のデータ。中心ほど値が高い円",
    url: new URL("/sample/tokyo_sample.sid", self.location.origin).href,
    valueType: "uint8",
  },
  {
    id: "tokyo-bldg",
    name: "東京23区 建物リスク",
    description: "PLATEAU の建物から求めた、23区のリスク値",
    url: `${BASE_URL}/tokyo_23ku_risk.bldg.sid`,
    valueType: "uint8",
  },
  {
    id: "tokyo-tran",
    name: "東京23区 交通リスク",
    description: "PLATEAU の道路・鉄道から求めた、23区のリスク値",
    url: `${BASE_URL}/tokyo_23ku_risk.tran.sid`,
    valueType: "uint8",
  },
];

export const findSidTable = (id: string): SidTable | undefined =>
  SID_TABLES.find((table) => table.id === id);

/** 起動時のグラフが読むファイル。配信中のものを足すときはここに並べる */
export const DEFAULT_SOURCE_IDS: readonly string[] = ["sample"];
