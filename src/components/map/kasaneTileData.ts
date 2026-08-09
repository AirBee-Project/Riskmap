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
} from "../../utils/kasane/queryBuilder";
import {
  type KasaneWorkerInput,
  type KasaneWorkerOutput,
  VOXEL_STRIDE,
} from "../../workers/kasaneWorkerProtocol";
import { KASANE_COLOR } from "./kasaneSublayers";

/**
 * Kasaneタイルのデータ取得層。
 * レイヤー一覧を merge した1本のクエリを投げ、API通信・IndexedDBキャッシュ・
 * Workerでのジオメトリ変換をまとめる。
 */

export const createWorker = () =>
  new Worker(new URL("../../workers/kasaneWorker.ts", import.meta.url), {
    type: "module",
  });

// Kasaneのheatmap用カラースケール (0〜100 の固定範囲)
const heatmapColorScale = createHeatmapColorScale([0, 100]);

/** 全レイヤーを merge した1本のクエリと、その識別子 */
export type MergedQuery = {
  query: QueryNode;
  valueType: TableDataType | undefined;
  /** 描画に使う最大ズームレベル（レイヤー中の最大値） */
  maxZoom: number;
  /** キャッシュキー用。クエリ内容が変われば変わる */
  key: string;
};

/** 文字列を短い16進の指紋へ潰す（キャッシュキー用。衝突耐性は不要） */
function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16);
}

/** レイヤー一覧から、タイル取得に必要な情報をまとめて作る */
export function createMergedQuery(layers: Layer[]): MergedQuery | null {
  const query = buildMergedQuery(layers);
  if (!query) return null;
  return {
    query,
    valueType: mergedValueType(layers),
    maxZoom: Math.max(...layers.map((l) => l.table.max_zoom_level)),
    key: fingerprint(JSON.stringify(query)),
  };
}

/**
 * 1次元配列(Float64Array)から、VoxelGeometryの配列へ復元する。
 */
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
  // 数値系はヒートマップ色、それ以外はデフォルト色で描画する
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

/**
 * タイルデータの取得から加工・キャッシュまでを一元管理する関数。
 * IndexedDBにArrayBufferのキャッシュがあれば、API通信とWorker計算をスキップして高速化する。
 */
async function fetchAndProcessTileData(
  cacheKey: string,
  merged: MergedQuery,
  rangeId: RangeId,
  workerPool: Worker[],
  signal?: AbortSignal,
): Promise<VoxelGeometry[]> {
  const cachedPayload = await getCachedTile(cacheKey);

  // valueRefs を持たない旧形式のキャッシュは値を復元できないため、ミス扱いで再取得する
  if (cachedPayload?.valueRefs) {
    // キャッシュヒット: API通信・Worker計算をスキップし、バイナリデータから即座に復元する
    return unpackGeometries(cachedPayload);
  }

  const response = await executeQuery(
    merged.query,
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

  const cacheKey = `merged-${merged.key}-${z}-${x}-${y}`;

  incrementLoading();
  try {
    return await fetchAndProcessTileData(
      cacheKey,
      merged,
      rangeId,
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
