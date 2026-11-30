import type { MapViewState } from "@deck.gl/core";
import { create } from "zustand";

interface MapStore {
  viewState: MapViewState;
  setViewState: (viewState: MapViewState) => void;
  isAutoRotating: boolean;
  toggleAutoRotation: () => void;
  pickable: boolean;
  togglePicking: () => void;
}

export const useMapStore = create<MapStore>((set) => ({
  // 室蘭付近
  viewState: {
    longitude: 141.00368,
    latitude: 42.35186,
    zoom: 18,
    pitch: 0,
    bearing: 0,
  },
  setViewState: (viewState) => set({ viewState }),
  isAutoRotating: false,
  toggleAutoRotation: () =>
    set((state) => ({ isAutoRotating: !state.isAutoRotating })),

  pickable: false,
  togglePicking: () => set((state) => ({ pickable: !state.pickable })),
}));
