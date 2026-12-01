import { TileLayer, _Tileset2D as Tileset2D } from "@deck.gl/geo-layers";
import { SolidPolygonLayer } from "@deck.gl/layers";
import { useMemo } from "react";
import { SID_MAX_ZOOM } from "../../api/sid/catalog";
import { useLayerStore } from "../../stores/layerStore";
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

/**
 * これより引いた視点ではタイルを読まない。ライブラリは集約する前の葉をタイルの範囲ぶん全部読むので、
 * 1段引くごとにタイル1枚で読む量がおよそ4倍になる。タイルが 512px なので、地図のズームでは 15.5 以上で読む
 */
const MIN_TILE_ZOOM = 13;

export function useSidTileLayer(zoom: number) {
  const layers = useLayerStore((s) => s.layers);
  const cacheRevision = useLayerStore((s) => s.cacheRevision);
  // TileLayer と同じ丸め方。512px のタイルは地図のズームより1段粗い
  const zoomedOut = Math.round(zoom - 1) < MIN_TILE_ZOOM;

  // minZoom で止めると、引く前に始めた読み込みが取り消されずに続く。レイヤーごと外せば取り消される
  const tileLayers = useMemo(
    () =>
      layers.length === 0 || zoomedOut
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
                SidWorkerClient.shared.fetchTile({ layers, ...index }, signal),
              // レイヤーを変えたら、表示中のタイルを残したまま読み直す
              updateTriggers: { getTileData: layers },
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
    [layers, cacheRevision, zoomedOut],
  );
  return { layers: tileLayers, zoomedOut };
}
