import { clearToken, ensureToken } from "../../api/kasane/auth";
import { kasaneConfig } from "../../api/kasane/config";
import type {
  ExecuteQueryRequest,
  QueryNode,
  RangeId,
  TableDataType,
} from "../../api/kasane/types";
import type { Layer } from "../../stores/layerStore";
import {
  epochNow,
  generateTraceparent,
  isTraceEnabled,
  mark,
  registerPendingPaint,
  type Segment,
  traced,
} from "../../tracing/tileTrace";
import {
  f_min,
  fxy_max,
} from "../../types/geometry/spatioTemporalId/spatialId";
import {
  buildMergedQuery,
  mergedValueType,
  wrapZoomOut,
} from "../../utils/kasane/queryBuilder";
import {
  getKasaneWorkerPool,
  KasaneHttpError,
} from "../../workers/kasaneWorkerPool";
import {
  EMPTY_TILE,
  type TileBinary,
  type TileJobRequest,
} from "../../workers/kasaneWorkerProtocol";
import { KASANE_COLOR } from "./kasaneSublayers";

const HEATMAP_DOMAIN: [number, number] = [0, 100];

/** 2^6=64分割で1セル約2px。これ以上細かくしても画面に出ない */
const TILE_DETAIL_LEVELS = 6;

const QUERY_URL = new URL(
  `${kasaneConfig.baseUrl}/query?format=singleId`,
  self.location.href,
).toString();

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

/** 数値系はヒートマップ、それ以外は固定色 */
function heatmapDomainFor(
  dataType: TableDataType | undefined,
): [number, number] | null {
  const isHeatmap =
    dataType === undefined || dataType === "Int" || dataType === "Float";
  return isHeatmap ? HEATMAP_DOMAIN : null;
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

function buildJobRequest(
  merged: MergedQuery,
  rangeId: RangeId,
  outputZoom: number,
  token: string,
  traceparent: string,
): TileJobRequest {
  const body: ExecuteQueryRequest = {
    spatial_ids: [rangeId],
    query: wrapZoomOut(merged.query, outputZoom),
    value_type: merged.valueType ?? null,
  };

  return {
    url: QUERY_URL,
    token,
    body,
    heatmapDomain: heatmapDomainFor(merged.valueType),
    defaultColor: KASANE_COLOR,
    stackDepth: stackDepth(merged.bufferF, merged.maxZoom, outputZoom),
    traceparent,
  };
}

type TimedTileResult = { tile: TileBinary; segments: Segment[] };

/** 401 のときだけトークンを取り直して1回再送する。segments は両試行分を1つの配列に積む */
async function requestTile(
  merged: MergedQuery,
  rangeId: RangeId,
  outputZoom: number,
  traceparent: string,
  signal?: AbortSignal,
): Promise<TimedTileResult> {
  const pool = getKasaneWorkerPool();
  const segments: Segment[] = [];

  async function attempt(): Promise<TileBinary> {
    const token = await traced(segments, "auth", () => ensureToken());
    const result = await pool.run(
      buildJobRequest(merged, rangeId, outputZoom, token, traceparent),
      signal,
    );
    segments.push(...result.segments);
    return result.tile;
  }

  try {
    return { tile: await attempt(), segments };
  } catch (e) {
    if (!(e instanceof KasaneHttpError) || e.status !== 401) throw e;
    clearToken();
    return { tile: await attempt(), segments };
  }
}

export async function fetchTileDataForLayer(
  tile: { index: { x: number; y: number; z: number }; signal?: AbortSignal },
  merged: MergedQuery,
  incrementLoading: () => void,
  decrementLoading: () => void,
): Promise<TileBinary> {
  const { x, y, z } = tile.index;

  const rangeId = calculateRangeId(x, y, z);
  if (!rangeId) {
    return EMPTY_TILE;
  }

  const trigger = isTraceEnabled() ? epochNow() : 0;
  const { traceparent, traceId } = generateTraceparent();

  incrementLoading();
  try {
    const { tile: result, segments } = await requestTile(
      merged,
      rangeId,
      tileOutputZoom(z, merged.maxZoom),
      traceparent,
      tile.signal,
    );
    mark(segments, "resolved");
    registerPendingPaint(traceId, { x, y, z }, trigger, segments);
    return result;
  } catch (e) {
    if ((e as Error).name === "AbortError") {
      throw e;
    }
    console.error("Kasane tile load error:", e);
    return EMPTY_TILE;
  } finally {
    decrementLoading();
  }
}
