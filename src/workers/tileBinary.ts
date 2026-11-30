import type { RangeId } from "@airbee-project/spatial-id/spatial-id";
import type { RGBAColor } from "../types/color";
import { createHeatmapColorScale } from "../utils/color/heatmap";
import { getBuffer } from "./bufferPool";
import { EMPTY_TILE, type TileBinary } from "./sidWorkerProtocol";

/** 1ボクセル＝閉じたリング（最後の頂点は最初と同じ） */
const VERTS_PER_VOXEL = 5;

function buildDictionaryColors(
  dictionary: number[],
  heatmapDomain: [number, number],
): RGBAColor[] {
  const scale = createHeatmapColorScale(heatmapDomain);
  return dictionary.map(scale);
}

// -----------------------------------------------------------------------------
// バッファ管理・ジオメトリ生成の共通処理
// -----------------------------------------------------------------------------

type CellBuffers = {
  positions: Float64Array;
  colors: Uint8Array;
  colors32: Uint32Array;
  elevations: Float32Array;
  startIndices: Uint32Array;
  zs: Uint8Array;
  fMin: Int32Array;
  fMax: Int32Array;
  xMin: Uint32Array;
  xMax: Uint32Array;
  yMin: Uint32Array;
  yMax: Uint32Array;
  valueRefs: Uint32Array;
};

function allocateCellBuffers(count: number): CellBuffers {
  const vertexCount = count * VERTS_PER_VOXEL;
  const positions = new Float64Array(
    getBuffer(vertexCount * 3 * 8),
    0,
    vertexCount * 3,
  );
  const colors = new Uint8Array(getBuffer(vertexCount * 4), 0, vertexCount * 4);
  const colors32 = new Uint32Array(colors.buffer);
  const elevations = new Float32Array(
    getBuffer(vertexCount * 4),
    0,
    vertexCount,
  );
  const startIndices = new Uint32Array(
    getBuffer((count + 1) * 4),
    0,
    count + 1,
  );
  const zs = new Uint8Array(getBuffer(count), 0, count);
  const fMin = new Int32Array(getBuffer(count * 4), 0, count);
  const fMax = new Int32Array(getBuffer(count * 4), 0, count);
  const xMin = new Uint32Array(getBuffer(count * 4), 0, count);
  const xMax = new Uint32Array(getBuffer(count * 4), 0, count);
  const yMin = new Uint32Array(getBuffer(count * 4), 0, count);
  const yMax = new Uint32Array(getBuffer(count * 4), 0, count);
  const valueRefs = new Uint32Array(getBuffer(count * 4), 0, count);

  return {
    positions,
    colors,
    colors32,
    elevations,
    startIndices,
    zs,
    fMin,
    fMax,
    xMin,
    xMax,
    yMin,
    yMax,
    valueRefs,
  };
}

function calculateByteLength(buffers: CellBuffers): number {
  return (
    buffers.positions.byteLength +
    buffers.colors.byteLength +
    buffers.elevations.byteLength +
    buffers.startIndices.byteLength +
    buffers.zs.byteLength +
    buffers.fMin.byteLength +
    buffers.fMax.byteLength +
    buffers.xMin.byteLength +
    buffers.xMax.byteLength +
    buffers.yMin.byteLength +
    buffers.yMax.byteLength +
    buffers.valueRefs.byteLength
  );
}

function writeCellGeometry(
  buffers: CellBuffers,
  i: number,
  z: number,
  fLo: number,
  fHi: number,
  xLo: number,
  xHi: number,
  yLo: number,
  yHi: number,
  packedColor: number,
  valueRef: number,
) {
  const n = 2 ** z;
  const lonPerTile = 360 / n;
  const minLon = -180 + lonPerTile * xLo;
  const maxLon = -180 + lonPerTile * (xHi + 1);
  const maxLat =
    (Math.atan(Math.sinh(Math.PI - (yLo / n) * 2 * Math.PI)) * 180) / Math.PI;
  const minLat =
    (Math.atan(Math.sinh(Math.PI - ((yHi + 1) / n) * 2 * Math.PI)) * 180) /
    Math.PI;

  const resolution = 33554432 / n;
  const altitude = resolution * fLo;
  const elevation = resolution * (fHi - fLo + 1);

  const p = i * VERTS_PER_VOXEL * 3;
  buffers.positions[p] = maxLon;
  buffers.positions[p + 1] = maxLat;
  buffers.positions[p + 2] = altitude;
  buffers.positions[p + 3] = minLon;
  buffers.positions[p + 4] = maxLat;
  buffers.positions[p + 5] = altitude;
  buffers.positions[p + 6] = minLon;
  buffers.positions[p + 7] = minLat;
  buffers.positions[p + 8] = altitude;
  buffers.positions[p + 9] = maxLon;
  buffers.positions[p + 10] = minLat;
  buffers.positions[p + 11] = altitude;
  buffers.positions[p + 12] = maxLon;
  buffers.positions[p + 13] = maxLat;
  buffers.positions[p + 14] = altitude;

  const v = i * VERTS_PER_VOXEL;
  buffers.elevations.fill(elevation, v, v + VERTS_PER_VOXEL);
  buffers.colors32.fill(packedColor, v, v + VERTS_PER_VOXEL);

  buffers.startIndices[i] = v;
  buffers.zs[i] = z;
  buffers.fMin[i] = fLo;
  buffers.fMax[i] = fHi;
  buffers.xMin[i] = xLo;
  buffers.xMax[i] = xHi;
  buffers.yMin[i] = yLo;
  buffers.yMax[i] = yHi;
  buffers.valueRefs[i] = valueRef;
}

/** 座標の求め方は fixtures/voxelToGeometry と同じ（Senri と共通の定義） */
export function buildTileBinary(
  entries: [RangeId, number][],
  heatmapDomain: [number, number],
): TileBinary {
  const count = entries.length;
  if (count === 0) return EMPTY_TILE;

  const buffers = allocateCellBuffers(count);
  const dictionary: number[] = [];
  const refs = new Map<number, number>();
  for (const [, value] of entries) {
    if (!refs.has(value)) {
      refs.set(value, dictionary.length);
      dictionary.push(value);
    }
  }
  const dictionaryColors = buildDictionaryColors(dictionary, heatmapDomain);

  const colorScratch = new Uint8Array(4);
  const colorScratch32 = new Uint32Array(colorScratch.buffer);

  entries.forEach(([id, value], i) => {
    const valueRef = refs.get(value) ?? 0;
    const color = dictionaryColors[valueRef];
    colorScratch[0] = color.r;
    colorScratch[1] = color.g;
    colorScratch[2] = color.b;
    colorScratch[3] = color.a;
    writeCellGeometry(
      buffers,
      i,
      id.z,
      id.f[0],
      id.f[1],
      id.x[0],
      id.x[1],
      id.y[0],
      id.y[1],
      colorScratch32[0],
      valueRef,
    );
  });
  buffers.startIndices[count] = count * VERTS_PER_VOXEL;

  const { colors32, ...restBuffers } = buffers;
  return {
    count,
    dictionary,
    byteLength: calculateByteLength(buffers),
    ...restBuffers,
  };
}
