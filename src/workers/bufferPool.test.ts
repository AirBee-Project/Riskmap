import { beforeEach, describe, expect, it } from "vitest";
import {
  clearBufferPool,
  getBuffer,
  pooledByteLength,
  releaseBuffers,
} from "./bufferPool";

beforeEach(clearBufferPool);

/**
 * プールが壊れても例外は出ず、確保のたびに new されて描画がじわじわ重くなるだけ。
 * 静かに劣化する種類なので、再利用が実際に起きていることを同一性で確認する。
 */
describe("bufferPool", () => {
  it("返したバッファが次の確保で使い回されること", () => {
    const first = getBuffer(1000);
    releaseBuffers([first]);
    expect(getBuffer(1000)).toBe(first);
  });

  it("同じバケットに入る大きさなら使い回されること", () => {
    const buffer = getBuffer(1025);
    expect(buffer.byteLength).toBe(2048);
    releaseBuffers([buffer]);
    // 2048 バケットに収まる別の要求でも同じ実体が返る
    expect(getBuffer(1500)).toBe(buffer);
  });

  it("バケットが違えば使い回さないこと", () => {
    const small = getBuffer(100);
    releaseBuffers([small]);
    expect(getBuffer(100000)).not.toBe(small);
  });

  it("プールが空なら新しく確保すること", () => {
    const first = getBuffer(500);
    const second = getBuffer(500);
    expect(second).not.toBe(first);
  });

  it("確保すると保持バイト数が減り、返すと増えること", () => {
    const buffer = getBuffer(4096);
    expect(pooledByteLength()).toBe(0);
    releaseBuffers([buffer]);
    expect(pooledByteLength()).toBe(4096);
    getBuffer(4096);
    expect(pooledByteLength()).toBe(0);
  });

  it("上限を超える分はプールせず捨てること", () => {
    const huge = new ArrayBuffer(60 * 1024 * 1024);
    releaseBuffers([huge]);
    expect(pooledByteLength()).toBe(0);
  });

  it("clearBufferPool で空になること", () => {
    const buffer = getBuffer(2048);
    releaseBuffers([buffer]);
    expect(pooledByteLength()).toBeGreaterThan(0);
    clearBufferPool();
    expect(pooledByteLength()).toBe(0);
    expect(getBuffer(2048)).not.toBe(buffer);
  });
});
