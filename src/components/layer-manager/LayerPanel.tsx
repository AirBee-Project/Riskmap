import { IconPlus } from "@tabler/icons-react";
import { useLayerStore } from "../../stores/layerStore";
import { mixedValueTypes } from "../../utils/kasane/queryBuilder";
import LayerItem from "./LayerItem";
import styles from "./LayerPanel.module.scss";
import LayerSelectModal from "./LayerSelectModal";

export default function LayerPanel() {
  const layers = useLayerStore((s) => s.layers);
  const error = useLayerStore((s) => s.error);
  const openSelector = useLayerStore((s) => s.openSelector);

  const mixed = mixedValueTypes(layers);

  return (
    <>
      <div className={styles.container}>
        <div className={styles.tabs}>
          <div className={`${styles.tab} ${styles.tabActive}`}>マップ作成</div>
        </div>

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

          {mixed.length > 0 && (
            <div className={styles.warning}>
              値の型が混在しています（{mixed.join(" / ")}
              ）。kasane の merge
              は型が揃っている必要があるため、このままでは取得に失敗します。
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
