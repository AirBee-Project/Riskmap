import type React from "react";
import { useEffect } from "react";
import { formatTickLabel, getTickInterval } from "./ticks";
import type { CanvasDimensions } from "./useCanvasDimensions";

const TICK_COLOR = "#d1d5db";
const LABEL_COLOR = "#4b5563";
const TICK_HEIGHT_PX = 12;
const LABEL_OFFSET_PX = 26;

/** 時間軸の目盛りを Canvas に描く。要素数が多いので DOM ではなく 2d で描画する */
export function useDrawTimeline(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  dimensions: CanvasDimensions,
  viewCenter: number,
  viewDuration: number,
): void {
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const { width, height } = dimensions;

    // 高DPI画面でぼやけないよう、実ピクセルで確保して CSS 側で論理サイズに戻す
    const devicePixelRatio = window.devicePixelRatio || 1;
    const targetWidth = Math.floor(width * devicePixelRatio);
    const targetHeight = Math.floor(height * devicePixelRatio);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);

    const startTime = viewCenter - viewDuration / 2;
    const endTime = viewCenter + viewDuration / 2;
    const timePerPixel = viewDuration / width;

    context.fillStyle = LABEL_COLOR;
    context.textAlign = "center";
    context.textBaseline = "top";
    context.font = "600 10px 'Noto Sans JP', sans-serif";

    const tickInterval = getTickInterval(viewDuration);
    const firstTick = Math.ceil(startTime / tickInterval) * tickInterval;

    for (let tick = firstTick; tick <= endTime; tick += tickInterval) {
      const x = (tick - startTime) / timePerPixel;

      context.beginPath();
      context.moveTo(x, height - TICK_HEIGHT_PX);
      context.lineTo(x, height);
      context.strokeStyle = TICK_COLOR;
      context.stroke();

      context.fillText(
        formatTickLabel(tick, tickInterval),
        x,
        height - LABEL_OFFSET_PX,
      );
    }
  }, [viewCenter, viewDuration, dimensions, canvasRef]);
}
