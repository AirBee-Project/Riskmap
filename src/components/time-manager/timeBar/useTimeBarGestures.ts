import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useTimeStore } from "../../../stores/timeStore";

const ZOOM_FACTOR = 1.15;
const MIN_VIEW_DURATION_SECONDS = 60;

/** これ以上動いたらクリックではなくドラッグとみなす */
const DRAG_THRESHOLD_PX = 5;

/** 矢印キー1回で動かす秒数 */
const KEYBOARD_STEP_SECONDS = 60;

type GestureOptions = {
  containerRef: React.RefObject<HTMLDivElement | null>;
  width: number;
  viewCenter: number;
  viewDuration: number;
  setViewCenter: React.Dispatch<React.SetStateAction<number>>;
  setViewDuration: React.Dispatch<React.SetStateAction<number>>;
};

/**
 * タイムバーの操作（ホイールでズーム / ドラッグで移動 / クリックで移動 / 矢印キー）。
 * クリックとドラッグは同じ mousedown から始まるので、移動量で事後に判別する。
 */
export function useTimeBarGestures({
  containerRef,
  width,
  viewCenter,
  viewDuration,
  setViewCenter,
  setViewDuration,
}: GestureOptions) {
  const minTime = useTimeStore((state) => state.minTime);
  const maxTime = useTimeStore((state) => state.maxTime);
  const setCurrentTime = useTimeStore((state) => state.setCurrentTime);

  const [isDragging, setIsDragging] = useState(false);
  const dragStartX = useRef(0);
  const lastMouseX = useRef(0);
  const isClick = useRef(true);

  const clampToRange = (time: number) =>
    Math.max(minTime, Math.min(time, maxTime));

  const timeAtClientX = (clientX: number): number | null => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const startTime = viewCenter - viewDuration / 2;
    return startTime + ((clientX - rect.left) / rect.width) * viewDuration;
  };

  // React の onWheel は passive なので preventDefault が効かない。素の listener で登録する
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();

      const maxViewDuration = (maxTime - minTime) * 1.5;
      const zoomed =
        event.deltaY > 0
          ? viewDuration * ZOOM_FACTOR
          : viewDuration / ZOOM_FACTOR;
      const nextDuration = Math.max(
        MIN_VIEW_DURATION_SECONDS,
        Math.min(zoomed, maxViewDuration),
      );

      // カーソル下の時刻を固定したままズームする
      const rect = container.getBoundingClientRect();
      const ratio = (event.clientX - rect.left) / rect.width;
      const timeUnderCursor =
        viewCenter - viewDuration / 2 + ratio * viewDuration;
      const nextStart = timeUnderCursor - ratio * nextDuration;

      const nextCenter = nextStart + nextDuration / 2;
      setViewCenter(Math.max(minTime, Math.min(nextCenter, maxTime)));
      setViewDuration(nextDuration);
    };

    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
  }, [
    containerRef,
    viewDuration,
    viewCenter,
    minTime,
    maxTime,
    setViewCenter,
    setViewDuration,
  ]);

  const handlers = {
    onMouseDown: (event: React.MouseEvent) => {
      setIsDragging(true);
      isClick.current = true;
      dragStartX.current = event.clientX;
      lastMouseX.current = event.clientX;
    },

    onMouseMove: (event: React.MouseEvent) => {
      if (!isDragging) return;
      if (Math.abs(event.clientX - dragStartX.current) > DRAG_THRESHOLD_PX) {
        isClick.current = false;
      }
      const deltaX = event.clientX - lastMouseX.current;
      lastMouseX.current = event.clientX;

      const deltaTime = -deltaX * (viewDuration / width);
      setViewCenter((previous) => clampToRange(previous + deltaTime));
    },

    onMouseUp: (event: React.MouseEvent) => {
      setIsDragging(false);
      if (!isClick.current) return;
      const clickedTime = timeAtClientX(event.clientX);
      if (clickedTime !== null) setCurrentTime(clampToRange(clickedTime));
    },

    onMouseLeave: () => setIsDragging(false),

    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const step =
        event.key === "ArrowLeft"
          ? -KEYBOARD_STEP_SECONDS
          : KEYBOARD_STEP_SECONDS;
      setCurrentTime((previous) => clampToRange(previous + step));
    },
  };

  return { isDragging, handlers };
}
