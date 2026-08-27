import { useEffect } from "react";
import { useMapStore } from "../../../stores/mapStore";

const DEGREES_PER_SECOND = 30;

/** 地図をゆっくり回し続ける。デモ表示用 */
export function useAutoRotation(): void {
  const isAutoRotating = useMapStore((state) => state.isAutoRotating);
  const setViewState = useMapStore((state) => state.setViewState);

  useEffect(() => {
    if (!isAutoRotating) return;

    let animationFrameId: number;
    let lastTime = performance.now();

    const rotate = (time: number) => {
      const deltaTime = time - lastTime;
      lastTime = time;

      // 依存配列に viewState を入れると毎フレーム貼り直しになるため、都度読む
      const currentViewState = useMapStore.getState().viewState;
      setViewState({
        ...currentViewState,
        bearing:
          ((currentViewState.bearing || 0) +
            (deltaTime * DEGREES_PER_SECOND) / 1000) %
          360,
        transitionDuration: 0,
      });

      animationFrameId = requestAnimationFrame(rotate);
    };

    animationFrameId = requestAnimationFrame(rotate);
    return () => cancelAnimationFrame(animationFrameId);
  }, [isAutoRotating, setViewState]);
}
