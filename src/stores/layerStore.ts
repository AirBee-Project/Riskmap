import { create } from "zustand";
import type { SidTable } from "../api/sid/catalog";

export type ColorScaleFunction = "linear";

export type IntColorScale = {
  fn: ColorScaleFunction;
  min: number;
  max: number;
};

export type FalloffConfig = {
  x: number;
  y: number;
  f: number;
};

export type Layer = {
  id: string;
  table: SidTable;
  falloff: FalloffConfig;
  intScale: IntColorScale;
};

export const DEFAULT_FALLOFF: FalloffConfig = { x: 5, y: 5, f: 0 };

export const COLOR_SCALE_MIN = 0;
export const COLOR_SCALE_MAX = 100;

export function createLayer(table: SidTable): Layer {
  return {
    id: crypto.randomUUID(),
    table,
    falloff: { ...DEFAULT_FALLOFF },
    intScale: {
      fn: "linear",
      min: COLOR_SCALE_MIN,
      max: COLOR_SCALE_MAX,
    },
  };
}

interface LayerState {
  availableTables: SidTable[];
  layers: Layer[];
  isSelectorOpen: boolean;
  tablesLoading: boolean;
  loading: boolean;
  error: string | null;
  queryRevision: number;
  cacheRevision: number;

  setAvailableTables: (tables: SidTable[]) => void;
  setTablesLoading: (loading: boolean) => void;
  openSelector: () => void;
  closeSelector: () => void;
  addLayer: (table: SidTable) => void;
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
