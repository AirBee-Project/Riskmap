import {
  IconEraser,
  IconPointer,
  IconSettings,
  IconView360Number,
} from "@tabler/icons-react";
import { useState } from "react";
import { clearAllCache } from "../../api/kasane/cache";
import { useLayerStore } from "../../stores/layerStore";
import { useMapStore } from "../../stores/mapStore";
import { useSpatialIdGroupStore } from "../../stores/spatialIdGroupStores";
import DrawModeButton from "./DrawModeButton";
import styles from "./DrawModeToolbar.module.scss";

type DrawModeToolbarProps = {
  /** trueの場合、通常は歯車ボタンだけを表示し、クリックで縦に展開する */
  collapsible?: boolean;
};

/**
 * @description ピッキングの切り替え、地図の自動回転、キャッシュクリアのUI。画面右下に表示される。
 */
export default function DrawModeToolbar({
  collapsible = false,
}: DrawModeToolbarProps) {
  const pickable = useSpatialIdGroupStore((state) => state.pickable);
  const togglePicking = useSpatialIdGroupStore((state) => state.togglePicking);

  const isAutoRotating = useMapStore((state) => state.isAutoRotating);
  const toggleAutoRotation = useMapStore((state) => state.toggleAutoRotation);

  const [expanded, setExpanded] = useState(!collapsible);

  return (
    <div className={styles.rightControls}>
      {expanded && (
        <>
          <DrawModeButton
            icon={IconPointer}
            isActive={pickable}
            onClick={togglePicking}
          />
          <DrawModeButton
            icon={IconView360Number}
            isActive={isAutoRotating}
            onClick={toggleAutoRotation}
          />
          <DrawModeButton
            icon={IconEraser}
            isActive={false}
            onClick={async () => {
              await clearAllCache();
              useLayerStore.getState().incrementCacheRevision();
            }}
          />
        </>
      )}
      {collapsible && (
        <DrawModeButton
          icon={IconSettings}
          isActive={expanded}
          onClick={() => setExpanded((v) => !v)}
        />
      )}
    </div>
  );
}
