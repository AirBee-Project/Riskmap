import { Tile3DLayer } from "@deck.gl/geo-layers";
import type { Tile3D, Tileset3D } from "@loaders.gl/tiles";

const PLATEAU_TILESET_URL =
  "https://api.plateauview.mlit.go.jp/datacatalog/3dtiles/all-bldg-lod1-latest/tileset.json";

const BUILDING_BASE_COLOR = [0.78, 0.78, 0.78, 1];

const TILE_MEMORY_MB = 256;

type GltfPrimitive = { attributes?: Record<string, unknown> };
type GltfMaterial = {
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    metallicFactor?: number;
    roughnessFactor?: number;
  };
};
type Gltf = {
  meshes?: { primitives?: GltfPrimitive[] }[];
  materials?: GltfMaterial[];
};

const RENDER_ATTRIBUTES = /^(POSITION|NORMAL|TANGENT|TEXCOORD_\d+|COLOR_\d+)$/;

function stripNonRenderAttributes(gltf: Gltf | undefined): void {
  for (const mesh of gltf?.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      for (const name of Object.keys(primitive.attributes ?? {})) {
        if (!RENDER_ATTRIBUTES.test(name)) delete primitive.attributes?.[name];
      }
    }
  }
}

function applyMatteGrey(gltf: Gltf | undefined): void {
  for (const material of gltf?.materials ?? []) {
    material.pbrMetallicRoughness = {
      ...material.pbrMetallicRoughness,
      baseColorFactor: BUILDING_BASE_COLOR,
      metallicFactor: 0,
      roughnessFactor: 1,
    };
  }
}

function prepareTile(tile: Tile3D): void {
  const gltf = (tile.content as { gltf?: Gltf } | undefined)?.gltf;
  stripNonRenderAttributes(gltf);
  applyMatteGrey(gltf);
}

export function createPlateauLayer() {
  return new Tile3DLayer({
    id: "plateau-buildings",
    data: PLATEAU_TILESET_URL,
    pickable: false,
    onTilesetLoad: (tileset: Tileset3D) => {
      tileset.options.maximumMemoryUsage = TILE_MEMORY_MB;
    },
    onTileLoad: prepareTile,
    _subLayerProps: {
      scenegraph: { _lighting: "pbr" },
    },
  });
}
