import { create } from "zustand";
import type { TableRef } from "../api/kasane/types";

export type ColorScaleFunction = "linear";

export type NumericColorScale = {
  fn: ColorScaleFunction;
  min: number;
  max: number;
};

export type EnumColorScale = {
  values: Record<string, number>;
};

export type BufferConfig = {
  x: number;
  y: number;
  f: number;
};

export type Layer = {
  id: string;
  table: TableRef;
  buffer: BufferConfig;
  numericScale: NumericColorScale;
  enumScale: EnumColorScale;
};

export const DEFAULT_BUFFER: BufferConfig = { x: 5, y: 5, f: 3 };

/** 時間テーブルは falloff の対象セルが時刻ぶん増えるため、既定では膨らませない */
export const NO_BUFFER: BufferConfig = { x: 0, y: 0, f: 0 };

export const COLOR_SCALE_MIN = 0;
export const COLOR_SCALE_MAX = 100;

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

export function createLayer(table: TableRef): Layer {
  const choices =
    table.constraints?.type === "Enum" ? table.constraints.choices : [];
  return {
    id: crypto.randomUUID(),
    table,
    buffer: { ...(table.is_temporal ? NO_BUFFER : DEFAULT_BUFFER) },
    numericScale: {
      fn: "linear",
      min: COLOR_SCALE_MIN,
      max: COLOR_SCALE_MAX,
    },
    enumScale: { values: createInitialEnumValues(choices) },
  };
}

export function isNumericLayer(layer: Layer): boolean {
  return layer.table.data_type === "Int" || layer.table.data_type === "Float";
}

export function isEnumLayer(layer: Layer): boolean {
  return layer.table.data_type === "Enum";
}

export function isPresenceLayer(layer: Layer): boolean {
  return layer.table.data_type === "Presence";
}

export function isTemporalLayer(layer: Layer): boolean {
  return layer.table.is_temporal === true;
}

interface LayerState {
  availableTables: TableRef[];
  layers: Layer[];
  isSelectorOpen: boolean;
  tablesLoading: boolean;
  loading: boolean;
  error: string | null;
  /** 「変更を保存」で加算。編集途中の値でクエリを飛ばさないための区切り */
  queryRevision: number;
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
