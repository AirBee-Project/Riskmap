import { IconPlus } from "@tabler/icons-react";
import { useEffect } from "react";
import { listSidTables } from "../../api/sid/catalog";
import { useLayerStore } from "../../stores/layerStore";
import styles from "./LayerPanel.module.scss";
import LayerSelectModal from "./LayerSelectModal";
import LayerItem from "./layer-item/LayerItem";

export default function LayerPanel() {
  const layers = useLayerStore((s) => s.layers);
  const error = useLayerStore((s) => s.error);
  const openSelector = useLayerStore((s) => s.openSelector);

  // 開いた直後から地図に何か出るよう、配信元のファイルをすべて重ねておく
  useEffect(() => {
    const controller = new AbortController();
    const { setAvailableTables, addLayers, setError } =
      useLayerStore.getState();
    listSidTables(controller.signal)
      .then((tables) => {
        setAvailableTables(tables);
        addLayers(tables);
      })
      .catch((e: unknown) => {
        if ((e as Error).name === "AbortError") return;
        setError((e as Error).message);
      });
    return () => controller.abort();
  }, []);

  return (
    <>
      <div className={styles.container}>
        <div className={styles.body}>
          <button
            type="button"
            className={styles.addButton}
            onClick={openSelector}
          >
            <IconPlus size={16} />
            レイヤーを追加
          </button>

          {error && (
            <div className={styles.error} role="alert">
              {error}
            </div>
          )}

          <div className={styles.list}>
            {layers.map((layer) => (
              <LayerItem key={layer.id} layer={layer} />
            ))}
          </div>
        </div>
      </div>

      <LayerSelectModal />
    </>
  );
}
