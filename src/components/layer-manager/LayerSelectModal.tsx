import { useEffect } from "react";
import { listSidTables, type SidTable } from "../../api/sid/catalog";
import { useLayerStore } from "../../stores/layerStore";
import styles from "./LayerSelectModal.module.scss";

const MIN_ROWS = 9;

function formatSize(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function LayerSelectModal() {
  const isOpen = useLayerStore((s) => s.isSelectorOpen);
  const tables = useLayerStore((s) => s.availableTables);
  const tablesLoading = useLayerStore((s) => s.tablesLoading);
  const closeSelector = useLayerStore((s) => s.closeSelector);
  const setAvailableTables = useLayerStore((s) => s.setAvailableTables);
  const setTablesLoading = useLayerStore((s) => s.setTablesLoading);
  const addLayers = useLayerStore((s) => s.addLayers);
  const setError = useLayerStore((s) => s.setError);

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    setTablesLoading(true);
    listSidTables(controller.signal)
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

  const handleSelect = (table: SidTable) => addLayers([table]);

  return (
    <div className={styles.overlay}>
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
                <th>ファイル</th>
                <th>値の型</th>
                <th>サイズ</th>
              </tr>
            </thead>
            <tbody>
              {tables.map((table) => (
                <tr
                  key={table.name}
                  className={styles.row}
                  onClick={() => handleSelect(table)}
                >
                  <td>{table.name}</td>
                  <td>
                    <span className={`${styles.badge} ${styles.badgeInt}`}>
                      {table.valueType}
                    </span>
                  </td>
                  <td>{formatSize(table.size)}</td>
                </tr>
              ))}
              {Array.from({ length: fillerCount }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 罫線を引くだけの空行
                <tr key={`filler-${i}`} className={styles.fillerRow}>
                  <td colSpan={3}>
                    {i === 0 && tables.length === 0 && (
                      <div className={styles.message}>
                        {tablesLoading
                          ? "ファイル一覧を読み込んでいます…"
                          : "表示できるファイルがありません"}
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
