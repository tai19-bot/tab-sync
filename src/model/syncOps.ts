/** 同期ポイントの変更（純粋関数。変更が無ければ同じオブジェクトを返す） */
import { beatsPerBar } from './time';
import type { Song, SyncPoint } from './types';

function roundMs(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function sortPoints(song: Song, points: SyncPoint[]): SyncPoint[] {
  const order = new Map(song.measures.map((m, i) => [m.id, i]));
  return points.slice().sort((a, b) => (order.get(a.measureId) ?? 0) - (order.get(b.measureId) ?? 0));
}

/** 「mi 小節目の頭 = 動画の timeSec 秒」を登録（同じ小節があれば置き換え） */
export function setSyncPoint(song: Song, mi: number, timeSec: number): Song {
  const m = song.measures[mi];
  if (!m || !Number.isFinite(timeSec)) return song;
  const t = roundMs(Math.max(0, timeSec));
  const existing = song.syncPoints.find((p) => p.measureId === m.id);
  if (existing && existing.timeSec === t) return song;
  const others = song.syncPoints.filter((p) => p.measureId !== m.id);
  const point: SyncPoint = { ...existing, measureId: m.id, timeSec: t };
  return { ...song, syncPoints: sortPoints(song, [...others, point]) };
}

/** 同期ポイントを削除（最後の1つは消さない） */
export function removeSyncPoint(song: Song, mi: number): Song {
  const m = song.measures[mi];
  if (!m || song.syncPoints.length <= 1) return song;
  const next = song.syncPoints.filter((p) => p.measureId !== m.id);
  return next.length === song.syncPoints.length ? song : { ...song, syncPoints: next };
}

/** 同期ポイントを deltaSec だけずらす（ミリ秒単位の微調整） */
export function nudgeSyncPoint(song: Song, mi: number, deltaSec: number): Song {
  const m = song.measures[mi];
  const p = m && song.syncPoints.find((q) => q.measureId === m.id);
  if (!p) return song;
  return setSyncPoint(song, mi, p.timeSec + deltaSec);
}

/** 小節番号（0始まり）つきの同期ポイント一覧（小節番号順） */
export function syncPointsWithIndex(song: Song): { mi: number; point: SyncPoint }[] {
  const order = new Map(song.measures.map((m, i) => [m.id, i]));
  return song.syncPoints
    .map((point) => ({ mi: order.get(point.measureId) ?? -1, point }))
    .filter((x) => x.mi >= 0)
    .sort((a, b) => a.mi - b.mi);
}

/**
 * 最初と最後の同期ポイントの間隔から BPM を逆算する（テンポが一定の曲向け）。
 * 例: 1小節目 = 10.0秒、33小節目 = 74.0秒、4/4 → 32小節 × 4拍 ÷ 64秒 × 60 = 120
 */
export function bpmFromSyncPoints(song: Song): number | null {
  const list = syncPointsWithIndex(song);
  if (list.length < 2) return null;
  const first = list[0];
  const last = list[list.length - 1];
  const bars = last.mi - first.mi;
  const dt = last.point.timeSec - first.point.timeSec;
  if (bars <= 0 || dt <= 0) return null;
  return Math.round(((bars * beatsPerBar(song.timeSig) * 60) / dt) * 100) / 100;
}
