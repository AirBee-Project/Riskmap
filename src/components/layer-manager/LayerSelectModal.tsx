import { useEffect } from "react";
import { listAllTables } from "../../api/kasane/api";
import { isKasaneConfigured } from "../../api/kasane/config";
import type { TableDataType, TableRef } from "../../api/kasane/types";
import { useLayerStore } from "../../stores/layerStore";
import styles from "./LayerSelectModal.module.scss";

/** 罫線を途切れさせないために描く空行の総行数 */
const MIN_ROWS = 9;

/** 型ごとのバッジ色。int=オレンジ / enum=青 / float=紫 */
const BADGE_CLASS: Partial<Record<TableDataType, string>> = {
  Int: styles.badgeInt,
  Enum: styles.badgeEnum,
  Float: styles.badgeFloat,
};

function TypeBadge({ dataType }: { dataType: TableDataType }) {
  return (
    <span
      className={`${styles.badge} ${BADGE_CLASS[dataType] ?? styles.badgeOther}`}
    >
      {dataType.toLowerCase()}
    </span>
  );
}

/**
 * 「新規レイヤーを選択」パネル。
 * サーバー上に存在する全データベースの全テーブルを一覧表示し、
 * 行をクリックすると左パネルのレイヤーとして追加する。
 */
export default function LayerSelectModal() {
  const isOpen = useLayerStore((s) => s.isSelectorOpen);
  const tables = useLayerStore((s) => s.availableTables);
  const tablesLoading = useLayerStore((s) => s.tablesLoading);
  const closeSelector = useLayerStore((s) => s.closeSelector);
  const setAvailableTables = useLayerStore((s) => s.setAvailableTables);
  const setTablesLoading = useLayerStore((s) => s.setTablesLoading);
  const addLayer = useLayerStore((s) => s.addLayer);
  const setError = useLayerStore((s) => s.setError);

  // 開くたびに一覧を取り直す（テーブルはサーバー側で増減しうるため）
  useEffect(() => {
    if (!isOpen || !isKasaneConfigured()) return;
    const controller = new AbortController();
    setTablesLoading(true);
    listAllTables(controller.signal)
      .then((all) => {
        setAvailableTables(all);
        setError(null);
      })
      .catch((e: unknown) => {
        if ((e as Error).name === "AbortError") return;
        setError((e as Error).message);
      })
      .finally(() => setTablesLoading(false));
    return () => controller.abort();
  }, [isOpen, setAvailableTables, setTablesLoading, setError]);

  // Escape でも閉じられるようにする
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeSelector();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, closeSelector]);

  if (!isOpen) return null;

  const fillerCount = Math.max(0, MIN_ROWS - tables.length);

  const handleSelect = (table: TableRef) => addLayer(table);

  return (
    <div className={styles.overlay}>
      {/* 背景。クリックで閉じる（Escape でも閉じられる） */}
      <button
        type="button"
        className={styles.backdrop}
        aria-label="新規レイヤーの選択を閉じる"
        onClick={closeSelector}
      />
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="新規レイヤーを選択"
      >
        <h2 className={styles.title}>新規レイヤーを選択</h2>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>データベース</th>
                <th>テーブル</th>
                <th>ディスクリプション</th>
                <th>型</th>
                <th>最大ズームレベル</th>
              </tr>
            </thead>
            <tbody>
              {tables.map((table) => (
                <tr
                  key={`${table.database}/${table.name}`}
                  className={styles.row}
                  onClick={() => handleSelect(table)}
                >
                  <td>{table.database}</td>
                  <td>{table.name}</td>
                  <td>{table.description ?? ""}</td>
                  <td>
                    <TypeBadge dataType={table.data_type} />
                  </td>
                  <td>{table.max_zoom_level}</td>
                </tr>
              ))}
              {Array.from({ length: fillerCount }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 罫線を引くだけの空行
                <tr key={`filler-${i}`} className={styles.fillerRow}>
                  <td colSpan={5}>
                    {i === 0 && tables.length === 0 && (
                      <div className={styles.message}>
                        {tablesLoading
                          ? "テーブルを読み込んでいます…"
                          : "表示できるテーブルがありません"}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
