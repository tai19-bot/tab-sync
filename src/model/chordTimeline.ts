/** 再生位置から「今のコード」「次のコード」を求める（純粋関数） */
import { measureTicks } from './time';
import type { Song } from './types';

/** (fromMi, fromTick) から (toMi, toTick) までの tick 数（短い小節の長さも考慮） */
export function ticksBetween(song: Song, fromMi: number, fromTick: number, toMi: number, toTick: number): number {
  let total = 0;
  for (let i = fromMi; i < toMi; i++) total += measureTicks(song.timeSig, song.measures[i]);
  return total + toTick - fromTick;
}

export interface ChordAt {
  name: string;
  mi: number;
  tick: number;
}

/** (mi, tick) の時点で鳴っているコード。前の小節までさかのぼる */
export function chordAt(song: Song, mi: number, tick: number): ChordAt | null {
  for (let i = Math.min(mi, song.measures.length - 1); i >= 0; i--) {
    const chords = song.measures[i].chords;
    for (let k = chords.length - 1; k >= 0; k--) {
      const c = chords[k];
      if (i < mi || c.tick <= tick) return { name: c.name, mi: i, tick: c.tick };
    }
  }
  return null;
}

/** (mi, tick) より後で、今のコードと名前が違う最初のコード */
export function nextChordChange(song: Song, mi: number, tick: number): ChordAt | null {
  const current = chordAt(song, mi, tick)?.name ?? null;
  for (let i = Math.max(0, mi); i < song.measures.length; i++) {
    for (const c of song.measures[i].chords) {
      if (i === mi && c.tick <= tick) continue;
      if (c.name !== current) return { name: c.name, mi: i, tick: c.tick };
    }
  }
  return null;
}
