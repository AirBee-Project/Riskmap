import { useRef } from "react";
import { useTimeStore } from "../../stores/timeStore";
import { formatTimestamp } from "./formatTimestamp";
import { useCanvasDimensions } from "./timeBar/useCanvasDimensions";
import { useDrawTimeline } from "./timeBar/useDrawTimeline";
import { useTimeBarGestures } from "./timeBar/useTimeBarGestures";
import { useTimeRange } from "./timeBar/useTimeRange";

const CURSOR_COLOR = "#096b63";

/** Canvas で描く時間軸。目盛りの描画と操作は timeBar/ のフックに切り出してある */
export default function TimeBar() {
  const currentTime = useTimeStore((state) => state.currentTime);
  const minTime = useTimeStore((state) => state.minTime);
  const maxTime = useTimeStore((state) => state.maxTime);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const dimensions = useCanvasDimensions(containerRef);
  const { viewDuration, setViewDuration, viewCenter, setViewCenter } =
    useTimeRange(currentTime);

  useDrawTimeline(canvasRef, dimensions, viewCenter, viewDuration);

  const { isDragging, handlers } = useTimeBarGestures({
    containerRef,
    width: dimensions.width,
    viewCenter,
    viewDuration,
    setViewCenter,
    setViewDuration,
  });

  const startTime = viewCenter - viewDuration / 2;
  const cursorX = (currentTime - startTime) / (viewDuration / dimensions.width);
  const isCursorVisible = cursorX >= 0 && cursorX <= dimensions.width;

  return (
    <div
      ref={containerRef}
      role="slider"
      aria-label="タイムライン再生位置"
      aria-valuenow={currentTime}
      aria-valuemin={minTime}
      aria-valuemax={maxTime}
      aria-valuetext={formatTimestamp(currentTime)}
      tabIndex={0}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        background: "transparent",
        cursor: isDragging ? "grabbing" : "grab",
        userSelect: "none",
      }}
      {...handlers}
    >
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block" }}
      />
      {isCursorVisible && (
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: "2px",
            backgroundColor: CURSOR_COLOR,
            pointerEvents: "none",
            transform: `translateX(${cursorX}px)`,
          }}
        />
      )}
    </div>
  );
}
