import { create } from "zustand";
import type { TableRef } from "../api/kasane/types";

/**
 * 左パネルに積んだレイヤー（＝クエリ付きテーブル）を管理するストア。
 * ここに入っているレイヤーはすべて merge されて1本のクエリとして kasane に送られる。
 */

/** カラースケールの補間関数。今は直線のみ */
export type ColorScaleFunction = "linear";

/** Int / Float レイヤーのカラースケール設定 */
export type NumericColorScale = {
  fn: ColorScaleFunction;
  /** 出力値の下限。色は 0-100 に一対一対応するので、狭めるほど使う色域が狭くなる */
  min: number;
  /** 出力値の上限 */
  max: number;
};

/** Enum レイヤーのカラースケール設定。選択肢 → 0-100 の値 */
export type EnumColorScale = {
  /** 選択肢の文字列 → 割り当てる数値(0-100) */
  values: Record<string, number>;
};

/** XYF 各方向のバッファ半径（0 ならバッファなし） */
export type BufferConfig = {
  x: number;
  y: number;
  f: number;
};

export type Layer = {
  /** レイヤーの一意なID。同じテーブルを複数回追加できるようにテーブル名とは分ける */
  id: string;
  table: TableRef;
  buffer: BufferConfig;
  /** Int / Float の場合のみ有効 */
  numericScale: NumericColorScale;
  /** Enum の場合のみ有効 */
  enumScale: EnumColorScale;
};

/** カラーバーの下限・上限。UI 上の 0-100 と一致させる */
export const COLOR_SCALE_MIN = 0;
export const COLOR_SCALE_MAX = 100;

/**
 * Enum の選択肢へ 0-100 を等間隔で割り当てた初期値を作る。
 * 何も割り当てないと全選択肢が同じ色になってしまうため、追加時に必ず埋める。
 */
export function createInitialEnumValues(
  choices: string[],
): Record<string, number> {
  const values: Record<string, number> = {};
  if (choices.length === 0) return values;
  if (choices.length === 1) {
    values[choices[0]] = COLOR_SCALE_MAX;
    return values;
  }
  const step = (COLOR_SCALE_MAX - COLOR_SCALE_MIN) / (choices.length - 1);
  choices.forEach((choice, i) => {
    values[choice] = Math.round(COLOR_SCALE_MIN + step * i);
  });
  return values;
}

/** テーブル情報から、まだ何も編集していない状態のレイヤーを作る */
export function createLayer(table: TableRef): Layer {
  const choices =
    table.constraints?.type === "Enum" ? table.constraints.choices : [];
  return {
    id: crypto.randomUUID(),
    table,
    buffer: { x: 0, y: 0, f: 0 },
    numericScale: {
      fn: "linear",
      min: COLOR_SCALE_MIN,
      max: COLOR_SCALE_MAX,
    },
    enumScale: { values: createInitialEnumValues(choices) },
  };
}

/** レイヤーの値がカラースケール編集（数値）の対象か */
export function isNumericLayer(layer: Layer): boolean {
  return layer.table.data_type === "Int" || layer.table.data_type === "Float";
}

/** レイヤーの値が Enum か */
export function isEnumLayer(layer: Layer): boolean {
  return layer.table.data_type === "Enum";
}

interface LayerState {
  /** 選択パネルに並べる、サーバー上の全テーブル */
  availableTables: TableRef[];
  /** 左パネルに積まれたレイヤー。先頭が一覧の上 */
  layers: Layer[];
  /** 新規レイヤー選択パネルの開閉 */
  isSelectorOpen: boolean;
  /** テーブル一覧の読み込み中フラグ */
  tablesLoading: boolean;
  /** タイル取得中フラグ */
  loading: boolean;
  error: string | null;
  /**
   * 「変更を保存」で加算する。地図側はこの値をキーに含めてタイルを取り直す。
   * 編集途中の値でクエリが飛ばないよう、保存するまで描画には反映しない。
   */
  queryRevision: number;
  /** キャッシュクリア時に加算して DeckGL に再フェッチさせる */
  cacheRevision: number;

  setAvailableTables: (tables: TableRef[]) => void;
  setTablesLoading: (loading: boolean) => void;
  openSelector: () => void;
  closeSelector: () => void;
  addLayer: (table: TableRef) => void;
  removeLayer: (id: string) => void;
  updateLayer: (
    id: string,
    patch: Partial<Omit<Layer, "id" | "table">>,
  ) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  commitQuery: () => void;
  incrementCacheRevision: () => void;
}

export const useLayerStore = create<LayerState>((set) => ({
  availableTables: [],
  layers: [],
  isSelectorOpen: false,
  tablesLoading: false,
  loading: false,
  error: null,
  queryRevision: 0,
  cacheRevision: 0,

  setAvailableTables: (availableTables) => set({ availableTables }),
  setTablesLoading: (tablesLoading) => set({ tablesLoading }),
  openSelector: () => set({ isSelectorOpen: true }),
  closeSelector: () => set({ isSelectorOpen: false }),

  addLayer: (table) =>
    set((state) => ({
      layers: [...state.layers, createLayer(table)],
      isSelectorOpen: false,
      // 追加した時点で（クエリ未設定のまま）そのまま地図に出す
      queryRevision: state.queryRevision + 1,
    })),

  removeLayer: (id) =>
    set((state) => ({
      layers: state.layers.filter((l) => l.id !== id),
      queryRevision: state.queryRevision + 1,
    })),

  updateLayer: (id, patch) =>
    set((state) => ({
      layers: state.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    })),

  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  commitQuery: () =>
    set((state) => ({ queryRevision: state.queryRevision + 1 })),
  incrementCacheRevision: () =>
    set((state) => ({ cacheRevision: state.cacheRevision + 1 })),
}));
