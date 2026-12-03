import type { TimeSig } from './types';

export const TIME_SIGS: readonly TimeSig[] = ['4/4', '3/4', '6/8'];

const DIVISIONS: Record<TimeSig, readonly number[]> = {
  // 1小節 / 2分 / 4分 / 8分 / 16分
  '4/4': [1, 2, 4, 8, 16],
  // 1小節 / 4分 / 8分 / 16分
  '3/4': [1, 3, 6, 12],
  // 1小節 / 付点4分 / 8分 / 16分
  '6/8': [1, 2, 6, 12],
};

/** 1小節の tick 数（1 tick = 16分音符） */
export function ticksPerBar(ts: TimeSig): number {
  return ts === '4/4' ? 16 : 12;
}

/** BPM の拍が1小節にいくつあるか（6/8 は付点4分 × 2） */
export function beatsPerBar(ts: TimeSig): number {
  return ts === '4/4' ? 4 : ts === '3/4' ? 3 : 2;
}

/** 1拍の tick 数 */
export function ticksPerBeat(ts: TimeSig): number {
  return ts === '6/8' ? 6 : 4;
}

/** 1小節の秒数 */
export function barSeconds(ts: TimeSig, bpm: number): number {
  return (beatsPerBar(ts) * 60) / bpm;
}

export function divisionOptions(ts: TimeSig): readonly number[] {
  return DIVISIONS[ts];
}

export function defaultDivision(ts: TimeSig): number {
  return ts === '4/4' ? 4 : ts === '3/4' ? 3 : 2;
}

export function isValidDivision(ts: TimeSig, division: number): boolean {
  return DIVISIONS[ts].includes(division);
}

/** 1マスの tick 数 */
export function stepTicks(ts: TimeSig, division: number): number {
  return ticksPerBar(ts) / division;
}

export function isOnGrid(ts: TimeSig, division: number, tick: number): boolean {
  return tick % stepTicks(ts, division) === 0;
}

/** 分割数のボタン表示名（1マスの音価） */
export function divisionLabel(ts: TimeSig, division: number): string {
  if (division === 1) return '1小節';
  switch (stepTicks(ts, division)) {
    case 8:
      return '2分';
    case 6:
      return '付点4分';
    case 4:
      return '4分';
    case 2:
      return '8分';
    case 1:
      return '16分';
    default:
      return `${division}分割`;
  }
}

/**
 * 拍子を変えたときの分割数の移し替え。
 * 元の1マスの長さを割り切れる、できるだけ粗いグリッドを選ぶ。
 */
export function mapDivision(from: TimeSig, to: TimeSig, division: number): number {
  if (division === 1) return 1;
  const step = stepTicks(from, division);
  const opts = DIVISIONS[to];
  for (const o of opts) {
    if (o === 1) continue;
    if (step % stepTicks(to, o) === 0) return o;
  }
  return opts[opts.length - 1];
}

// ---------- 小節ごとの長さ（弱起・短い小節） ----------

/** 小節の長さ（tick）。lengthTicks が無い・不正なら通常の1小節 */
export function measureTicks(ts: TimeSig, m: { lengthTicks?: number }): number {
  const full = ticksPerBar(ts);
  const l = m.lengthTicks;
  return l !== undefined && Number.isInteger(l) && l > 0 && l < full ? l : full;
}

/** その小節の1マスの tick 数（短い小節では小節の長さを超えない） */
export function measureStepTicks(ts: TimeSig, m: { division: number; lengthTicks?: number }): number {
  return Math.min(stepTicks(ts, m.division), measureTicks(ts, m));
}

/** 小節の中の最後のマスの位置 */
export function lastStepTick(ts: TimeSig, m: { division: number; lengthTicks?: number }): number {
  const st = measureStepTicks(ts, m);
  return Math.floor((measureTicks(ts, m) - 1) / st) * st;
}

/** 選べる小節の長さ（最後が通常の1小節）。4/4・3/4 は拍（4分）単位、6/8 は8分単位 */
export function lengthOptions(ts: TimeSig): number[] {
  if (ts === '6/8') return [2, 4, 6, 8, 10, 12];
  const out: number[] = [];
  for (let t = 4; t <= ticksPerBar(ts); t += 4) out.push(t);
  return out;
}

export function lengthLabel(ts: TimeSig, ticks: number): string {
  if (ts === '6/8') return `8分×${ticks / 2}`;
  return `${ticks / 4}拍`;
}

/** コード名を置ける位置。fine = true なら8分単位（裏拍にも置ける） */
export function chordSlotTicks(ts: TimeSig, fine: boolean): number[] {
  const unit = fine ? 2 : ticksPerBeat(ts);
  const out: number[] = [];
  for (let t = 0; t < ticksPerBar(ts); t += unit) out.push(t);
  return out;
}

/** 「2拍目」「2拍目の裏」などの表示 */
export function tickLabel(ts: TimeSig, tick: number): string {
  const tpb = ticksPerBeat(ts);
  const beat = Math.floor(tick / tpb) + 1;
  const rem = tick % tpb;
  if (rem === 0) return `${beat}拍目`;
  if (ts === '6/8') {
    const eighth = Math.floor(rem / 2) + 1;
    return rem % 2 === 0 ? `${beat}拍目の${eighth}つ目の8分` : `${beat}拍目の${eighth}つ目の8分の裏`;
  }
  if (rem === 2) return `${beat}拍目の裏`;
  return `${beat}拍目の16分${rem === 1 ? '2' : '4'}つ目`;
}
