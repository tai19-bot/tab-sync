/**
 * TAB 譜の折り返しレイアウト計算（純粋関数）。
 *
 * - 小節の最小幅 = マス数 × CELL_MIN。画面幅に収まるだけ1行に並べ、余りは比例配分で広げる。
 * - 1行の小節数は画面幅に応じて上限を決める（iPhone 縦 = 2, iPad 縦 = 4, それ以上 = 6）。
 * - 1小節が画面幅に収まらない（iPhone 縦で16分割など）ときは、拍の区切りで複数行に分ける。
 * - 弱起など短い小節は、その長さ分のマスだけ（幅も短い）。
 */
import { measureStepTicks, measureTicks, ticksPerBeat } from '../model/time';
import type { Measure, TimeSig } from '../model/types';
import { NORMAL_METRICS } from './metrics';

/** 通常（入力用）の寸法。値は metrics.ts で決める */
export const CELL_MIN = NORMAL_METRICS.cellMin;
export const MEASURE_MIN = NORMAL_METRICS.measureMin;
export const LABEL_W = 18;
/** 横に流す表示での小節の最小幅 */
export const SINGLE_ROW_MIN = 124;

export interface Segment {
  mi: number;
  fromTick: number;
  toTick: number;
  /** px */
  width: number;
  /** その小節の最初の断片か（小節番号・セクション名を出す） */
  first: boolean;
  /** その小節の最後の断片か（右の縦線を出す） */
  last: boolean;
}

export interface Row {
  segments: Segment[];
}

export function maxBarsPerRow(avail: number): number {
  if (avail < 520) return 2;
  if (avail < 860) return 4;
  return 6;
}

/** 寸法の指定（省略時は入力用の通常サイズ） */
export interface LayoutOptions {
  /** 1マスの最小幅 */
  cellMin?: number;
  /** 小節の最小幅 */
  measureMin?: number;
  /** 1行に並べる小節数の上限（画面幅から） */
  maxBars?: (avail: number) => number;
}

/** 詰めた表示（再生を見る用）では、1行に並べる小節を増やす */
export function maxBarsPerRowDense(avail: number): number {
  if (avail < 520) return 3;
  if (avail < 860) return 6;
  return 8;
}

/** 小節の最小幅（マス数 × cellMin。短すぎる小節は measureMin） */
export function measureMinWidth(m: Measure, ts: TimeSig, cellMin = CELL_MIN, measureMin = MEASURE_MIN): number {
  const cells = Math.ceil(measureTicks(ts, m) / measureStepTicks(ts, m));
  return Math.max(cells * cellMin, measureMin);
}

/**
 * 「横に流す」表示: 全小節を1行に並べる（横にスクロール）。
 * 小節は分割せず、最小幅に scale を掛けた幅にする（1マスが少し広い方が押しやすい）。
 */
export function computeSingleRow(measures: Measure[], ts: TimeSig, scale = 1.15, opts: LayoutOptions = {}): Row {
  const cellMin = opts.cellMin ?? CELL_MIN;
  const measureMin = opts.measureMin ?? MEASURE_MIN;
  // 詰めた表示では最小幅も同じ割合で小さくする
  const rowMin = (SINGLE_ROW_MIN * cellMin) / CELL_MIN;
  return {
    segments: measures.map((m, mi) => ({
      mi,
      fromTick: 0,
      toTick: measureTicks(ts, m),
      // 小節番号・メニューが入る幅は確保する（弱起など1マスの小節が狭くなりすぎないように）
      width: Math.max(measureMinWidth(m, ts, cellMin, measureMin) * scale, rowMin),
      first: true,
      last: true,
    })),
  };
}

export function computeRows(measures: Measure[], ts: TimeSig, avail: number, opts: LayoutOptions = {}): Row[] {
  const tpBeat = ticksPerBeat(ts);
  const cellMin = opts.cellMin ?? CELL_MIN;
  const measureMin = opts.measureMin ?? MEASURE_MIN;
  const maxBars = (opts.maxBars ?? maxBarsPerRow)(avail);
  const rows: Row[] = [];
  let pending: { mi: number; min: number; len: number }[] = [];
  let lastFullScale: number | null = null;

  /**
   * partial = 曲の終わり・分割小節の手前で途中までしか埋まらない行。
   * その行だけ極端に横に伸びないよう、直前の通常行の倍率を上限にする。
   */
  const flush = (partial = false) => {
    if (pending.length === 0) return;
    const total = pending.reduce((a, p) => a + p.min, 0);
    let scale = avail / total;
    if (partial && lastFullScale !== null) scale = Math.min(scale, lastFullScale);
    else if (!partial) lastFullScale = scale;
    rows.push({
      segments: pending.map((p) => ({
        mi: p.mi,
        fromTick: 0,
        toTick: p.len,
        width: p.min * scale,
        first: true,
        last: true,
      })),
    });
    pending = [];
  };

  measures.forEach((m, mi) => {
    const len = measureTicks(ts, m);
    const st = measureStepTicks(ts, m);
    const cells = Math.ceil(len / st);
    const min = Math.max(cells * cellMin, measureMin);
    if (min <= avail) {
      const used = pending.reduce((a, p) => a + p.min, 0);
      if (pending.length >= maxBars || used + min > avail) flush();
      pending.push({ mi, min, len });
      return;
    }
    // 1小節が入りきらない → 拍の区切りで分割し、その小節だけで行を使う
    flush(true);
    const stepsPerBeat = tpBeat / st;
    if (!Number.isInteger(stepsPerBeat) || stepsPerBeat < 1) {
      // 極端に狭い画面でのみ到達。分割せず画面幅いっぱいに置く
      rows.push({ segments: [{ mi, fromTick: 0, toTick: len, width: avail, first: true, last: true }] });
      return;
    }
    const beats = Math.ceil(len / tpBeat);
    const beatWidth = stepsPerBeat * cellMin;
    const beatsPerRow = Math.max(1, Math.floor(avail / beatWidth));
    const cellW = avail / (beatsPerRow * stepsPerBeat);
    for (let b = 0; b < beats; b += beatsPerRow) {
      const nb = Math.min(beatsPerRow, beats - b);
      const fromTick = b * tpBeat;
      const toTick = Math.min(len, (b + nb) * tpBeat);
      rows.push({
        segments: [
          {
            mi,
            fromTick,
            toTick,
            width: Math.ceil((toTick - fromTick) / st) * cellW,
            first: b === 0,
            last: b + nb >= beats,
          },
        ],
      });
    }
  });
  flush(true);
  return rows;
}
