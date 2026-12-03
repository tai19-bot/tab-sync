/**
 * TAB を鳴らすための時間割り（純粋関数）。
 * 合成音の再生はテンポ（曲の最初の BPM ＋ 小節ごとのテンポ変更）で計算する
 * （YouTube 同期の同期ポイントは使わない）。
 */
import { barDurations, barStartTimes, barTickLengths } from '../model/tempo';
import { ticksPerBar, ticksPerBeat } from '../model/time';
import type { Song, Technique } from '../model/types';

/** 標準チューニングの開放弦の MIDI ノート番号 [1弦 E4 … 6弦 E2] */
export const OPEN_STRING_MIDI = [64, 59, 55, 50, 45, 40] as const;

export interface TimedNote {
  /** 0 = 1弦 … 5 = 6弦 */
  string: number;
  /** null = ミュート（×）。ハーモニクスは実際に鳴る高さ */
  midi: number | null;
  /** 奏法（無ければ普通にはじく） */
  tech?: Technique;
  /**
   * 鳴り始めの高さ（スライド・ハンマリング・プリング = 同じ弦で直前に鳴った音、ベンドを戻す = 上げた高さ）。
   * ここから midi へ音程を動かす。無ければ midi から鳴らす
   */
  fromMidi?: number;
}

/**
 * ハーモニクスで鳴る高さ。12・7・5 フレットなどは自然ハーモニクス（開放弦の倍音）、
 * それ以外は押さえた音の1オクターブ上（人工ハーモニクス）
 */
const NATURAL_HARMONIC: Record<number, number> = { 12: 12, 7: 19, 19: 19, 5: 24, 24: 24, 4: 28, 9: 28, 16: 28 };
export function harmonicMidi(openMidi: number, fret: number): number {
  return openMidi + (NATURAL_HARMONIC[fret] ?? fret + 12);
}

/** 直前の音から音程を動かす奏法の、鳴り始めの高さ */
function startMidi(tech: Technique, midi: number, prev: { midi: number; tech?: Technique } | undefined): number | undefined {
  switch (tech) {
    case 'slideUp':
      return prev && prev.midi !== midi ? prev.midi : midi - 2; // 前の音が無ければ下から滑り込む
    case 'slideDown':
      return prev && prev.midi !== midi ? prev.midi : midi + 2;
    case 'hammer':
    case 'pull':
      return undefined; // 弾き直さないだけ（音程はすぐ変わる）
    case 'release':
      return midi + (prev?.tech === 'bendHalf' ? 1 : 2);
    default:
      return undefined;
  }
}

export interface TimedEvent {
  mi: number;
  tick: number;
  /** 曲頭からの秒 */
  time: number;
  /** 次のイベント（音・休符）まで、無ければ小節の終わりまで */
  duration: number;
  notes: TimedNote[];
}

export interface TimedBeat {
  time: number;
  /** 小節の頭 */
  accent: boolean;
}

export interface Timeline {
  ticksPerBar: number;
  ticksPerBeat: number;
  /** 各小節の頭の時刻（長さ = 小節数 + 1。最後は曲の終わり） */
  barStart: number[];
  /** 各小節の長さ（秒） */
  barDur: number[];
  /** 各小節の長さ（tick）。弱起など短い小節は ticksPerBar より小さい */
  barTicks: number[];
  totalSec: number;
  events: TimedEvent[];
  /** メトロノームの拍（時刻順） */
  beats: TimedBeat[];
}

