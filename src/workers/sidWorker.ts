import { enableParallel } from "@airbee-project/spatial-id/collection";
import { SpatialIdMap } from "@airbee-project/spatial-id/collection/http";
import { Query, type ReadAsync } from "@airbee-project/spatial-id/query";
import { RangeId, ZoomLevel } from "@airbee-project/spatial-id/spatial-id";
import { SID_MAX_ZOOM, type SidTable } from "../api/sid/catalog";
import {
  COLOR_SCALE_MAX,
  COLOR_SCALE_MIN,
  type Layer,
} from "../stores/layerStore";
import type {
  SidWorkerRequest,
  SidWorkerResponse,
  TileRequest,
} from "./sidWorkerClient";
import { VoxelTile } from "./voxelTile";

/** タイル1枚のクエリ評価とジオメトリ生成を Worker の中で済ませ、結果だけを転送する */
class TileEvaluator {
  /** 2^6 = 64 分割で1セルが約 2px。これより細かくしても画面に出ない */
  private static readonly DETAIL_LEVELS = 6;
  /** falloff の距離と、高さを揃える押し出しは、このズームのマス目で決めてある */
  private static readonly BASE_Z = 23;

  // コレクションや Query を作る前に済ませる必要がある。
  // 並列に使えない環境（クロスオリジン分離なし）では false が返り、単一スレッドで動く
  private readonly parallel = enableParallel();
  /** 開くたびにヘッダーを読み直し、取得済みのページも失うので、同じファイルは開いたものを使い回す */
  private readonly maps = new Map<string, Promise<SpatialIdMap<number>>>();
  /**
   * 同じ Map を複数のタイルが同時に評価すると、Wasm が借用中の値を奪おうとして panic し、
   * 以後すべてのタイルが失敗する。そのため評価は1つずつ直列に行う
   */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly running = new Map<number, AbortController>();

  handle(request: SidWorkerRequest) {
    if (request.type === "cancel") {
      this.running.get(request.id)?.abort();
      return;
    }
    // await しない。通信を待つあいだに次のタイルの評価を進める
    void this.run(request.id, request);
  }

  private async run(id: number, request: TileRequest) {
    const controller = new AbortController();
    this.running.set(id, controller);
    try {
      const turn = this.queue.then(() =>
        controller.signal.aborted
          ? undefined
          : this.evaluate(request, controller.signal),
      );
      this.queue = turn.catch(() => {});
      const tile = await turn;
      if (!tile || controller.signal.aborted) return;
      self.postMessage({ id, tile } satisfies SidWorkerResponse, {
        transfer: VoxelTile.transferables(tile),
      });
    } catch (e) {
      if (controller.signal.aborted) return;
      console.error("Sid tile load error:", e);
      self.postMessage({ id, error: String(e) } satisfies SidWorkerResponse);
    } finally {
      this.running.delete(id);
    }
  }

  private async evaluate(
    { layers, x, y, z }: TileRequest,
    signal: AbortSignal,
  ): Promise<VoxelTile> {
    const zoom = ZoomLevel.create(z);
    if (x < 0 || x > zoom.xyMax() || y < 0 || y > zoom.xyMax()) {
      return VoxelTile.build([]);
    }
    // 高さは実用範囲（-2000m〜10000m）に絞る
    const metersPerF = 33554432 / 2 ** z;
    const tile = RangeId.create(
      z,
      [
        Math.max(zoom.fMin(), Math.floor(-2000 / metersPerF)),
        Math.min(zoom.fMax(), Math.ceil(10000 / metersPerF)),
      ],
      x,
      y,
    );

    await this.parallel;
    const outputZoom = Math.min(SID_MAX_ZOOM, z + TileEvaluator.DETAIL_LEVELS);
    const read = async () => {
      const queries = await Promise.all(
        layers.map(async (layer) =>
          this.layerQuery(
            Query.from(await this.open(layer.table)),
            layer,
            outputZoom,
          ),
        ),
      );
      return (
        queries
          .reduce((merged, query) => merged.merge(query, "max"))
          .extrudeF(TileEvaluator.BASE_Z, 0, 19, "max")
          // signal を渡すと、評価中の Wasm を途中で止めて panic し、以後のタイルが読めなくなる
          .get(tile)
      );
    };
    try {
      return VoxelTile.build([...(await read())]);
    } catch (e) {
      if (signal.aborted || !String(e).includes("modified after it was opened"))
        throw e;
      // サーバー側でファイルが差し替わると、開いたままのハンドルは以後ずっと失敗する。
      // 開き直さない限り復旧しないので、キャッシュを捨てて1回だけやり直す
      for (const { table } of layers) this.maps.delete(table.url);
      return VoxelTile.build([...(await read())]);
    }
  }

  private layerQuery(
    source: Query<number, ReadAsync>,
    { falloff, intScale }: Layer,
    outputZoom: number,
  ): Query<number, ReadAsync> {
    // 出力より細かいマス目で広げても見た目はほぼ変わらず、マスが増えて評価が重くなる。
    // そこで出力ズームのマス目で広げ、距離はおよそ同じ長さになるマス数に丸める
    const falloffZoom = Math.min(outputZoom, TileEvaluator.BASE_Z);
    const cells = (n: number) =>
      Math.round(n * 2 ** (falloffZoom - TileEvaluator.BASE_Z));

    let query = source.zoomOut(outputZoom, "max");
    if (cells(falloff.x) > 0)
      query = query.falloffX(falloffZoom, cells(falloff.x), "max");
    if (cells(falloff.y) > 0)
      query = query.falloffY(falloffZoom, cells(falloff.y), "max");
    if (cells(falloff.f) > 0)
      query = query.falloffF(falloffZoom, cells(falloff.f), "max");

    const { min, max } = intScale;
    if (min === COLOR_SCALE_MIN && max === COLOR_SCALE_MAX) return query;
    const gain = (max - min) / (COLOR_SCALE_MAX - COLOR_SCALE_MIN);
    return query.mapValues((value) => Math.round(value * gain + min));
  }

  private open({ url, valueType }: SidTable) {
    let opened = this.maps.get(url);
    if (!opened) {
      opened = SpatialIdMap.open(url, valueType);
      // 失敗を握ったままにせず、次回開き直せるようにする
      opened.catch(() => this.maps.delete(url));
      this.maps.set(url, opened);
    }
    return opened;
  }
}

const evaluator = new TileEvaluator();
self.onmessage = ({ data }: MessageEvent<SidWorkerRequest>) =>
  evaluator.handle(data);
