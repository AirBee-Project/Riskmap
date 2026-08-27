import { IconPlus } from "@tabler/icons-react";
import { useLayerStore } from "../../stores/layerStore";
import styles from "./LayerPanel.module.scss";
import LayerSelectModal from "./LayerSelectModal";
import LayerItem from "./layer-item/LayerItem";

export default function LayerPanel() {
  const layers = useLayerStore((s) => s.layers);
  const error = useLayerStore((s) => s.error);
  const openSelector = useLayerStore((s) => s.openSelector);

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
