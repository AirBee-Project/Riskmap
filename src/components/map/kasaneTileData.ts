import { clearToken, ensureToken } from "../../api/kasane/auth";
import { kasaneConfig } from "../../api/kasane/config";
import type {
  ExecuteQueryRequest,
  QueryNode,
  RangeId,
  TableDataType,
} from "../../api/kasane/types";
import { isTemporalLayer, type Layer } from "../../stores/layerStore";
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
  effectiveValueType,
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
  `${kasaneConfig.baseUrl}/query?format=rangeId`,
  self.location.href,
).toString();

export function tileOutputZoom(tileZ: number, maxZoom: number): number {
  return Math.min(maxZoom, tileZ + TILE_DETAIL_LEVELS);
}

export type MergedQuery = {
  query: QueryNode;
  valueType: TableDataType | undefined;
  maxZoom: number;
  key: string;
  isTemporal: boolean;
  /** 時間範囲プローブ用。falloff を挟まない素のテーブル */
  sources: TableSource[];
};

export type TableSource = {
  database: string;
  table: string;
  valueType: TableDataType;
};

/** 時間軸の絞り込みに使う範囲。i は API が許す値のうち最小の 1 に固定する */
export type TimeRange = { start: number; end: number };

/**
 * 時間窓。総時間がいくら長くても1リクエストの重さを一定に保つための区切り。
 * 境界を WINDOW_SECONDS の倍数に固定することで、同じ窓ならタイルを使い回せる。
 */
export const WINDOW_SECONDS = 300;

export type TimeWindow = { index: number; start: number; end: number };

export function windowAt(time: number): TimeWindow {
  const index = Math.floor(time / WINDOW_SECONDS);
  const start = index * WINDOW_SECONDS;
  return { index, start, end: start + WINDOW_SECONDS - 1 };
}

export function windowOfIndex(index: number): TimeWindow {
  const start = index * WINDOW_SECONDS;
  return { index, start, end: start + WINDOW_SECONDS - 1 };
}

function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16);
}

function createMergedQuery(layers: Layer[]): MergedQuery | null {
  const query = buildMergedQuery(layers);
  if (!query) return null;
  return {
    query,
    valueType: mergedValueType(layers),
    maxZoom: Math.max(...layers.map((l) => l.table.max_zoom_level)),
    key: fingerprint(JSON.stringify(query)),
    isTemporal: layers.some(isTemporalLayer),
    sources: layers.filter(isTemporalLayer).map((l) => ({
      database: l.table.database,
      table: l.table.name,
      valueType: l.table.data_type,
    })),
  };
}

/**
 * merge は値の型が揃っていないと 400 になり、時間の有無で必要な属性も違う。
 * そのため (値の型, is_temporal) ごとにクエリを分ける。
 */
export function createMergedQueries(layers: Layer[]): MergedQuery[] {
  const groups = new Map<string, Layer[]>();
  for (const layer of layers) {
    const key = `${effectiveValueType(layer)}-${isTemporalLayer(layer)}`;
    const group = groups.get(key);
    if (group) group.push(layer);
    else groups.set(key, [layer]);
  }
  return [...groups.values()]
    .map(createMergedQuery)
    .filter((q): q is MergedQuery => q !== null);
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
  timeRange: TimeRange | null,
): TileJobRequest {
  const spatialId: RangeId =
    merged.isTemporal && timeRange
      ? { ...rangeId, i: 1, t: [timeRange.start, timeRange.end] }
      : rangeId;

  const body: ExecuteQueryRequest = {
    spatial_ids: [spatialId],
    query: wrapZoomOut(merged.query, outputZoom),
    value_type: merged.valueType ?? null,
  };

  return {
    url: QUERY_URL,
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
    const result = await pool.run(
      buildJobRequest(
        merged,
        rangeId,
        outputZoom,
        token,
        traceparent,
        timeRange,
      ),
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

/** 世界全体を1セルまで潰して時間だけ取り出すためのズーム */
const TIME_PROBE_ZOOM = 4;

type ProbeResponse = {
  data?: { spatialIds: { i?: number; t?: number | [number, number] }[] }[];
};

/**
 * テーブルの時間範囲を1回だけ問い合わせる。
 * API に範囲を返す口が無いため、世界全体を zoomOut で潰したクエリで代用する。
 *
 * falloff は時間軸を変えないうえ、全世界に掛けると応答が返らなくなる。
 * そのため描画用クエリではなく素の source を使う。
 */
export async function probeTimeRange(
  source: TableSource,
  signal?: AbortSignal,
): Promise<TimeRange | null> {
  const z = TIME_PROBE_ZOOM;
  const resolution = 33554432 / 2 ** z;
  const body: ExecuteQueryRequest = {
    spatial_ids: [
      {
        z,
        f: [
          Math.max(f_min[z], Math.floor(-2000 / resolution)),
          Math.min(fxy_max[z], Math.ceil(10000 / resolution)),
        ],
        x: [0, fxy_max[z]],
        y: [0, fxy_max[z]],
        type: "rangeId",
      },
    ],
    query: wrapZoomOut(
      { type: "source", database: source.database, table: source.table },
      z,
    ),
    value_type: source.valueType,
  };

  const res = await fetch(QUERY_URL, {
    method: "POST",
    signal,
    headers: {
      Authorization: `Bearer ${await ensureToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) return null;

  return timeExtentOf((await res.json()) as ProbeResponse);
}

function spanOf(sid: {
  i?: number;
  t?: number | [number, number];
}): TimeRange | null {
  if (sid.t === undefined) return null;
  const i = sid.i ?? 1;
  const lo = typeof sid.t === "number" ? sid.t : sid.t[0];
  const hi = typeof sid.t === "number" ? sid.t : sid.t[1];
  return { start: lo * i, end: (hi + 1) * i };
}

function timeExtentOf(json: ProbeResponse): TimeRange | null {
  const spans = (json.data ?? [])
    .flatMap((group) => group.spatialIds.map(spanOf))
    .filter((span): span is TimeRange => span !== null);
  if (spans.length === 0) return null;
  return {
    start: Math.min(...spans.map((s) => s.start)),
    end: Math.max(...spans.map((s) => s.end)),
  };
}
