import { useEffect, useRef } from "react";
import { useTimeStore } from "../../stores/timeStore";
import {
  createPlaybackClock,
  resetPlaybackClock,
  stepPlayback,
} from "./playbackClock";
import TimeBar from "./TimeBar";
import TimeControls from "./TimeControls";
import styles from "./TimePanel.module.scss";

/**
 * タイムライン表示全体を管理するパネルコンポーネント
 */
export default function TimePanel() {
  const currentTime = useTimeStore((state) => state.currentTime);
  const setCurrentTime = useTimeStore((state) => state.setCurrentTime);
  const isPlaying = useTimeStore((state) => state.isPlaying);
  const playbackSpeed = useTimeStore((state) => state.playbackSpeed);

  // 効果が作り直されても進み続けるよう、時計は ref に持つ
  const clockRef = useRef(createPlaybackClock());

  useEffect(() => {
    if (!isPlaying) {
      resetPlaybackClock(clockRef.current);
      return;
    }

    let animationFrameId = 0;
    const animate = () => {
      const advance = stepPlayback(
        clockRef.current,
        performance.now(),
        playbackSpeed,
      );
      if (advance !== null) setCurrentTime((prev) => prev + advance);
      animationFrameId = requestAnimationFrame(animate);
    };

    animationFrameId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animationFrameId);
  }, [isPlaying, playbackSpeed, setCurrentTime]);

  const formattedTime = new Date(currentTime * 1000).toLocaleString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return (
    <div className={styles.footerContainer}>
      <div className={styles.topRow}>
        <div className={styles.timestamp}>{formattedTime}</div>
        <div className={styles.controlsCenter}>
          <TimeControls />
        </div>
      </div>
      <div className={styles.timelineBar}>
        <TimeBar />
      </div>
    </div>
  );
}
