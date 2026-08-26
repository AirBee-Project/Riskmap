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
  pickable: boolean;
  togglePicking: () => void;
  geoidHeight: number;
  setGeoidHeight: (geoidHeight: number) => void;
}

export const useMapStore = create<MapStore>((set) => ({
  // plateau データが入っている室蘭付近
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

  pickable: false,
  togglePicking: () => set((state) => ({ pickable: !state.pickable })),

  // egm96の計算が完了するまでの初期値（日本付近の平均的なジオイド高を設定し、描画時のカクつきを防止）
  geoidHeight: 31.0,
  setGeoidHeight: (geoidHeight) => set({ geoidHeight }),
}));
