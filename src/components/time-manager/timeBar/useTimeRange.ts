import { useEffect, useState } from "react";

const INITIAL_VIEW_DURATION = 86400 * 2;

/** 端に寄りすぎてから追従すると見失うので、表示幅の5%を余白として持つ */
const FOLLOW_MARGIN_RATIO = 0.05;

/**
 * タイムバーが今どの範囲を映しているか。
 * 再生で現在時刻が画面外に出たら、中心を引き戻して追従する。
 */
export function useTimeRange(currentTime: number) {
  const [viewDuration, setViewDuration] = useState(INITIAL_VIEW_DURATION);
  const [viewCenter, setViewCenter] = useState(currentTime);

  useEffect(() => {
    const startTime = viewCenter - viewDuration / 2;
    const endTime = viewCenter + viewDuration / 2;
    const margin = viewDuration * FOLLOW_MARGIN_RATIO;

    if (currentTime < startTime - margin || currentTime > endTime + margin) {
      setViewCenter(currentTime);
    }
  }, [currentTime, viewDuration, viewCenter]);

  return { viewDuration, setViewDuration, viewCenter, setViewCenter };
}
