import type { DiskValueType } from "@airbee-project/spatial-id/collection/http";

/** 数値として読めない型（bool, string）は色に変換できないので扱わない */
export type NumericValueType = Exclude<DiskValueType, "bool" | "string">;

export type SidTable = {
  /** バケット内のキー。拡張子込み */
  name: string;
  /** Worker からも読めるよう絶対URLにしてある */
  url: string;
  size: number;
  valueType: NumericValueType;
};

/** 最大ズーム。ファイルに記録された ID の細かさに合わせる */
export const SID_MAX_ZOOM = 25;

/**
 * 既定は同一オリジンの `/sid`。配信元（s3.airbee.jp）は CORS を許可しておらず、
 * 並列実行に要る COEP: require-corp の下では別オリジンの読み込みもできないため、プロキシ経由にする。
 */
const baseUrl = new URL(
  (import.meta.env.VITE_SID_BASE_URL ?? "/sid").replace(/\/+$/, ""),
  self.location.href,
);

/** ヘッダーで値の型名が始まる位置。先頭に長さ1バイトが付く */
const VALUE_TYPE_OFFSET = 30;
const HEADER_BYTES = 64;
const NUMERIC_TYPES: readonly string[] = [
  "u8",
  "u16",
  "u32",
  "u64",
  "i8",
  "i16",
  "i32",
  "i64",
] satisfies NumericValueType[];

/** Wasm を読み込まずに型名を知るため、ヘッダーだけを直接読む */
async function readValueType(
  url: string,
  signal?: AbortSignal,
): Promise<NumericValueType | null> {
  const res = await fetch(url, {
    headers: { Range: `bytes=0-${HEADER_BYTES - 1}` },
    signal,
  });
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const name = new TextDecoder().decode(
    bytes.subarray(
      VALUE_TYPE_OFFSET + 1,
      VALUE_TYPE_OFFSET + 1 + bytes[VALUE_TYPE_OFFSET],
    ),
  );
  return NUMERIC_TYPES.includes(name) ? (name as NumericValueType) : null;
}

/** バケットの一覧（S3 の ListObjects 形式）から、読める .sid ファイルを返す */
export async function listSidTables(signal?: AbortSignal): Promise<SidTable[]> {
  const res = await fetch(baseUrl, { signal });
  if (!res.ok)
    throw new Error(`ファイル一覧の取得に失敗しました (${res.status})`);
  const xml = new DOMParser().parseFromString(await res.text(), "text/xml");

  const files = [...xml.getElementsByTagName("Contents")]
    .map((el) => ({
      name: el.getElementsByTagName("Key")[0]?.textContent ?? "",
      size: Number(el.getElementsByTagName("Size")[0]?.textContent ?? 0),
    }))
    .filter((file) => file.name.endsWith(".sid"));

  const tables = await Promise.all(
    files.map(async (file) => {
      const url = `${baseUrl.href}/${encodeURIComponent(file.name)}`;
      const valueType = await readValueType(url, signal).catch((e) => {
        if ((e as Error).name === "AbortError") throw e;
        return null;
      });
      return valueType ? { ...file, url, valueType } : null;
    }),
  );
  return tables.filter((table) => table !== null);
}
