/** A–B リピート（小節の範囲。合成音・YouTube 共通。0始まりの小節番号） */
import { create } from 'zustand';

interface LoopState {
  enabled: boolean;
  a: number;
  b: number;
}

export const useLoop = create<LoopState>(() => ({ enabled: false, a: 0, b: 3 }));

export function setLoopRange(a: number, b: number, enabled = true): void {
  useLoop.setState({ a: Math.max(0, Math.min(a, b)), b: Math.max(0, Math.max(a, b)), enabled });
}

export function setLoopEnabled(enabled: boolean): void {
  useLoop.setState({ enabled });
}

/** 曲の小節数が変わったときに範囲を収める */
export function clampLoop(measureCount: number): void {
  const { a, b } = useLoop.getState();
  const max = Math.max(0, measureCount - 1);
  if (a > max || b > max) useLoop.setState({ a: Math.min(a, max), b: Math.min(b, max) });
}
