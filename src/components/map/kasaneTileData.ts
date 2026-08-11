import { executeQuery } from "../../api/kasane/api";
import {
  type CachedTilePayload,
  getCachedTile,
  saveTileToCache,
} from "../../api/kasane/cache";
import type {
  GetDataResponse,
  QueryNode,
  RangeId,
  TableDataType,
} from "../../api/kasane/types";
import type { Layer } from "../../stores/layerStore";
import {
  f_min,
  fxy_max,
} from "../../types/geometry/spatioTemporalId/spatialId";
import type { VoxelGeometry } from "../../types/geometry/spatioTemporalId/voxelGeometry";
import { createHeatmapColorScale } from "../../utils/color/heatmap";
import {
  buildMergedQuery,
  mergedValueType,
  wrapZoomOut,
} from "../../utils/kasane/queryBuilder";
import {
  type KasaneWorkerInput,
  type KasaneWorkerOutput,
  VOXEL_STRIDE,
} from "../../workers/kasaneWorkerProtocol";
import { KASANE_COLOR } from "./kasaneSublayers";

export const createWorker = () =>
  new Worker(new URL("../../workers/kasaneWorker.ts", import.meta.url), {
    type: "module",
  });

const heatmapColorScale = createHeatmapColorScale([0, 100]);

/** 2^6=64分割で1セル約2px。これ以上細かくしても画面に出ない */
const TILE_DETAIL_LEVELS = 6;

/** 色はキャッシュに焼き込まれるので、配色を変えたら上げて古いタイルを捨てる */
const CACHE_VERSION = 6;

export function tileOutputZoom(tileZ: number, maxZoom: number): number {
  return Math.min(maxZoom, tileZ + TILE_DETAIL_LEVELS);
}

export type MergedQuery = {
  query: QueryNode;
  valueType: TableDataType | undefined;
  maxZoom: number;
  bufferF: number;
  key: string;
};

/**
 * 1本の柱に積まれるセル数をクエリとズームから計算
 */
export function stackDepth(
  bufferF: number,
  maxZoom: number,
  outputZoom: number,
): number {
  return Math.max(
    1,
    Math.round((2 * bufferF + 1) / 2 ** (maxZoom - outputZoom)),
  );
}

function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16);
}

export function createMergedQuery(layers: Layer[]): MergedQuery | null {
  const query = buildMergedQuery(layers);
  if (!query) return null;
  return {
    query,
    valueType: mergedValueType(layers),
    maxZoom: Math.max(...layers.map((l) => l.table.max_zoom_level)),
    bufferF: Math.max(...layers.map((l) => l.buffer.f)),
    key: fingerprint(JSON.stringify(query)),
  };
}

function unpackGeometries(payload: CachedTilePayload): VoxelGeometry[] {
  const { buffer, voxelIds, count, valueRefs, dictionary } = payload;
  const result: VoxelGeometry[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * VOXEL_STRIDE;
    const st = buffer[o + 21];
    const et = buffer[o + 22];
    const value = dictionary[valueRefs[i]];
    result[i] = {
      points: [
        [buffer[o], buffer[o + 1], buffer[o + 2]],
        [buffer[o + 3], buffer[o + 4], buffer[o + 5]],
        [buffer[o + 6], buffer[o + 7], buffer[o + 8]],
        [buffer[o + 9], buffer[o + 10], buffer[o + 11]],
        [buffer[o + 12], buffer[o + 13], buffer[o + 14]],
      ],
      altitude: buffer[o + 15],
      elevation: buffer[o + 16],
      color: {
        r: buffer[o + 17],
        g: buffer[o + 18],
        b: buffer[o + 19],
        a: buffer[o + 20],
      },
      voxelId: voxelIds[i],
      startTime: Number.isNaN(st) ? null : st,
      endTime: Number.isNaN(et) ? null : et,
      value:
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
          ? value
          : undefined,
    };
  }
  return result;
}

function mapDictionaryToColors(
  dictionary: unknown[],
  dataType: TableDataType | undefined,
) {
  const isHeatmap =
    dataType === undefined || dataType === "Int" || dataType === "Float";
  return dictionary.map((val) => {
    let cellColor: { r: number; g: number; b: number; a: number } | undefined;
    if (isHeatmap) {
      const numVal = typeof val === "number" ? val : Number(val);
      if (!Number.isNaN(numVal)) {
        cellColor = heatmapColorScale(numVal);
      }
    }
    return cellColor;
  });
}

