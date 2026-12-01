import { create } from "zustand";
import type { SidTable } from "../api/sid/catalog";

export type IntColorScale = {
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

export const COLOR_SCALE_MIN = 0;
export const COLOR_SCALE_MAX = 100;

interface LayerState {
  availableTables: SidTable[];
  layers: Layer[];
  isSelectorOpen: boolean;
  tablesLoading: boolean;
  error: string | null;
  cacheRevision: number;

  setAvailableTables: (tables: SidTable[]) => void;
  setTablesLoading: (loading: boolean) => void;
  openSelector: () => void;
  closeSelector: () => void;
  addLayers: (tables: SidTable[]) => void;
  removeLayer: (id: string) => void;
  updateLayer: (
    id: string,
    patch: Partial<Omit<Layer, "id" | "table">>,
  ) => void;
  setError: (error: string | null) => void;
  incrementCacheRevision: () => void;
}

export const useLayerStore = create<LayerState>((set) => ({
  availableTables: [],
  layers: [],
  isSelectorOpen: false,
  tablesLoading: false,
  error: null,
  cacheRevision: 0,

  setAvailableTables: (availableTables) => set({ availableTables }),
  setTablesLoading: (tablesLoading) => set({ tablesLoading }),
  openSelector: () => set({ isSelectorOpen: true }),
  closeSelector: () => set({ isSelectorOpen: false }),

  addLayers: (tables) =>
    set((state) => ({
      layers: [
        ...state.layers,
        ...tables.map(
          (table): Layer => ({
            id: crypto.randomUUID(),
            table,
            falloff: { x: 5, y: 5, f: 0 },
            intScale: {
              min: COLOR_SCALE_MIN,
              max: COLOR_SCALE_MAX,
            },
          }),
        ),
      ],
      isSelectorOpen: false,
    })),

  removeLayer: (id) =>
    set((state) => ({
      layers: state.layers.filter((l) => l.id !== id),
    })),

  updateLayer: (id, patch) =>
    set((state) => ({
      layers: state.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    })),

  setError: (error) => set({ error }),
  incrementCacheRevision: () =>
    set((state) => ({ cacheRevision: state.cacheRevision + 1 })),
}));
