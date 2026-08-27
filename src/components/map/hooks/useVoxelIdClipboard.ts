import { useCallback, useEffect, useRef } from "react";

/**
 * ホバー中のボクセルIDを Ctrl+C でコピーできるようにする。
 */
export function useVoxelIdClipboard(): (voxelId: string | null) => void {
  const hoveredVoxelIdRef = useRef<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const voxelId = hoveredVoxelIdRef.current;
      if (!event.ctrlKey || event.key !== "c" || !voxelId) return;

      navigator.clipboard
        .writeText(voxelId)
        .then(() => console.log("Copied to clipboard:", voxelId))
        .catch((error) => console.error("Failed to copy to clipboard:", error));
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return useCallback((voxelId: string | null) => {
    hoveredVoxelIdRef.current = voxelId;
  }, []);
}