async function processCellsWithWorker(
  response: GetDataResponse,
  dataType: TableDataType | undefined,
  maxZoom: number,
  depth: number,
  workerPool: Worker[],
  signal?: AbortSignal,
): Promise<{ geometries: VoxelGeometry[]; payload: CachedTilePayload }> {
  return new Promise<{
    geometries: VoxelGeometry[];
    payload: CachedTilePayload;
  }>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    const worker = workerPool[Math.floor(Math.random() * workerPool.length)];
    const jobId = crypto.randomUUID();

    const cleanup = () => {
      worker.removeEventListener("message", onMessage);
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    const onMessage = (e: MessageEvent<KasaneWorkerOutput>) => {
      if (e.data.jobId !== jobId) return;
      cleanup();
      const payload = e.data.payload;
      resolve({
        geometries: unpackGeometries(payload),
        payload,
      });
    };

    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };

    worker.addEventListener("message", onMessage);
    if (signal) {
      signal.addEventListener("abort", onAbort);
    }

    const msg: KasaneWorkerInput = {
      type: "PARSE_VOXELS",
      jobId,
      payload: {
        data: response.data,
        colors: mapDictionaryToColors(response.dictionary, dataType),
        dictionary: response.dictionary,
        defaultColor: KASANE_COLOR,
        maxZoom,
        stackDepth: depth,
      },
    };
    worker.postMessage(msg);
  });
}

function calculateRangeId(x: number, y: number, z: number): RangeId | null {
  const maxIdx = fxy_max[z];
  if (x < 0 || x > maxIdx || y < 0 || y > maxIdx) {
    return null;
  }

  const resolution = 33554432 / 2 ** z;
  const fMinPractical = Math.max(f_min[z], Math.floor(-2000 / resolution));
  const fMaxPractical = Math.min(fxy_max[z], Math.ceil(10000 / resolution));

  return {
    z,
    f: [fMinPractical, fMaxPractical],
    x: [x, x],
    y: [y, y],
    type: "rangeId",
  };
}

async function fetchAndProcessTileData(
  cacheKey: string,
  merged: MergedQuery,
  rangeId: RangeId,
  outputZoom: number,
  workerPool: Worker[],
  signal?: AbortSignal,
): Promise<VoxelGeometry[]> {
  const cachedPayload = await getCachedTile(cacheKey);

  if (cachedPayload?.valueRefs) {
    return unpackGeometries(cachedPayload);
  }

  const response = await executeQuery(
    wrapZoomOut(merged.query, outputZoom),
    [rangeId],
    merged.valueType,
    signal,
  );

  if (response.data.length === 0) {
    return [];
  }

  const result = await processCellsWithWorker(
    response,
    merged.valueType,
    merged.maxZoom,
    stackDepth(merged.bufferF, merged.maxZoom, outputZoom),
    workerPool,
    signal,
  );

  void saveTileToCache(cacheKey, result.payload);

  return result.geometries;
}

export async function fetchTileDataForLayer(
  tile: { index: { x: number; y: number; z: number }; signal?: AbortSignal },
  merged: MergedQuery,
  workerPool: Worker[],
  incrementLoading: () => void,
  decrementLoading: () => void,
): Promise<VoxelGeometry[]> {
  const { x, y, z } = tile.index;
  const { signal } = tile;

  const rangeId = calculateRangeId(x, y, z);
  if (!rangeId) {
    return [];
  }

  const outputZoom = tileOutputZoom(z, merged.maxZoom);
  const cacheKey = `merged-v${CACHE_VERSION}-${merged.key}-${z}-${x}-${y}-o${outputZoom}`;

  incrementLoading();
  try {
    return await fetchAndProcessTileData(
      cacheKey,
      merged,
      rangeId,
      outputZoom,
      workerPool,
      signal,
    );
  } catch (e) {
    if ((e as Error).name === "AbortError") {
      throw e;
    }
    console.error("Kasane tile load error:", e);
    return [];
  } finally {
    decrementLoading();
  }
}
