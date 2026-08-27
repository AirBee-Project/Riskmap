import { useEffect } from "react";
import { useMapStore } from "../../../stores/mapStore";
import { requestGeoidHeight } from "../../../workers/geoidClient";

/** 移動が止まってから計算する。
 * 必要はあるのか？
 */
const SETTLE_DELAY_MS = 100;

/**
 * 表示中心のジオイド高を追従させる。
 * 計算は専用 Worker に投げ、メインスレッドをブロックしない。
 */
export function useGeoidHeight(): void {
  const latitude = useMapStore((state) => state.viewState.latitude);
  const longitude = useMapStore((state) => state.viewState.longitude);
  const setGeoidHeight = useMapStore((state) => state.setGeoidHeight);

  useEffect(() => {
    let isCancelled = false;
    const timer = setTimeout(() => {
      requestGeoidHeight(latitude, longitude)
        .then((height) => {
          if (!isCancelled) setGeoidHeight(height);
        })
        .catch(console.error);
    }, SETTLE_DELAY_MS);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [latitude, longitude, setGeoidHeight]);
}
