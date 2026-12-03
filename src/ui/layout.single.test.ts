import { describe, expect, it } from 'vitest';
import type { Measure } from '../model/types';
import {
  CELL_MIN,
  computeRows,
  computeSingleRow,
  MEASURE_MIN,
  maxBarsPerRowDense,
  measureMinWidth,
  SINGLE_ROW_MIN,
} from './layout';

function m(division: number, extra: Partial<Measure> = {}): Measure {
  return { id: `m${Math.random()}`, division, chords: [], events: [], ...extra };
}

describe('measureMinWidth', () => {
  it('マス数 × CELL_MIN（短すぎる小節は MEASURE_MIN）', () => {
    expect(measureMinWidth(m(4), '4/4')).toBe(4 * CELL_MIN);
    expect(measureMinWidth(m(16), '4/4')).toBe(16 * CELL_MIN);
    expect(measureMinWidth(m(1), '4/4')).toBe(MEASURE_MIN);
    expect(measureMinWidth(m(12), '3/4')).toBe(12 * CELL_MIN);
  });

  it('短い小節はその長さ分のマスだけ', () => {
    // 4/4 の 1拍（4 tick）を 16分割のグリッドで → 4マス
    expect(measureMinWidth(m(16, { lengthTicks: 4 }), '4/4')).toBe(4 * CELL_MIN);
    // 1拍の弱起を 4分割（1マス = 4 tick）で → 1マス → MEASURE_MIN
    expect(measureMinWidth(m(4, { lengthTicks: 4 }), '4/4')).toBe(MEASURE_MIN);
  });
});

describe('computeSingleRow（横に流す表示）', () => {
  it('全小節を1行に、分割せずに並べる', () => {
    const ms = [m(4), m(16), m(8), m(1)];
    const row = computeSingleRow(ms, '4/4');
    expect(row.segments.map((s) => s.mi)).toEqual([0, 1, 2, 3]);
    for (const s of row.segments) {
      expect(s.fromTick).toBe(0);
      expect(s.toTick).toBe(16);
      expect(s.first).toBe(true);
      expect(s.last).toBe(true);
    }
  });

  it('幅は最小幅 × scale（ただし SINGLE_ROW_MIN 以上）', () => {
    const row = computeSingleRow([m(4), m(16), m(1)], '4/4', 1.15);
    expect(row.segments[0].width).toBeCloseTo(4 * CELL_MIN * 1.15, 9);
    expect(row.segments[1].width).toBeCloseTo(16 * CELL_MIN * 1.15, 9);
    expect(row.segments[2].width).toBe(SINGLE_ROW_MIN);
  });

  it('弱起の小節は toTick がその長さ、幅は小節番号とメニューが入る最小幅以上', () => {
    const row = computeSingleRow([m(4, { lengthTicks: 4 }), m(4)], '4/4');
    expect(row.segments[0].toTick).toBe(4);
    expect(row.segments[0].width).toBeGreaterThanOrEqual(SINGLE_ROW_MIN);
    expect(row.segments[1].toTick).toBe(16);
  });

  it('6/8・3/4 でも小節の長さどおり', () => {
    expect(computeSingleRow([m(6), m(2, { lengthTicks: 2 })], '6/8').segments.map((s) => s.toTick)).toEqual([12, 2]);
    expect(computeSingleRow([m(3)], '3/4').segments[0].toTick).toBe(12);
  });

  it('小節が無ければ空の行', () => {
    expect(computeSingleRow([], '4/4').segments).toEqual([]);
  });
});

describe('詰めた表示（再生を見る用）', () => {
  const dense = { cellMin: 28, measureMin: 64, maxBars: maxBarsPerRowDense };

  it('iPhone 縦（幅 357）で 4分割の小節が 1行 3小節になる（通常は 2小節）', () => {
    const ms = Array.from({ length: 9 }, () => m(4));
    expect(computeRows(ms, '4/4', 357).map((r) => r.segments.length)).toEqual([2, 2, 2, 2, 1]);
    expect(computeRows(ms, '4/4', 357, dense).map((r) => r.segments.length)).toEqual([3, 3, 3]);
  });

  it('行の幅は画面幅いっぱい（比例配分）', () => {
    const rows = computeRows(Array.from({ length: 6 }, () => m(4)), '4/4', 357, dense);
    for (const r of rows) expect(r.segments.reduce((a, s) => a + s.width, 0)).toBeCloseTo(357, 6);
  });

  it('1行の上限は画面幅で 3 / 6 / 8', () => {
    expect(maxBarsPerRowDense(357)).toBe(3);
    expect(maxBarsPerRowDense(700)).toBe(6);
    expect(maxBarsPerRowDense(1000)).toBe(8);
  });

  it('横に流す表示でも、詰めた寸法と最小幅（通常の 28/40）を使う', () => {
    const row = computeSingleRow([m(4), m(1)], '4/4', 1, dense);
    expect(row.segments[0].width).toBe(4 * 28);
    expect(row.segments[1].width).toBeCloseTo((SINGLE_ROW_MIN * 28) / CELL_MIN, 9);
  });
});
