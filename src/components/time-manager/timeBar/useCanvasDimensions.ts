import type React from "react";
import { useEffect, useState } from "react";

/** ResizeObserver が最初の測定を返すまでの暫定値 */
const INITIAL_DIMENSIONS = { width: 800, height: 44 };

export type CanvasDimensions = { width: number; height: number };

/** コンテナの実寸を追う。Canvas は CSS で伸縮しないので実測が要る */
export function useCanvasDimensions(
  containerRef: React.RefObject<HTMLDivElement | null>,
): CanvasDimensions {
  const [dimensions, setDimensions] =
    useState<CanvasDimensions>(INITIAL_DIMENSIONS);

  useEffect(() => {
    if (!containerRef.current) return;
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setDimensions({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });
    resizeObserver.observe(containerRef.current);
    return () => resizeObserver.disconnect();
  }, [containerRef]);

  return dimensions;
}
