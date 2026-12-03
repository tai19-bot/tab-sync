/**
 * テンポ（BPM）の変化（純粋関数）。
 * 曲の最初のテンポは Song.bpm、途中で変わるときは小節に bpm を付ける（その小節から、次の変更まで）。
 */
import { barSeconds, measureTicks, ticksPerBar } from './time';
import type { Song } from './types';

/** 各小節のテンポ（変更の印が無い小節は直前のテンポ） */
export function tempoList(song: Song): number[] {
  let cur = song.bpm;
  return song.measures.map((m) => (cur = m.bpm ?? cur));
}

/** 小節 mi のテンポ。mi < 0 なら曲の最初のテンポ */
export function tempoAt(song: Song, mi: number): number {
  for (let i = Math.min(mi, song.measures.length - 1); i >= 0; i--) {
    const b = song.measures[i].bpm;
    if (b !== undefined) return b;
  }
  return song.bpm;
}

/** 各小節の長さ（秒）。短い小節（弱起など）はその分だけ短い。tempoFactor = 再生の速さ（0.5 で半分の速さ） */
export function barDurations(song: Song, tempoFactor = 1): number[] {
  const full = ticksPerBar(song.timeSig);
  const tempos = tempoList(song);
  return song.measures.map(
    (m, i) => (barSeconds(song.timeSig, tempos[i]) * measureTicks(song.timeSig, m)) / full / tempoFactor,
  );
}

/** 各小節の長さ（tick） */
export function barTickLengths(song: Song): number[] {
  return song.measures.map((m) => measureTicks(song.timeSig, m));
}

/** 各小節の頭の時刻（曲頭 = 0）。長さは measures.length + 1（最後は曲の終わり） */
export function barStartTimes(durations: number[]): number[] {
  const out = [0];
  for (const d of durations) out.push(out[out.length - 1] + d);
  return out;
}

export interface TempoChange {
  mi: number;
  bpm: number;
}

/** テンポ変更の一覧（実際に値が変わるものだけ） */
export function tempoChanges(song: Song): TempoChange[] {
  const out: TempoChange[] = [];
  let cur = song.bpm;
  song.measures.forEach((m, mi) => {
    if (m.bpm !== undefined && m.bpm !== cur) out.push({ mi, bpm: m.bpm });
    if (m.bpm !== undefined) cur = m.bpm;
  });
  return out;
}

export function hasTempoChanges(song: Song): boolean {
  return tempoChanges(song).length > 0;
}

export function roundBpm(bpm: number): number {
  return Math.round(bpm * 100) / 100;
}

/** 入力できる BPM の範囲（曲の最初の BPM・小節ごとのテンポ変更で共通） */
export const BPM_MIN = 20;
export const BPM_MAX = 400;

/**
 * BPM 入力欄の文字列を BPM にする（roundBpm で小数2桁に丸める）。
 * 空・数値でない・丸めた値が BPM_MIN〜BPM_MAX の外なら null。
 */
export function parseBpm(text: string): number | null {
  if (text.trim() === '') return null;
  const v = Number(text);
  if (!Number.isFinite(v)) return null;
  const bpm = roundBpm(v);
  return bpm >= BPM_MIN && bpm <= BPM_MAX ? bpm : null;
}

/**
 * ±ボタン: 今の入力（不正なら fallback）に delta を足し、BPM_MIN〜BPM_MAX に収めて roundBpm で丸める。
 * 小数は保つ（97.3 → 98.3）。
 */
export function stepBpm(text: string, fallback: number, delta: number): number {
  const base = parseBpm(text) ?? fallback;
  return roundBpm(Math.min(BPM_MAX, Math.max(BPM_MIN, base + delta)));
}

/**
 * テンポの印を整理する（意味は変えない）:
 * - 1小節目の印は「曲の最初の BPM」に移す（曲の情報の BPM で編集できるように）
 * - 直前と同じテンポの印は消す（コピーなどで増えた不要な ♩ 表示を出さない）
 * 変更が無ければ同じオブジェクトを返す。
 */
export function cleanTempoMarks(song: Song): Song {
  let bpm = song.bpm;
  let changed = false;
  let measures = song.measures;
  const first = measures[0];
  if (first?.bpm !== undefined) {
    bpm = first.bpm;
    const { bpm: _moved, ...rest } = first;
    measures = [rest, ...measures.slice(1)];
    changed = true;
  }
  let cur = bpm;
  measures = measures.map((m) => {
    if (m.bpm === undefined) return m;
    if (m.bpm === cur) {
      changed = true;
      const { bpm: _same, ...rest } = m;
      return rest;
    }
    cur = m.bpm;
    return m;
  });
  return changed ? { ...song, bpm, measures } : song;
}

/** mi 小節目のテンポが tempo になるよう、必要なら印を付ける（小節の挿入・貼り付けの後で、後ろの小節のテンポを保つため） */
export function keepTempoAt(song: Song, mi: number, tempo: number): Song {
  const m = song.measures[mi];
  if (!m || m.bpm !== undefined || tempoAt(song, mi) === tempo) return song;
  const measures = song.measures.slice();
  measures[mi] = { ...m, bpm: tempo };
  return { ...song, measures };
}
