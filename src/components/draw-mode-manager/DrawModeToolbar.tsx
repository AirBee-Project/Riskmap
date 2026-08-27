import {
  IconMapCog,
  IconPointer,
  IconView360Number,
} from "@tabler/icons-react";
import { useState } from "react";
import { useMapStore } from "../../stores/mapStore";
import DrawModeButton from "./DrawModeButton";
import styles from "./DrawModeToolbar.module.scss";

//折りたたみ判定
type DrawModeToolbarProps = {
  collapsible?: boolean;
};

//右下に置かれるボタン群のコンポーネント
export default function DrawModeToolbar({
  collapsible = false,
}: DrawModeToolbarProps) {
  const pickable = useMapStore((state) => state.pickable);
  const togglePicking = useMapStore((state) => state.togglePicking);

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
        </>
      )}
      {collapsible && (
        <DrawModeButton
          icon={IconMapCog}
          isActive={expanded}
          onClick={() => setExpanded((v) => !v)}
        />
      )}
    </div>
  );
}
