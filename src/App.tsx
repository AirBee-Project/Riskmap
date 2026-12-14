import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./App.module.scss";
import { GraphEditor } from "./components/graph/GraphEditor";
import MapContainer from "./components/map/MapContainer";

/** 地図が占める幅の割合。残りが組み立て画面になる */
const DEFAULT_MAP_RATIO = 0.4;
const MIN_RATIO = 0.15;
const MAX_RATIO = 0.9;

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapRatio, setMapRatio] = useState(DEFAULT_MAP_RATIO);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(true);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const box = containerRef.current?.getBoundingClientRect();
      if (!box) return;
      const ratio = (e.clientX - box.left) / box.width;
      setMapRatio(Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio)));
    };
    const stop = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    // ドラッグ中は地図やノードが選択されないようにする
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      document.body.style.userSelect = "";
    };
  }, [dragging]);

  return (
    <div className={styles.app} ref={containerRef}>
      <div className={styles.map} style={{ width: `${mapRatio * 100}%` }}>
        <MapContainer />
      </div>
      <hr
        className={`${styles.splitter} ${dragging ? styles.dragging : ""}`}
        onPointerDown={onPointerDown}
        onKeyDown={(e) => {
          const step =
            e.key === "ArrowLeft" ? -0.02 : e.key === "ArrowRight" ? 0.02 : 0;
          if (step === 0) return;
          e.preventDefault();
          setMapRatio((r) =>
            Math.min(MAX_RATIO, Math.max(MIN_RATIO, r + step)),
          );
        }}
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="地図と組み立て画面の境目"
        aria-valuenow={Math.round(mapRatio * 100)}
        aria-valuemin={Math.round(MIN_RATIO * 100)}
        aria-valuemax={Math.round(MAX_RATIO * 100)}
      />
      <div className={styles.editor}>
        <GraphEditor />
      </div>
    </div>
  );
}
