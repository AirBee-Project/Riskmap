import { create } from "zustand";
import { devtools } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

interface TimeState {
  currentTime: number;
  isPlaying: boolean;
  playbackSpeed: number;
  minTime: number;
  maxTime: number;
}

interface TimeAction {
  setCurrentTime: (time: number | ((prev: number) => number)) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  setPlaybackSpeed: (speed: number) => void;
  setTimeRange: (minTime: number, maxTime: number) => void;
}

/**
 * 表示時刻の状態管理フック
 */
export const useTimeStore = create<TimeState & TimeAction>()(
  devtools(
    immer((set) => ({
      currentTime: 1735689600,
      isPlaying: false,
      playbackSpeed: 1,
      minTime: 0,
      maxTime: 1893456000, // 2030-01-01 00:00:00 UTC (09:00:00 JST)

      setCurrentTime: (time) =>
        set(
          (state) => {
            const nextTime =
              typeof time === "function" ? time(state.currentTime) : time;
            const clamped = Math.max(
              state.minTime,
              Math.min(nextTime, state.maxTime),
            );
            if (state.currentTime !== clamped) {
              state.currentTime = clamped;
            }
            // 終端に達したら再生を止める。押しっぱなしの空回りを防ぐ
            if (state.isPlaying && clamped >= state.maxTime) {
              state.isPlaying = false;
            }
          },
          false,
          "setCurrentTime",
        ),

      setIsPlaying: (isPlaying) =>
        set(
          (state) => {
            state.isPlaying = isPlaying;
            // 終端で再生を押したら頭から流し直す
            if (isPlaying && state.currentTime >= state.maxTime) {
              state.currentTime = state.minTime;
            }
          },
          false,
          "setIsPlaying",
        ),

      setPlaybackSpeed: (playbackSpeed) =>
        set(
          (state) => {
            state.playbackSpeed = playbackSpeed;
          },
          false,
          "setPlaybackSpeed",
        ),

      setTimeRange: (minTime, maxTime) =>
        set(
          (state) => {
            state.minTime = minTime;
            state.maxTime = maxTime;
            state.currentTime = Math.max(
              minTime,
              Math.min(state.currentTime, maxTime),
            );
          },
          false,
          "setTimeRange",
        ),
    })),
  ),
);
