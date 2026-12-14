import { TileLayer, _Tileset2D as Tileset2D } from "@deck.gl/geo-layers";
import { SolidPolygonLayer } from "@deck.gl/layers";
import { useMemo } from "react";
import { SID_MAX_ZOOM } from "../../api/sid/catalog";
import type { SidGraph } from "../../graph/model";
import { toSidGraph, useGraphStore } from "../../graph/store";
import { SidWorkerClient } from "../../workers/sidWorkerClient";
import type { VoxelTile } from "../../workers/voxelTile";

/** 画面の中心に近いタイルから読む。見ている場所が先に埋まる */
class CenterFirstTileset extends Tileset2D {
  getTileIndices(opts: Parameters<Tileset2D["getTileIndices"]>[0]) {
    const indices = super.getTileIndices(opts);
    const { longitude, latitude } = opts.viewport as Partial<{
      longitude: number;
      latitude: number;
    }>;
    if (longitude === undefined || latitude === undefined) return indices;

    const latRad = (latitude * Math.PI) / 180;
    const cx = (longitude + 180) / 360;
    const cy =
      (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;
    const distance = ({ x, y, z }: { x: number; y: number; z: number }) =>
      (x + 0.5 - cx * 2 ** z) ** 2 + (y + 0.5 - cy * 2 ** z) ** 2;
    return indices.sort((a, b) => distance(a) - distance(b));
  }
}

export function useSidTileLayer() {
  const nodes = useGraphStore((s) => s.nodes);
  const edges = useGraphStore((s) => s.edges);
  const cacheRevision = useGraphStore((s) => s.cacheRevision);

  // ノードを動かしただけで読み直さないよう、評価に関わる部分が変わったときだけ作り直す
  const graphKey = JSON.stringify(toSidGraph(nodes, edges));
  const graph = useMemo(() => JSON.parse(graphKey) as SidGraph, [graphKey]);
  const hasSource = graph.nodes.some((n) => n.data.kind === "source");

  const tileLayers = useMemo(
    () =>
      !hasSource
        ? []
        : [
            new TileLayer<VoxelTile>({
              // id が変わるとタイルのキャッシュも捨てられる。これがキャッシュクリアの実体
              id: `sid-${cacheRevision}`,
              maxZoom: SID_MAX_ZOOM,
              zRange: [-50, 500],
              tileSize: 512,
              TilesetClass: CenterFirstTileset,
              // タイル枚数ではなくメモリ量で打ち切る。VoxelTile.byteLength を見る
              maxCacheByteSize: 64 * 1024 * 1024,
              maxRequests: 20,
              // 取り消しが Worker まで届くので、待ち時間は短くてよい
              debounceTime: 50,
              refinementStrategy: "no-overlap",
              getTileData: ({ index, signal }) =>
                SidWorkerClient.shared.fetchTile({ graph, ...index }, signal),
              // グラフを変えたら、表示中のタイルを残したまま読み直す
              updateTriggers: { getTileData: graphKey },
              renderSubLayers: ({ id, data }) =>
                data?.length
                  ? new SolidPolygonLayer({
                      id: `${id}-voxel`,
                      data: data as unknown as SolidPolygonLayer["props"]["data"],
                      positionFormat: "XYZ",
                      _normalize: false,
                      _windingOrder: "CCW",
                      extruded: true,
                      material: {
                        ambient: 1,
                        diffuse: 0,
                        shininess: 1,
                        specularColor: [0, 0, 0],
                      },
                      parameters: { cullMode: "back" },
                    })
                  : null,
            }),
          ],
    [graph, graphKey, hasSource, cacheRevision],
  );
  return { layers: tileLayers };
}
