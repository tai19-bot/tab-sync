import { lastStepTick, measureStepTicks, measureTicks } from './time';
import type { AdvanceMode, Song, StringOrder } from './types';

/** 入力カーソル。string: 0 = 1弦 … 5 = 6弦 */
export interface Cursor {
  mi: number;
  tick: number;
  string: number;
}

export interface CursorMove {
  cursor: Cursor;
  /** 最後の小節の先に進んだため、小節を1つ追加する必要がある */
  needsAppend: boolean;
}

export function stringSequence(order: StringOrder): number[] {
  return order === '6to1' ? [5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5];
}

/** カーソルを曲の範囲内・その小節のマス目の上に収める（短い小節にも対応） */
export function clampCursor(song: Song, c: Cursor): Cursor {
  const mi = Math.max(0, Math.min(c.mi, song.measures.length - 1));
  const m = song.measures[mi];
  const st = measureStepTicks(song.timeSig, m);
  const tick = Math.max(0, Math.min(Math.floor(c.tick / st) * st, lastStepTick(song.timeSig, m)));
  const string = Math.max(0, Math.min(c.string, 5));
  return { mi, tick, string };
}

export function nextStep(song: Song, c: Cursor): CursorMove {
  const m = song.measures[c.mi];
  const st = measureStepTicks(song.timeSig, m);
  const t = Math.floor(c.tick / st) * st + st;
  if (t < measureTicks(song.timeSig, m)) return { cursor: { ...c, tick: t }, needsAppend: false };
  if (c.mi + 1 < song.measures.length) return { cursor: { ...c, mi: c.mi + 1, tick: 0 }, needsAppend: false };
  return { cursor: { ...c, mi: c.mi + 1, tick: 0 }, needsAppend: true };
}

export function prevStep(song: Song, c: Cursor): Cursor {
  const m = song.measures[c.mi];
  const st = measureStepTicks(song.timeSig, m);
  const t = Math.ceil(c.tick / st) * st - st;
  if (t >= 0) return { ...c, tick: t };
  if (c.mi === 0) return { ...c, tick: 0 };
  return { ...c, mi: c.mi - 1, tick: lastStepTick(song.timeSig, song.measures[c.mi - 1]) };
}

/** フレットを1つ入れた後のカーソル移動 */
export function afterInput(song: Song, c: Cursor, mode: AdvanceMode, order: StringOrder): CursorMove {
  if (mode === 'step') return nextStep(song, c);
  const seq = stringSequence(order);
  const idx = seq.indexOf(c.string);
  if (idx >= 0 && idx < seq.length - 1) return { cursor: { ...c, string: seq[idx + 1] }, needsAppend: false };
  const move = nextStep(song, c);
  return { ...move, cursor: { ...move.cursor, string: seq[0] } };
}
