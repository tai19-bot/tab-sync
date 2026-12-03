/**
 * 動画の時刻 ⇔ 小節の位置の変換（純粋関数）。
 *
 * 同期ポイント「◯小節目の頭 = 動画の◯秒」を小節番号順に並べ、
 * 各ポイントから次のポイントまでは、各小節のテンポ（曲の最初の BPM ＋ 途中のテンポ変更）で小節の頭を計算する。
 * 次のポイントの時刻が来る前に小節を使い切ったら、その間は「待機中」（MV のセリフ・間奏）。
 */
import { barDurations, barTickLengths } from '../model/tempo';
import { ticksPerBar, ticksPerBeat } from '../model/time';
import type { Song } from '../model/types';

export interface SyncAnchor {
  mi: number;
  timeSec: number;
}

export interface SyncMap {
  /** 小節番号順・重複なし。1つ以上 */
  anchors: SyncAnchor[];
  /** 各小節の頭の動画時刻 */
  barStart: number[];
  /** 各小節の長さ（秒） */
  barDur: number[];
  /** 各小節の長さ（tick）。弱起など短い小節は ticksPerBar より小さい */
  barTicks: number[];
  ticksPerBar: number;
  ticksPerBeat: number;
  measureCount: number;
}

export function buildSyncMap(song: Song): SyncMap {
  const index = new Map(song.measures.map((m, i) => [m.id, i]));
  const byMi = new Map<number, SyncAnchor>();
  for (const p of song.syncPoints) {
    const mi = index.get(p.measureId);
    if (mi === undefined || !Number.isFinite(p.timeSec)) continue;
    byMi.set(mi, { mi, timeSec: p.timeSec });
  }
  let anchors = [...byMi.values()].sort((a, b) => a.mi - b.mi);
  if (anchors.length === 0) anchors = [{ mi: 0, timeSec: 0 }];

  const n = song.measures.length;
  const barDur = barDurations(song);
  const barStart: number[] = new Array(n);
  // 最初の同期ポイントより前は、その小節からさかのぼる
  const first = anchors[0];
  if (first.mi < n) {
    barStart[first.mi] = first.timeSec;
    for (let mi = first.mi - 1; mi >= 0; mi--) barStart[mi] = barStart[mi + 1] - barDur[mi];
  }
  // 各同期ポイントから次のポイントの手前までは、小節の長さを足していく
  anchors.forEach((anc, k) => {
    const limit = Math.min(n, anchors[k + 1]?.mi ?? n);
    if (anc.mi >= n) return;
    barStart[anc.mi] = anc.timeSec;
    for (let mi = anc.mi + 1; mi < limit; mi++) barStart[mi] = barStart[mi - 1] + barDur[mi - 1];
  });
  return {
    anchors,
    barStart,
    barDur,
    barTicks: barTickLengths(song),
    ticksPerBar: ticksPerBar(song.timeSig),
    ticksPerBeat: ticksPerBeat(song.timeSig),
    measureCount: n,
  };
}

export type SyncPosition =
  /** 1小節目より前 */
  | { kind: 'before'; secToNext: number }
  | { kind: 'bar'; mi: number; tick: number; beat: number }
  /** 同期ポイントの間で小節を使い切った（セリフ・間奏など）。次の小節まで待機中 */
  | { kind: 'gap'; nextMi: number; secToNext: number }
  /** 最後の小節より後 */
  | { kind: 'after' };

const EPS = 1e-6;

function snap(x: number): number {
  const r = Math.round(x);
  return Math.abs(x - r) < EPS ? r : x;
}

function barPos(map: SyncMap, mi: number, t: number): SyncPosition {
  const len = map.barTicks[mi];
  const raw = snap(((t - map.barStart[mi]) / map.barDur[mi]) * len);
  const tick = Math.min(len - 1e-9, Math.max(0, raw));
  const lastBeat = Math.ceil(len / map.ticksPerBeat) - 1;
  return { kind: 'bar', mi, tick, beat: Math.min(lastBeat, Math.floor(snap(tick / map.ticksPerBeat))) };
}

/** [from, to) の小節のうち、頭が t 以前の最後の小節（無ければ from - 1） */
function lastBarStartingBy(map: SyncMap, from: number, to: number, t: number): number {
  let lo = from - 1;
  let hi = to - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (map.barStart[mid] <= t + EPS) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 動画の時刻 t（秒）が曲のどこか */
export function positionAt(map: SyncMap, t: number): SyncPosition {
  const n = map.measureCount;
  if (n === 0) return { kind: 'after' };
  const { anchors } = map;

  // 時刻が t 以前の同期ポイントのうち、最後のもの
  let a = -1;
  for (let k = anchors.length - 1; k >= 0; k--) {
    if (anchors[k].timeSec <= t + EPS) {
      a = k;
      break;
    }
  }

  if (a < 0) {
    // 最初の同期ポイントより前
    const first = anchors[0];
    const mi = lastBarStartingBy(map, 0, Math.min(first.mi, n), t);
    if (mi < 0) return { kind: 'before', secToNext: map.barStart[0] - t };
    return barPos(map, mi, t);
  }

  const anc = anchors[a];
  if (anc.mi >= n) return { kind: 'after' };
  const next = anchors[a + 1];
  const limit = Math.min(n, next ? next.mi : n);
  const mi = lastBarStartingBy(map, anc.mi, limit, t);
  const end = map.barStart[mi] + map.barDur[mi];
  if (t >= end - EPS && mi === limit - 1) {
    return next ? { kind: 'gap', nextMi: next.mi, secToNext: next.timeSec - t } : { kind: 'after' };
  }
  return barPos(map, mi, t);
}

/** 小節 mi の tick の位置の動画時刻 */
export function timeOfPosition(map: SyncMap, mi: number, tick = 0): number {
  const i = Math.max(0, Math.min(mi, map.measureCount - 1));
  return map.barStart[i] + (tick / map.barTicks[i]) * map.barDur[i];
}

/** 小節 mi の終わり（次の小節の頭ではなく、その小節の長さで計算） */
export function endOfMeasure(map: SyncMap, mi: number): number {
  const i = Math.max(0, Math.min(mi, map.measureCount - 1));
  return map.barStart[i] + map.barDur[i];
}

/** 時刻の順番がおかしい同期ポイント（前のポイントより早い）の小節番号 */
export function syncWarnings(map: SyncMap): number[] {
  const out: number[] = [];
  for (let k = 1; k < map.anchors.length; k++) {
    if (map.anchors[k].timeSec <= map.anchors[k - 1].timeSec) out.push(map.anchors[k].mi);
  }
  return out;
}
