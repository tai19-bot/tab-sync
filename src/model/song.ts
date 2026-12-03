import { newId } from './ids';
import { CURRENT_SCHEMA } from './migrate';
import { defaultDivision, isValidDivision } from './time';
import type { Measure, Song, StringCell, TimeSig, YouTubeRef } from './types';

export const SCHEMA_VERSION = CURRENT_SCHEMA;
export const DEFAULT_BPM = 120;
export const INITIAL_MEASURES = 8;

export function emptyStrings(): StringCell[] {
  return [null, null, null, null, null, null];
}

export function createMeasure(division: number): Measure {
  return { id: newId(), division, chords: [], events: [] };
}

export interface SongInit {
  title?: string;
  artist?: string;
  bpm?: number;
  timeSig?: TimeSig;
  defaultDivision?: number;
  youtube?: YouTubeRef | null;
}

export function createSong(init: SongInit = {}, measureCount = INITIAL_MEASURES): Song {
  const timeSig = init.timeSig ?? '4/4';
  const division =
    init.defaultDivision !== undefined && isValidDivision(timeSig, init.defaultDivision)
      ? init.defaultDivision
      : defaultDivision(timeSig);
  const measures = Array.from({ length: Math.max(1, measureCount) }, () => createMeasure(division));
  const now = Date.now();
  return {
    id: newId(),
    schemaVersion: SCHEMA_VERSION,
    title: init.title ?? '',
    artist: init.artist ?? '',
    timeSig,
    bpm: init.bpm ?? DEFAULT_BPM,
    defaultDivision: division,
    youtube: init.youtube ?? null,
    syncPoints: [{ measureId: measures[0].id, timeSec: 0 }],
    measures,
    createdAt: now,
    updatedAt: now,
  };
}

/** 新しいIDを振った小節のコピー */
export function cloneMeasure(m: Measure): Measure {
  return { ...structuredClone(m), id: newId() };
}

export function duplicateSong(song: Song): Song {
  const idMap = new Map<string, string>();
  const measures = song.measures.map((m) => {
    const c = cloneMeasure(m);
    idMap.set(m.id, c.id);
    return c;
  });
  const now = Date.now();
  return {
    ...structuredClone(song),
    id: newId(),
    title: `${songDisplayTitle(song)} のコピー`,
    measures,
    syncPoints: song.syncPoints.map((p) => ({ ...p, measureId: idMap.get(p.measureId) ?? measures[0].id })),
    createdAt: now,
    updatedAt: now,
  };
}

export function songDisplayTitle(song: Pick<Song, 'title'>): string {
  return song.title.trim() || '無題の曲';
}
