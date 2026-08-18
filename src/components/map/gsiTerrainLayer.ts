import { TerrainLayer } from "@deck.gl/geo-layers";
import { load } from "@loaders.gl/core";
import { TerrainWorkerLoader } from "@loaders.gl/terrain";

const GSI_DEM_TILE_URL =
  "https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png";

// 地面のマット感をPLATEAU建物(BUILDING_BASE_COLOR)より僅かに明るいグレーにして、
// 建物のシルエットが地形から浮き上がって見えるようにする
const TERRAIN_BASE_COLOR: [number, number, number] = [222, 222, 216];

// 地理院標高タイルの独自RGBエンコーディング(標高0.01m単位)は
// height = R*655.36 + G*2.56 + B*0.01 で、TerrainLayerの線形デコーダ(elevationDecoder)と一致する。
// ただし計測範囲外(nodata)・海面下の地形はR>=128で別の折り返しルールになるため、
// 線形デコーダにそのまま渡すと巨大な高さスパイクになる。日本の実標高は最大でもR=5程度(富士山)なので、
// R>=128のピクセルは全て「デコード不能」とみなす。
const INVALID_R_THRESHOLD = 128;
// 欠測ピクセルを一律0mに潰すと、周辺の谷地・水面などに点在する小さな欠測領域の境界に
// 段差(トゲ)が発生する。RGB各チャンネルの線形結合=標高なので、RGB空間のまま
// 周囲の有効ピクセルの平均値で埋める(近傍平均を波及させ、より遠くの欠測も段階的に埋める)
const FILL_PASSES = 8;

function averageValidNeighbors(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  remaining: Set<number>,
  i: number,
): [number, number, number] | null {
  const x = i % width;
  const y = Math.floor(i / width);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (remaining.has(ni)) continue;
      sumR += data[ni * 4];
      sumG += data[ni * 4 + 1];
      sumB += data[ni * 4 + 2];
      count++;
    }
  }
  if (count === 0) return null;
  return [
    Math.round(sumR / count),
    Math.round(sumG / count),
    Math.round(sumB / count),
  ];
}

function fillInvalidPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  const remaining = new Set<number>();
  for (let i = 0; i < width * height; i++) {
    if (data[i * 4] >= INVALID_R_THRESHOLD) remaining.add(i);
  }

  for (let pass = 0; pass < FILL_PASSES && remaining.size > 0; pass++) {
    const resolved: Array<[number, number, number, number]> = [];
    for (const i of remaining) {
      const rgb = averageValidNeighbors(data, width, height, remaining, i);
      if (rgb) resolved.push([i, ...rgb]);
    }
    if (resolved.length === 0) break;
    for (const [i, r, g, b] of resolved) {
      data[i * 4] = r;
      data[i * 4 + 1] = g;
      data[i * 4 + 2] = b;
      remaining.delete(i);
    }
  }

  // 陸地から遠く離れた大きな欠測領域(外洋など)は0mにフォールバック
  for (const i of remaining) {
    data[i * 4] = 0;
    data[i * 4 + 1] = 0;
    data[i * 4 + 2] = 0;
  }
}

async function fetchCleanedGsiDem(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  const bitmap = await createImageBitmap(await response.blob());

  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D context unavailable");
  context.drawImage(bitmap, 0, 0);

  const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
  fillInvalidPixels(imageData.data, canvas.width, canvas.height);
  context.putImageData(imageData, 0, 0);

  const cleanedBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve),
  );
  if (!cleanedBlob) throw new Error("Failed to encode cleaned DEM tile");
  return cleanedBlob.arrayBuffer();
}

async function fetchGsiDem(
  url: string,
  context: { propName: string; loadOptions?: Record<string, unknown> },
) {
  if (context.propName !== "elevationData") {
    return load(url, TerrainWorkerLoader, context.loadOptions);
  }
  const cleaned = await fetchCleanedGsiDem(url);
  return load(cleaned, TerrainWorkerLoader, context.loadOptions);
}

const GSI_ELEVATION_DECODER = {
  rScaler: 655.36,
  gScaler: 2.56,
  bScaler: 0.01,
};

export function createGsiTerrainLayer() {
  return new TerrainLayer({
    id: "gsi-terrain",
    elevationData: GSI_DEM_TILE_URL,
    // PLATEAU建物側のジオイド補正(plateauLayer.ts)とは異なり、
    // ここにgeoidHeightを加算するとPLATEAU建物より地形が高くなり建物が埋もれてしまうことを
    // 実機検証で確認済み。deck.glの同一パイプライン内ではGSI標高の生値がPLATEAU建物の
    // 補正済み基準と一致するため、オフセットは付与しない
    elevationDecoder: { ...GSI_ELEVATION_DECODER, offset: 0 },
    fetch: fetchGsiDem,
    minZoom: 1,
    maxZoom: 14,
    meshMaxError: 1,
    color: TERRAIN_BASE_COLOR,
    pickable: false,
  });
}
