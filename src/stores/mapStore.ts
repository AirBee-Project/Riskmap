import { FlyToInterpolator, type MapViewState } from "@deck.gl/core";
import { create } from "zustand";

interface MapStore {
  viewState: MapViewState;
  setViewState: (viewState: MapViewState) => void;
  flyTo: (
    longitude: number,
    latitude: number,
    zoom?: number,
    pitch?: number,
  ) => void;
  isAutoRotating: boolean;
  toggleAutoRotation: () => void;
}

export const useMapStore = create<MapStore>((set) => ({
  // plateau データが入っている室蘭付近。クエリは QUERY_MIN_ZOOM 以上でしか走らないので、
  // 初期ズームもそれを超える値にしておく。
  viewState: {
    longitude: 141.00368,
    latitude: 42.35186,
    zoom: 18,
    pitch: 0,
    bearing: 0,
  },
  setViewState: (viewState) => set({ viewState }),
  flyTo: (longitude, latitude, zoom = 15, pitch = 45) =>
    set((state) => ({
      viewState: {
        ...state.viewState,
        longitude,
        latitude,
        zoom,
        pitch,
        bearing: 0,
        transitionDuration: 1000,
        transitionInterpolator: new FlyToInterpolator(),
      },
    })),
  isAutoRotating: false,
  toggleAutoRotation: () =>
    set((state) => ({ isAutoRotating: !state.isAutoRotating })),
}));
