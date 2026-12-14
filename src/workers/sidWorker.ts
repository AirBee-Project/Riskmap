import { enableParallel } from "@airbee-project/spatial-id";
import { SpatialIdMap } from "@airbee-project/spatial-id/collection/http";
import { Query, type ReadAsync } from "@airbee-project/spatial-id/query";
import { RangeId, ZoomLevel } from "@airbee-project/spatial-id/spatial-id";
import { findSidTable, type SidTable } from "../api/sid/catalog";
import {
  COLOR_SCALE_MAX,
  COLOR_SCALE_MIN,
  type SidGraph,
  type SidNodeData,
} from "../graph/model";
import type {
  SidWorkerRequest,
  SidWorkerResponse,
  TileRequest,
} from "./sidWorkerClient";
import { VoxelTile } from "./voxelTile";

type SidQuery = Query<number, ReadAsync>;

/** タイル1枚のクエリ評価とジオメトリ生成を Worker の中で済ませ、結果だけを転送する */
class TileEvaluator {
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
    { graph, x, y, z }: TileRequest,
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
    const read = async () => {
      const query = await this.compile(graph);
      // signal を渡すと、評価中の Wasm を途中で止めて panic し、以後のタイルが読めなくなる
      return query?.get(tile);
    };
    const build = async () => {
      const result = await read();
      return VoxelTile.build(result ? [...result] : []);
    };
    try {
      return await build();
    } catch (e) {
      if (signal.aborted || !String(e).includes("modified after it was opened"))
        throw e;
      // サーバー側でファイルが差し替わると、開いたままのハンドルは以後ずっと失敗する。
      // 開き直さない限り復旧しないので、キャッシュを捨てて1回だけやり直す
      this.maps.clear();
      return await build();
    }
  }

  /**
   * グラフを出力ノードからさかのぼって Query に組み立てる。
   * つながっていないノードは評価せず、出力に届く経路がなければ `undefined` を返す。
   */
  private async compile(
    graph: SidGraph,
  ): Promise<SidQuery | undefined> {
    const data = new Map(graph.nodes.map((node) => [node.id, node.data]));
    const inputs = new Map<string, string[]>();
    for (const edge of graph.edges) {
      const sources = inputs.get(edge.target) ?? [];
      sources[edge.handle] = edge.source;
      inputs.set(edge.target, sources);
    }

    const built = new Map<string, Promise<SidQuery | undefined>>();
    const build = (id: string, path: ReadonlySet<string>) => {
      const cached = built.get(id);
      if (cached) return cached;
      const pending = this.buildNode(id, data, inputs, path, build);
      built.set(id, pending);
      return pending;
    };

    const output = graph.nodes.find((node) => node.data.kind === "output");
    if (!output) return undefined;
    return build(output.id, new Set());
  }

  private async buildNode(
    id: string,
    data: ReadonlyMap<string, SidNodeData>,
    inputs: ReadonlyMap<string, string[]>,
    path: ReadonlySet<string>,
    build: (
      id: string,
      path: ReadonlySet<string>,
    ) => Promise<SidQuery | undefined>
  ): Promise<SidQuery | undefined> {
    // 環があると組み立てが終わらないので、通ってきたノードに戻ったら切る
    if (path.has(id)) return undefined;
    const node = data.get(id);
    if (!node) return undefined;

    if (node.kind === "source") {
      const table = findSidTable(node.tableId);
      if (!table) return undefined;
      return Query.from(await this.open(table));
    }

    const here = new Set(path).add(id);
    const sources = inputs.get(id) ?? [];
    const [first, second] = await Promise.all([
      sources[0] === undefined ? undefined : build(sources[0], here),
      sources[1] === undefined ? undefined : build(sources[1], here),
    ]);

    if (node.kind === "merge") {
      // 片側だけつながっているあいだは、そのまま通す
      if (!first || !second) return first ?? second;
      return first.merge(second, node.policy);
    }
    if (!first) return undefined;
    return this.applyUnary(node, first);
  }

  private applyUnary(
    node: Exclude<SidNodeData, { kind: "source" | "merge" }>,
    input: SidQuery,
  ): SidQuery {
    switch (node.kind) {
      case "output":
        return input;
      case "zoomOut":
        return input.zoomOutFxy(node.z, node.policy);
      case "falloff":
        return TileEvaluator.falloff(node, input);
      case "extrude":
        return TileEvaluator.extrude(node, input);
      case "shift":
        return TileEvaluator.shift(node, input);
      case "scale":
        return TileEvaluator.scale(node, input);
    }
  }

  private static falloff(
    node: Extract<SidNodeData, { kind: "falloff" }>,
    input: SidQuery,
  ): SidQuery {
    const { z, radius } = node;
    if (radius <= 0) return input;
    const options = {
      pattern: node.pattern,
      ...(node.direction === "both" ? {} : { direction: node.direction }),
    };
    const apply = {
      x: input.falloffX,
      y: input.falloffY,
      f: input.falloffF,
    }[node.axis];
    return apply.call(input, z, radius, node.policy, options);
  }

  private static extrude(
    { axis, z, start, end, policy }: Extract<SidNodeData, { kind: "extrude" }>,
    input: SidQuery,
  ): SidQuery {
    const apply = {
      x: input.extrudeX,
      y: input.extrudeY,
      f: input.extrudeF,
    }[axis];
    return apply.call(input, z, start, end, policy);
  }

  private static shift(
    { axis, z, index }: Extract<SidNodeData, { kind: "shift" }>,
    input: SidQuery,
  ): SidQuery {
    const apply = { x: input.shiftX, y: input.shiftY, f: input.shiftF }[axis];
    return apply.call(input, z, index);
  }

  private static scale(
    { min, max }: Extract<SidNodeData, { kind: "scale" }>,
    input: SidQuery,
  ): SidQuery {
    if (min === COLOR_SCALE_MIN && max === COLOR_SCALE_MAX) return input;
    const gain = (max - min) / (COLOR_SCALE_MAX - COLOR_SCALE_MIN);
    // 値は COLOR_SCALE_MIN〜COLOR_SCALE_MAX の整数に収まるので、対応表を全部並べられる
    return input.remapOr(
      Array.from({ length: COLOR_SCALE_MAX - COLOR_SCALE_MIN + 1 }, (_, i) => {
        const value = COLOR_SCALE_MIN + i;
        return [value, Math.round(value * gain + min)] as const;
      }),
      min,
    );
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
