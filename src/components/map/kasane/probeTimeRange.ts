// テーブルが持つ時間の全体範囲を調べる。

import { query, RangeId } from "@airbee-project/kasane-client";
import { getKasaneClient } from "../../../api/kasane/client";
import { f_min, fxy_max } from "../../../constants/spatialId";
import type { TableSource } from "./mergedQuery";
import type { TimeRange } from "./timeWindow";

/** 世界全体を1セルまで潰して時間だけ取り出すためのズーム */
const TIME_PROBE_ZOOM = 4;

/**
 * テーブルの時間範囲を1回だけ問い合わせる。
 * API に範囲を返す口が無いため、世界全体を zoomOut で潰したクエリで代用する。
 *
 * falloff は時間軸を変えないうえ、全世界に掛けると応答が返らなくなる。
 * そのため描画用クエリではなく素の source を使う。
 */
function spanOfItem(item: { id: unknown }): TimeRange | null {
  const id = item.id as RangeId;
  if (!id.t) return null;
  const i = id.interval?.seconds() ?? 1;
  return { start: id.t[0] * i, end: (id.t[1] + 1) * i };
}

export async function probeTimeRange(
  source: TableSource,
  signal?: AbortSignal,
): Promise<TimeRange | null> {
  const z = TIME_PROBE_ZOOM;
  const resolution = 33554432 / 2 ** z;
  const fMinPractical = Math.max(f_min[z], Math.floor(-2000 / resolution));
  const fMaxPractical = Math.min(fxy_max[z], Math.ceil(10000 / resolution));

  const targetId = RangeId.createUnchecked(
    z,
    [fMinPractical, fMaxPractical],
    [0, fxy_max[z]],
    [0, fxy_max[z]],
  );

  const client = await getKasaneClient();
  const q = query.source(source.database, source.table).zoomOut(z, "max");

  try {
    const stream = client.query(q, targetId, {
      valueType: source.valueType?.toLowerCase() as
        | "text"
        | "int"
        | "boolean"
        | "enum"
        | "presence"
        | undefined,
      format: "rangeId",
    });

    let minStart = Number.POSITIVE_INFINITY;
    let maxEnd = Number.NEGATIVE_INFINITY;
    let count = 0;

    for await (const item of stream) {
      if (signal?.aborted) return null;
      const span = spanOfItem(item);
      if (!span) continue;

      if (span.start < minStart) minStart = span.start;
      if (span.end > maxEnd) maxEnd = span.end;
      count++;
    }

    if (count === 0 || minStart === Number.POSITIVE_INFINITY) return null;
    return { start: minStart, end: maxEnd };
  } catch (e) {
    if (signal?.aborted) return null;
    console.error("probeTimeRange failed:", e);
    return null;
  }
}