/** tempoFactor: 1 = 曲のテンポどおり、0.5 = 半分の速さ */
export function buildTimeline(song: Song, tempoFactor = 1): Timeline {
  const tpb = ticksPerBar(song.timeSig);
  const tpBeat = ticksPerBeat(song.timeSig);
  const barDur = barDurations(song, tempoFactor);
  const barTicks = barTickLengths(song);
  const barStart = barStartTimes(barDur);
  const events: TimedEvent[] = [];
  const beats: TimedBeat[] = [];
  /** 弦ごとに、直前に鳴った音（スライドなどの元の高さ） */
  const lastOnString: ({ midi: number; tech?: Technique } | undefined)[] = [];
  song.measures.forEach((m, mi) => {
    const len = barTicks[mi];
    const tickSec = barDur[mi] / len;
    for (let t = 0; t < len; t += tpBeat) beats.push({ time: barStart[mi] + t * tickSec, accent: t === 0 });
    m.events.forEach((e, k) => {
      if (e.type !== 'notes' || e.tick >= len) return;
      const endTick = Math.min(m.events[k + 1]?.tick ?? len, len);
      const notes: TimedNote[] = [];
      e.strings.forEach((f, s) => {
        if (f === null) return;
        if (f === 'x') {
          notes.push({ string: s, midi: null });
          lastOnString[s] = undefined;
          return;
        }
        const tech = e.techs?.[s] ?? undefined;
        const midi = tech === 'harmonic' ? harmonicMidi(OPEN_STRING_MIDI[s], f) : OPEN_STRING_MIDI[s] + f;
        const note: TimedNote = { string: s, midi };
        if (tech) {
          note.tech = tech;
          const from = startMidi(tech, midi, lastOnString[s]);
          if (from !== undefined) note.fromMidi = from;
        }
        notes.push(note);
        lastOnString[s] = { midi, tech };
      });
      if (notes.length === 0) return;
      events.push({ mi, tick: e.tick, time: barStart[mi] + e.tick * tickSec, duration: (endTick - e.tick) * tickSec, notes });
    });
  });
  return {
    ticksPerBar: tpb,
    ticksPerBeat: tpBeat,
    barStart,
    barDur,
    barTicks,
    totalSec: barStart[barStart.length - 1],
    events,
    beats,
  };
}

export interface Position {
  mi: number;
  /** 小節内の tick（小数あり） */
  tick: number;
  /** 小節内の拍（0始まり） */
  beat: number;
}

/** 誤差（111.99999…）で前の小節・拍に落ちないよう丸める */
function snap(x: number): number {
  const r = Math.round(x);
  return Math.abs(x - r) < 1e-6 ? r : x;
}

export function positionAt(tl: Timeline, sec: number): Position {
  const n = tl.barDur.length;
  if (n === 0) return { mi: 0, tick: 0, beat: 0 };
  const t = Math.max(0, sec);
  // t 以下で最後の小節の頭（二分探索）
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tl.barStart[mid] <= t + 1e-9) lo = mid;
    else hi = mid - 1;
  }
  const mi = lo;
  const len = tl.barTicks[mi];
  const tick = Math.min(len - 1e-9, Math.max(0, snap(((t - tl.barStart[mi]) / tl.barDur[mi]) * len)));
  // 小節の最後の一瞬でも、拍が小節の外（4拍子の「5拍目」など）にならないようにする
  const lastBeat = Math.ceil(len / tl.ticksPerBeat) - 1;
  return { mi, tick, beat: Math.min(lastBeat, Math.floor(snap(tick / tl.ticksPerBeat))) };
}

export function timeOfMeasure(tl: Timeline, mi: number): number {
  return tl.barStart[Math.max(0, Math.min(mi, tl.barStart.length - 1))];
}

function lowerBound(times: number[], sec: number): number {
  const eps = 1e-6;
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < sec - eps) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** sec 以降で最初に鳴らすイベントの番号 */
export function firstEventAtOrAfter(tl: Timeline, sec: number): number {
  return lowerBound(
    tl.events.map((e) => e.time),
    sec,
  );
}

/** sec 以降で最初の拍の番号 */
export function firstBeatAtOrAfter(tl: Timeline, sec: number): number {
  return lowerBound(
    tl.beats.map((b) => b.time),
    sec,
  );
}
