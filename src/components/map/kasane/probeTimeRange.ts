// テーブルが持つ時間の全体範囲を調べる。タイル取得とは通信経路が別で、
// Worker プールを通さずメインスレッドから直接 fetch する（1テーブル1回だけのため）。

import { ensureToken } from "../../../api/kasane/auth";
import { KASANE_QUERY_URL } from "../../../api/kasane/config";
import type { ExecuteQueryRequest } from "../../../api/kasane/types";
import { f_min, fxy_max } from "../../../constants/spatialId";
import { wrapZoomOut } from "../../../utils/kasane/queryBuilder";
import type { TableSource } from "./mergedQuery";
import type { TimeRange } from "./timeWindow";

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

  const res = await fetch(KASANE_QUERY_URL, {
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
