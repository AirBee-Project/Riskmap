// 1タイルぶんのデータを取ってくる。クエリの組み立ては mergedQuery、
// 時間の区切りは timeWindow、実際のデコードは Worker プールが担当する。

import { clearToken, ensureToken } from "../../../api/kasane/auth";
import { kasaneConfig } from "../../../api/kasane/config";
import type {
  ExecuteQueryRequest,
  RangeId,
  TableDataType,
} from "../../../api/kasane/types";
import { f_min, fxy_max } from "../../../constants/spatialId";
import {
  epochNow,
  generateTraceparent,
  isTraceEnabled,
  mark,
  registerPendingPaint,
  type Segment,
  traced,
} from "../../../tracing/tileTrace";
import { buildMergedQuery } from "../../../utils/kasane/queryBuilder";
import {
  getKasaneWorkerPool,
  KasaneHttpError,
} from "../../../workers/kasaneWorkerPool";
import {
  EMPTY_TILE,
  type TileBinary,
  type TileJobRequest,
} from "../../../workers/kasaneWorkerProtocol";
import type { MergedQuery } from "./mergedQuery";
import { KASANE_COLOR } from "./sublayers";
import type { TimeRange } from "./timeWindow";

const HEATMAP_DOMAIN: [number, number] = [0, 100];

/** 2^6=64分割で1セル約2px。これ以上細かくしても画面に出ない */
const TILE_DETAIL_LEVELS = 6;

export function tileOutputZoom(tileZ: number, maxZoom: number): number {
  return Math.min(maxZoom, tileZ + TILE_DETAIL_LEVELS);
}

/** 数値系はヒートマップ、それ以外は固定色 */
function heatmapDomainFor(
  dataType: TableDataType | undefined,
): [number, number] | null {
  const isHeatmap = dataType === undefined || dataType === "Int";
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
  timeRange: TimeRange | null,
): TileJobRequest | null {
  const query = buildMergedQuery(merged.layers, outputZoom);
  if (!query) return null;

  const spatialId: RangeId =
    merged.isTemporal && timeRange
      ? { ...rangeId, i: 1, t: [timeRange.start, timeRange.end] }
      : rangeId;

  const body: ExecuteQueryRequest = {
    spatial_ids: [spatialId],
    query,
    value_type: merged.valueType ?? null,
  };

  return {
    url: kasaneConfig.baseUrl,
    token,
    body,
    heatmapDomain: heatmapDomainFor(merged.valueType),
    defaultColor: KASANE_COLOR,
    traceparent,
    timeOrigin: merged.isTemporal && timeRange ? timeRange.start : null,
  };
}

type TimedTileResult = { tile: TileBinary; segments: Segment[] };

/** 401 のときだけトークンを取り直して1回再送する。segments は両試行分を1つの配列に積む */
async function requestTile(
  merged: MergedQuery,
  rangeId: RangeId,
  outputZoom: number,
  traceparent: string,
  timeRange: TimeRange | null,
  signal?: AbortSignal,
): Promise<TimedTileResult> {
  const pool = getKasaneWorkerPool();
  const segments: Segment[] = [];

  async function attempt(): Promise<TileBinary> {
    const token = await traced(segments, "auth", () => ensureToken());
    const jobReq = buildJobRequest(
      merged,
      rangeId,
      outputZoom,
      token,
      traceparent,
      timeRange,
    );
    if (!jobReq) return EMPTY_TILE;

    const result = await pool.run(jobReq, signal);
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
  timeRange: TimeRange | null,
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
      timeRange,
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
