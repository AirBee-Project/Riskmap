import { meanSeaLevel } from "egm96-universal";

/**
 * EGM96のジオイド高計算を専用Workerへ隔離する。
 * `egm96-universal` は全球グリッドをJSリテラルとして埋め込んでおり単体で2.7MB超。
 * メインスレッドで動的importすると、その場でパース・評価が走りタイル読み込みと
 * 帯域・メインスレッドを取り合ってジャンクの原因になっていた。
 */

type GeoidRequest = { id: number; latitude: number; longitude: number };
type GeoidResponse = { id: number; height: number };

self.onmessage = (e: MessageEvent<GeoidRequest>) => {
  const { id, latitude, longitude } = e.data;
  const height = meanSeaLevel(latitude, longitude);
  const msg: GeoidResponse = { id, height };
  self.postMessage(msg);
};
