// workerでの変換テスト用に、voxelの座標を展開する関数を定義

import type { RGBAColor } from "../../types/geometry/color";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";

/** 空間IDを展開した1ボクセル。範囲表現は min/max に正規化済み */
export interface SpatialVoxel {
  z: number;
  fMin: number;
  fMax: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  temporalId?: {
    i: number;
    tMin: number;
    tMax: number;
  };
}

/**
 * タグ用のID作成
 */
export function voxelToIdString(voxel: SpatialVoxel): string {
  const axisRangeToString = (min: number, max: number): string => {
    return min === max ? String(min) : `${min}:${max}`;
  };

  const fStr = axisRangeToString(voxel.fMin, voxel.fMax);
  const xStr = axisRangeToString(voxel.xMin, voxel.xMax);
  const yStr = axisRangeToString(voxel.yMin, voxel.yMax);
  const spatialStr = `${voxel.z}/${fStr}/${xStr}/${yStr}`;

  if (!voxel.temporalId) {
    return spatialStr;
  }

  const tStr = axisRangeToString(voxel.temporalId.tMin, voxel.temporalId.tMax);
  return `${spatialStr}_${voxel.temporalId.i}/${tStr}`;
}

/**
 * ボクセルから座標へ変換
 */
export function voxelToGeometry(
  voxel: SpatialVoxel,
  color: RGBAColor,
): VoxelGeometry {
  const n = 2 ** voxel.z;
  const lonPerTile = 360 / n;

  const minLon = -180 + lonPerTile * voxel.xMin;
  const maxLon = -180 + lonPerTile * (voxel.xMax + 1);

  const maxLat =
    (Math.atan(Math.sinh(Math.PI - (voxel.yMin / n) * 2 * Math.PI)) * 180) /
    Math.PI;
  const minLat =
    (Math.atan(Math.sinh(Math.PI - ((voxel.yMax + 1) / n) * 2 * Math.PI)) *
      180) /
    Math.PI;

  const resolution = 33554432 / n;
  const altitude = resolution * voxel.fMin;
  const elevation = resolution * (voxel.fMax - voxel.fMin + 1);

  const points: [number, number, number][] = [
    [maxLon, maxLat, altitude],
    [minLon, maxLat, altitude],
    [minLon, minLat, altitude],
    [maxLon, minLat, altitude],
    [maxLon, maxLat, altitude],
  ];

  let startTime: number | null = null;
  let endTime: number | null = null;

  if (voxel.temporalId) {
    const { i, tMin, tMax } = voxel.temporalId;
    startTime = tMin * i;
    endTime = (tMax + 1) * i;
  }

  const voxelId = voxelToIdString(voxel);

  return {
    points,
    altitude,
    elevation,
    voxelId,
    color,
    startTime,
    endTime,
  };
}
