import { describe, expect, it } from 'vitest';
import { deepEqual, mergeSongs, sameSongContent } from './merge';
import {
  changeTimeSig,
  deleteMeasures,
  insertMeasures,
  removeVoicing,
  setChord,
  setDivision,
  setFret,
  setMeasureLength,
  setMeasureTempo,
  setSection,
  setVoicing,
  updateInfo,
} from './ops';
import { createSong } from './song';
import { removeSyncPoint, setSyncPoint } from './syncOps';
import { tempoList } from './tempo';
import type { Measure, Song, StringCell } from './types';
import { normalizeSong, songSchema } from './validate';

// ---------- fixtures ----------

/** Freeze recursively: any mutation of an input inside mergeSongs (strict-mode ESM) throws a TypeError. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const IDS = ['A', 'B', 'C', 'D', 'E', 'F'];

/** A realistic song from createSong, with readable measure ids and fixed timestamps (4/4, 120 bpm, division 4). */
function baseSong(ids: string[] = IDS): Song {
  const s = createSong({ title: 'Song', artist: 'Band' }, ids.length);
  const measures = s.measures.map((m, i) => ({ ...m, id: ids[i] }));
  return deepFreeze({
    ...s,
    id: 'song-1',
    measures,
    syncPoints: [{ measureId: ids[0], timeSec: 0 }],
    createdAt: 1000,
    updatedAt: 1000,
  });
}

/** An edited copy, as the app saves it (updatedAt moves forward). */
function at(song: Song, updatedAt: number): Song {
  return deepFreeze({ ...song, updatedAt });
}

const ids = (s: Song) => s.measures.map((m) => m.id);
const mi = (s: Song, id: string) => s.measures.findIndex((m) => m.id === id);
const byId = (s: Song, id: string): Measure | undefined => s.measures.find((m) => m.id === id);
const fretAt = (s: Song, id: string, tick: number, str = 0) => {
  const ev = byId(s, id)?.events.find((e) => e.tick === tick);
  return ev?.type === 'notes' ? ev.strings[str] : undefined;
};

/** setFret by measure id instead of index. */
const fret = (s: Song, id: string, tick: number, f: number, str = 0) => setFret(s, mi(s, id), tick, str, f);

/** Insert empty measures with readable ids at index. */
function insertNamed(s: Song, index: number, ...names: string[]): Song {
  return insertMeasures(
    s,
    index,
    names.map((id) => ({ id, division: s.defaultDivision, chords: [], events: [] })),
  );
}

const deleteId = (s: Song, id: string) => deleteMeasures(s, mi(s, id), mi(s, id));

/** Reverse the key order of every object (what another device's JSON.parse may give). */
function reverseKeys<T>(v: T): T {
  if (Array.isArray(v)) return v.map(reverseKeys) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v)
        .reverse()
        .map(([k, x]) => [k, reverseKeys(x)]),
    ) as T;
  }
  return v;
}

const G: StringCell[] = [3, 0, 0, 0, 2, 3];
const G2: StringCell[] = [3, 3, 0, 0, 2, 3];
const C: StringCell[] = [0, 1, 0, 2, 3, null];

/** The merged song is valid and already normalized. */
function expectNormalized(song: Song) {
  expect(songSchema.safeParse(song).success).toBe(true);
  expect(normalizeSong(song)).toEqual(song);
}

// ---------- deepEqual ----------

describe('deepEqual', () => {
  it('ignores object key order', () => {
    expect(deepEqual({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }, { b: { c: [1, { e: 3, d: 2 }] }, a: 1 })).toBe(true);
  });

  it('treats an undefined property as missing, but null as a value', () => {
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(deepEqual({ a: 1, b: null }, { a: 1 })).toBe(false);
  });

  it('compares arrays in order and distinguishes types', () => {
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual([1], { 0: 1 })).toBe(false);
    expect(deepEqual('1', 1)).toBe(false);
    expect(deepEqual(null, undefined)).toBe(false);
  });

  it('sameSongContent ignores id and timestamps only', () => {
    const base = baseSong();
    expect(sameSongContent(base, { ...base, id: 'x', createdAt: 1, updatedAt: 2 })).toBe(true);
    expect(sameSongContent(base, { ...base, title: 'other' })).toBe(false);
  });
});

// ---------- fast paths & identity ----------

describe('mergeSongs: fast paths and identity', () => {
  it('local unchanged → remote content with local id/createdAt', () => {
    const base = baseSong();
    // the same shared song may live on this device under another id
    const local = deepFreeze({ ...base, id: 'local-id', createdAt: 500 });
    const remote = at(updateInfo(fret(base, 'B', 4, 5), { title: 'New' }), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(r.song.id).toBe('local-id');
    expect(r.song.createdAt).toBe(500);
    expect(r.song.updatedAt).toBe(2000);
    expect(sameSongContent(r.song, remote)).toBe(true);
  });

  it('remote unchanged → local content', () => {
    const base = baseSong();
    const local = at(setSection(fret(base, 'C', 0, 7), mi(base, 'C'), 'Aメロ'), 3000);
    const r = mergeSongs(base, local, base);
    expect(r.conflicts).toBe(0);
    expect(r.song).toEqual(local);
  });

  it('nothing changed → base content', () => {
    const base = baseSong();
    const r = mergeSongs(base, base, base);
    expect(r).toEqual({ song: base, conflicts: 0 });
  });

  it('full merge keeps local id/createdAt and takes the newer updatedAt', () => {
    const base = baseSong();
    const local = at({ ...fret(base, 'A', 0, 1), id: 'mine', createdAt: 10 }, 5000);
    const remote = at(fret(base, 'B', 0, 2), 4000);
    let r = mergeSongs(base, local, remote);
    expect([r.song.id, r.song.createdAt, r.song.updatedAt]).toEqual(['mine', 10, 5000]);
    r = mergeSongs(base, at(local, 3000), at(remote, 6000));
    expect([r.song.id, r.song.createdAt, r.song.updatedAt]).toEqual(['mine', 10, 6000]);
  });

  it('does not mutate its inputs (all frozen) and does not reuse remote id', () => {
    const base = baseSong();
    const local = at(fret(base, 'A', 0, 1), 2000);
    const remote = at({ ...fret(base, 'B', 0, 2), id: 'server-id' }, 2000);
    const snapshot = JSON.stringify([base, local, remote]);
    const r = mergeSongs(base, local, remote);
    expect(JSON.stringify([base, local, remote])).toBe(snapshot);
    expect(r.song.id).toBe('song-1');
  });
});

// ---------- measures ----------

describe('mergeSongs: measure content', () => {
  it('keeps edits to different measures from both sides', () => {
    const base = baseSong();
    const local = at(setChord(fret(base, 'A', 0, 3), 0, 0, 'G'), 2000);
    const remote = at(fret(fret(base, 'D', 4, 5), 'F', 8, 7), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(IDS);
    expect(fretAt(r.song, 'A', 0)).toBe(3);
    expect(byId(r.song, 'A')?.chords).toEqual([{ tick: 0, name: 'G' }]);
    expect(fretAt(r.song, 'D', 4)).toBe(5);
    expect(fretAt(r.song, 'F', 8)).toBe(7);
    expectNormalized(r.song);
  });

  it('same field (events) of a measure edited differently on both → local wins, 1 conflict', () => {
    const base = baseSong();
    const local = at(fret(base, 'B', 0, 3), 2000);
    const remote = at(fret(fret(base, 'B', 4, 5), 'E', 0, 9), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(byId(r.song, 'B')).toEqual(byId(local, 'B'));
    expect(fretAt(r.song, 'B', 4)).toBeUndefined();
    expect(fretAt(r.song, 'E', 0)).toBe(9); // the rest of remote still merges
  });

  it('same measure edited identically on both → no conflict', () => {
    const base = baseSong();
    const local = at(updateInfo(fret(base, 'B', 0, 3), { title: 'L' }), 2000);
    const remote = at(fret(base, 'B', 0, 3), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(fretAt(r.song, 'B', 0)).toBe(3);
  });
});

describe('mergeSongs: fields inside the same measure', () => {
  it('section on one side, chord on the other → both kept, no conflict', () => {
    const base = baseSong();
    const local = at(setSection(base, mi(base, 'C'), 'サビ'), 2000);
    const remote = at(setChord(base, mi(base, 'C'), 4, 'Em'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(byId(r.song, 'C')?.section).toBe('サビ');
    expect(byId(r.song, 'C')?.chords).toEqual([{ tick: 4, name: 'Em' }]);
  });

  it('section removed on one side, notes added on the other → section removed, notes kept', () => {
    const base = at(setSection(baseSong(), 2, 'Aメロ'), 1000);
    const local = at(fret(base, 'C', 8, 3), 2000);
    const remote = at(setSection(base, 2, null), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect('section' in byId(r.song, 'C')!).toBe(false);
    expect(fretAt(r.song, 'C', 8)).toBe(3);
  });

  it('several fields clash in one measure → still 1 conflict; non-clashing fields of remote are kept', () => {
    const base = baseSong();
    let local = setMeasureTempo(fret(base, 'C', 0, 3), mi(base, 'C'), 140);
    local = at(setChord(local, mi(base, 'C'), 0, 'G'), 2000);
    let remote = setMeasureTempo(fret(base, 'C', 0, 5), mi(base, 'C'), 100);
    remote = at(setChord(setSection(remote, mi(base, 'C'), 'Bメロ'), mi(base, 'C'), 0, 'D'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1); // bpm, events, chords clash → counted once
    const c = byId(r.song, 'C')!;
    expect([c.bpm, fretAt(r.song, 'C', 0), c.chords]).toEqual([140, 3, [{ tick: 0, name: 'G' }]]);
    expect(c.section).toBe('Bメロ');
  });

  it('division on one side, notes on the other → off-grid notes are dropped by normalizeSong', () => {
    const base = baseSong(); // division 4 → grid ticks 0, 4, 8, 12
    const local = at(setDivision(base, mi(base, 'C'), 2), 2000); // grid ticks 0, 8
    const remote = at(fret(fret(base, 'C', 0, 1), 'C', 4, 2), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(byId(r.song, 'C')?.division).toBe(2);
    expect(fretAt(r.song, 'C', 0)).toBe(1);
    expect(fretAt(r.song, 'C', 4)).toBeUndefined();
    expectNormalized(r.song);
  });

  it('a shorter measure on one side, notes past its end on the other → trimmed by normalizeSong', () => {
    const base = baseSong();
    const local = at(setMeasureLength(base, mi(base, 'A'), 8), 2000);
    const remote = at(fret(fret(base, 'A', 4, 1), 'A', 12, 2), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(byId(r.song, 'A')?.lengthTicks).toBe(8);
    expect(fretAt(r.song, 'A', 4)).toBe(1);
    expect(fretAt(r.song, 'A', 12)).toBeUndefined();
    expectNormalized(r.song);
  });
});

describe('mergeSongs: inserted measures', () => {
  it('insertions on both sides land after their preceding measure', () => {
    const base = baseSong();
    const local = at(insertNamed(base, 1, 'X'), 2000); // A X B …
    const remote = at(insertNamed(base, 3, 'Y'), 2000); // A B C Y D …
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['A', 'X', 'B', 'C', 'Y', 'D', 'E', 'F']);
  });

  it('both insert after the same measure → local first, then remote', () => {
    const base = baseSong();
    const local = at(insertNamed(base, 1, 'X1', 'X2'), 2000);
    const remote = at(insertNamed(base, 1, 'Y'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(ids(r.song)).toEqual(['A', 'X1', 'X2', 'Y', 'B', 'C', 'D', 'E', 'F']);
  });

  it('local insert at the very start and appended runs keep their order', () => {
    const base = baseSong();
    const local = at(insertNamed(insertNamed(base, 0, 'X0'), 7, 'X1', 'X2'), 2000);
    const remote = at(insertNamed(base, 2, 'Y'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(ids(r.song)).toEqual(['X0', 'A', 'B', 'Y', 'C', 'D', 'E', 'F', 'X1', 'X2']);
  });

  it('a local insert after a measure remote deleted goes after the nearest surviving one', () => {
    const base = baseSong();
    const local = at(insertNamed(base, 3, 'X'), 2000); // A B C X D …
    const remote = at(deleteId(base, 'C'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['A', 'B', 'X', 'D', 'E', 'F']);
  });

  it('new measures keep their content', () => {
    const base = baseSong();
    const local = at(fret(insertNamed(base, 6, 'X'), 'X', 0, 12), 2000);
    const remote = at(fret(insertNamed(base, 0, 'Y'), 'Y', 4, 2), 2000);
    const r = mergeSongs(base, local, remote);
    expect(ids(r.song)).toEqual(['Y', 'A', 'B', 'C', 'D', 'E', 'F', 'X']);
    expect(fretAt(r.song, 'X', 0)).toBe(12);
    expect(fretAt(r.song, 'Y', 4)).toBe(2);
  });
});

describe('mergeSongs: deleted measures', () => {
  it('deleted on one side, untouched on the other → deleted', () => {
    const base = baseSong();
    const local = at(deleteId(base, 'C'), 2000);
    const remote = at(fret(deleteId(base, 'E'), 'A', 0, 1), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['A', 'B', 'D', 'F']);
    expect(fretAt(r.song, 'A', 0)).toBe(1);
  });

  it('deleted on both sides → deleted, no conflict', () => {
    const base = baseSong();
    const local = at(deleteId(base, 'C'), 2000);
    const remote = at(fret(deleteId(base, 'C'), 'A', 0, 1), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['A', 'B', 'D', 'E', 'F']);
  });

  it('remote deleted, local modified → kept with local content in place, 1 conflict', () => {
    const base = baseSong();
    const local = at(fret(base, 'C', 0, 5), 2000);
    const remote = at(deleteId(base, 'C'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(ids(r.song)).toEqual(IDS);
    expect(fretAt(r.song, 'C', 0)).toBe(5);
  });

  it('local deleted, remote modified → kept with remote content in place, 1 conflict', () => {
    const base = baseSong();
    const local = at(deleteId(base, 'C'), 2000);
    const remote = at(setSection(base, mi(base, 'C'), 'サビ'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(ids(r.song)).toEqual(IDS);
    expect(byId(r.song, 'C')?.section).toBe('サビ');
  });

  it('deletions that together remove every measure → local measures are kept (conflict)', () => {
    const base = baseSong(['A', 'B']);
    const local = at(deleteId(base, 'B'), 2000);
    const remote = at(deleteId(base, 'A'), 2000); // also moves the A:0 point to B
    const r = mergeSongs(base, local, remote);
    // 1 for the fallback + 1 for remote's moved point on B, which no longer exists
    expect(r.conflicts).toBe(2);
    expect(ids(r.song)).toEqual(['A']);
    expectNormalized(r.song);
  });
});

describe('mergeSongs: measure order', () => {
  const moveToFront = (s: Song, id: string): Song => ({
    ...s,
    measures: [byId(s, id)!, ...s.measures.filter((m) => m.id !== id)],
  });

  it('local reordered, remote did not → local order with remote content', () => {
    const base = baseSong();
    const local = at(moveToFront(base, 'E'), 2000);
    const remote = at(fret(base, 'B', 0, 4), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['E', 'A', 'B', 'C', 'D', 'F']);
    expect(fretAt(r.song, 'B', 0)).toBe(4);
  });

  it('local reordered, remote inserted → remote insert follows its preceding measure', () => {
    const base = baseSong();
    const local = at(moveToFront(base, 'E'), 2000);
    const remote = at(insertNamed(deleteId(base, 'D'), 2, 'Y'), 2000); // A B Y C E F
    const r = mergeSongs(base, local, remote);
    expect(ids(r.song)).toEqual(['E', 'A', 'B', 'Y', 'C', 'F']);
  });

  it('remote reordered → remote order, local inserts follow their preceding measure', () => {
    const base = baseSong();
    const local = at(insertNamed(base, 5, 'X'), 2000); // … E X F
    const remote = at(moveToFront(base, 'E'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['E', 'X', 'A', 'B', 'C', 'D', 'F']);
  });

  it('both reordered differently → remote order, 1 conflict', () => {
    const base = baseSong();
    const local = at(moveToFront(base, 'F'), 2000);
    const remote = at(moveToFront(base, 'E'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(ids(r.song)).toEqual(['E', 'A', 'B', 'C', 'D', 'F']);
  });
});

// ---------- tempo marks ----------

describe('mergeSongs: tempo marks (Measure.bpm)', () => {
  it('marks on different measures are both kept', () => {
    const base = baseSong();
    const local = at(setMeasureTempo(base, mi(base, 'C'), 140), 2000);
    const remote = at(setMeasureTempo(base, mi(base, 'E'), 90), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(tempoList(r.song)).toEqual([120, 120, 140, 140, 90, 90]);
  });

  it('the same measure marked differently → local, 1 conflict', () => {
    const base = baseSong();
    const local = at(setMeasureTempo(base, mi(base, 'C'), 140), 2000);
    const remote = at(setMeasureTempo(base, mi(base, 'C'), 100), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(byId(r.song, 'C')?.bpm).toBe(140);
  });

  it('a mark removed on one side, untouched on the other → removed', () => {
    const base = at(setMeasureTempo(baseSong(), 2, 140), 1500);
    const local = at(setMeasureTempo(base, 2, null), 2000);
    const remote = at(fret(base, 'A', 0, 1), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(tempoList(r.song)).toEqual([120, 120, 120, 120, 120, 120]);
    expect(fretAt(r.song, 'A', 0)).toBe(1);
  });

  it('a mark on one side and notes in the same measure on the other → both kept, no conflict', () => {
    const base = baseSong();
    const local = at(setMeasureTempo(base, mi(base, 'C'), 140), 2000);
    const remote = at(fret(base, 'C', 0, 5), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(byId(r.song, 'C')?.bpm).toBe(140);
    expect(fretAt(r.song, 'C', 0)).toBe(5);
    expect(tempoList(r.song)).toEqual([120, 120, 140, 140, 140, 140]);
  });

  it('tempo carried over by deleteMeasures merges with notes added to that measure', () => {
    const base = at(setMeasureTempo(baseSong(), 1, 140), 1000); // B = 140
    const local = at(deleteId(base, 'B'), 2000); // C inherits the 140 mark
    const remote = at(fret(base, 'C', 0, 5), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['A', 'C', 'D', 'E', 'F']);
    expect(tempoList(r.song)).toEqual([120, 140, 140, 140, 140]);
    expect(fretAt(r.song, 'C', 0)).toBe(5);
  });

  it('redundant marks produced by the merge are cleaned (same tempo everywhere)', () => {
    const base = baseSong();
    const local = at(setMeasureTempo(base, mi(base, 'C'), 140), 2000);
    const remote = at(setMeasureTempo(base, mi(base, 'B'), 140), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(tempoList(r.song)).toEqual([120, 140, 140, 140, 140, 140]);
    expect(byId(r.song, 'B')?.bpm).toBe(140);
    expect('bpm' in byId(r.song, 'C')!).toBe(false);
  });
});

// ---------- song info ----------

describe('mergeSongs: song info', () => {
  it('title on one side, measures on the other → both', () => {
    const base = baseSong();
    const local = at(updateInfo(base, { title: 'マリーゴールド' }), 2000);
    const remote = at(fret(insertNamed(base, 6, 'Y'), 'B', 0, 2), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(r.song.title).toBe('マリーゴールド');
    expect(ids(r.song)).toEqual([...IDS, 'Y']);
    expect(fretAt(r.song, 'B', 0)).toBe(2);
  });

  it('different fields changed on each side are all applied', () => {
    const base = baseSong();
    const yt = { url: 'https://youtu.be/abcdefghijk', videoId: 'abcdefghijk' };
    const local = at(updateInfo(base, { title: 'T2', defaultDivision: 8 }), 2000);
    const remote = at(updateInfo(base, { artist: 'A2', youtube: yt }), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect([r.song.title, r.song.artist, r.song.defaultDivision]).toEqual(['T2', 'A2', 8]);
    expect(r.song.youtube).toEqual(yt);
  });

  it('both change bpm differently → local, 1 conflict', () => {
    const base = baseSong();
    const local = at(updateInfo(base, { bpm: 100 }), 2000);
    const remote = at(updateInfo(fret(base, 'A', 0, 1), { bpm: 130 }), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(r.song.bpm).toBe(100);
    expect(fretAt(r.song, 'A', 0)).toBe(1);
  });

  it('both change bpm to the same value → no conflict', () => {
    const base = baseSong();
    const local = at(updateInfo(fret(base, 'B', 0, 1), { bpm: 100 }), 2000);
    const remote = at(updateInfo(base, { bpm: 100 }), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(r.song.bpm).toBe(100);
  });

  it('youtube changed differently on both (deep values) → local, 1 conflict', () => {
    const base = baseSong();
    const local = at(updateInfo(base, { youtube: { url: 'u1', videoId: 'aaaaaaaaaaa' } }), 2000);
    const remote = at(updateInfo(base, { youtube: { url: 'u2', videoId: 'bbbbbbbbbbb' } }), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(r.song.youtube?.url).toBe('u1');
  });
});

// ---------- sync points ----------

describe('mergeSongs: sync points', () => {
  const baseWithPoint = () => {
    const b = baseSong();
    return at(setSyncPoint(b, mi(b, 'C'), 20), 1000); // A:0, C:20
  };

  it('added on both sides → both, in measure order', () => {
    const base = baseSong();
    const local = at(setSyncPoint(base, mi(base, 'D'), 30), 2000);
    const remote = at(setSyncPoint(base, mi(base, 'B'), 10), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(r.song.syncPoints).toEqual([
      { measureId: 'A', timeSec: 0 },
      { measureId: 'B', timeSec: 10 },
      { measureId: 'D', timeSec: 30 },
    ]);
  });

  it('removed on one side → removed', () => {
    const base = baseWithPoint();
    const local = at(removeSyncPoint(base, mi(base, 'C')), 2000);
    const remote = at(setSyncPoint(fret(base, 'F', 0, 1), mi(base, 'E'), 40), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(r.song.syncPoints).toEqual([
      { measureId: 'A', timeSec: 0 },
      { measureId: 'E', timeSec: 40 },
    ]);
  });

  it('same measure set to different times → local, 1 conflict', () => {
    const base = baseWithPoint();
    const local = at(setSyncPoint(base, mi(base, 'C'), 21), 2000);
    const remote = at(setSyncPoint(base, mi(base, 'C'), 19.5), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(r.song.syncPoints).toEqual([
      { measureId: 'A', timeSec: 0 },
      { measureId: 'C', timeSec: 21 },
    ]);
  });

  it('remote deleting a measure moves its point (deleteMeasures) and merges with local points', () => {
    const base = baseWithPoint();
    const local = at(setSyncPoint(base, mi(base, 'E'), 40), 2000);
    const remote = at(deleteId(base, 'C'), 2000); // C:20 → D:22 (one 2 s bar at 120 bpm)
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(ids(r.song)).toEqual(['A', 'B', 'D', 'E', 'F']);
    expect(r.song.syncPoints).toEqual([
      { measureId: 'A', timeSec: 0 },
      { measureId: 'D', timeSec: 22 },
      { measureId: 'E', timeSec: 40 },
    ]);
  });

  it('a point added on a measure the other side deleted is dropped (1 conflict)', () => {
    const base = baseSong();
    const local = at(setSyncPoint(base, mi(base, 'C'), 20), 2000);
    const remote = at(deleteId(base, 'C'), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(ids(r.song)).not.toContain('C');
    expect(r.song.syncPoints).toEqual([{ measureId: 'A', timeSec: 0 }]);
    expectNormalized(r.song);
  });

  it('removing every point on both sides still leaves one (normalizeSong)', () => {
    const base = baseWithPoint();
    // each side removed a different point (setSyncPoint/removeSyncPoint never drop the last one, so build by hand)
    const local = at({ ...base, syncPoints: [{ measureId: 'C', timeSec: 20 }] }, 2000);
    const remote = at({ ...base, syncPoints: [{ measureId: 'A', timeSec: 0 }] }, 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.song.syncPoints.length).toBeGreaterThanOrEqual(1);
    expectNormalized(r.song);
  });
});

// ---------- voicings ----------

describe('mergeSongs: voicings', () => {
  const sortByName = (s: Song) => [...(s.voicings ?? [])].sort((a, b) => a.chordName.localeCompare(b.chordName));

  it('added on both sides (base has no voicings field) → both', () => {
    const base = baseSong();
    expect(base.voicings).toBeUndefined();
    const local = at(setVoicing(base, 'G', G), 2000);
    const remote = at(setVoicing(base, 'C', C), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(sortByName(r.song)).toEqual([
      { chordName: 'C', strings: C },
      { chordName: 'G', strings: G },
    ]);
  });

  it('same chord registered differently → local, 1 conflict', () => {
    const base = baseSong();
    const local = at(setVoicing(base, 'G', G), 2000);
    const remote = at(setVoicing(base, 'G', G2), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(1);
    expect(r.song.voicings).toEqual([{ chordName: 'G', strings: G }]);
  });

  it('removed on one side → removed; removed vs changed → changed kept (1 conflict)', () => {
    const base = at(setVoicing(setVoicing(baseSong(), 'G', G), 'C', C), 1000);
    let r = mergeSongs(base, at(removeVoicing(base, 'G'), 2000), at(fret(base, 'A', 0, 1), 2000));
    expect(r.conflicts).toBe(0);
    expect(r.song.voicings).toEqual([{ chordName: 'C', strings: C }]);

    r = mergeSongs(base, at(removeVoicing(base, 'G'), 2000), at(setVoicing(base, 'G', G2), 2000));
    expect(r.conflicts).toBe(1);
    expect(sortByName(r.song)).toEqual([
      { chordName: 'C', strings: C },
      { chordName: 'G', strings: G2 },
    ]);
  });

  it('no voicings anywhere → no voicings field', () => {
    const base = baseSong();
    const r = mergeSongs(base, at(fret(base, 'A', 0, 1), 2000), at(fret(base, 'B', 0, 1), 2000));
    expect('voicings' in r.song).toBe(false);
  });
});

// ---------- key order / JSON ----------

describe('mergeSongs: equality does not depend on key order', () => {
  it('remote from JSON with a different key order: untouched measures are not conflicts', () => {
    const base = baseSong();
    const local = at(fret(base, 'B', 0, 3), 2000);
    const remote = reverseKeys(JSON.parse(JSON.stringify(at(fret(base, 'D', 0, 5), 2000)))) as Song;
    expect(Object.keys(remote)[0]).not.toBe(Object.keys(base)[0]);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(fretAt(r.song, 'B', 0)).toBe(3);
    expect(fretAt(r.song, 'D', 0)).toBe(5);
  });

  it('local unchanged but reordered keys / explicit undefined props → fast path to remote', () => {
    const base = baseSong();
    const local = reverseKeys({
      ...base,
      voicings: undefined,
      measures: base.measures.map((m) => ({ ...m, section: undefined, bpm: undefined })),
    }) as Song;
    const remote = at(updateInfo(fret(base, 'E', 4, 2), { artist: 'X' }), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(sameSongContent(r.song, remote)).toBe(true);
  });

  it('base itself from JSON with reversed keys, both sides edited', () => {
    const real = baseSong();
    const base = reverseKeys(JSON.parse(JSON.stringify(real))) as Song;
    const local = at(updateInfo(real, { title: 'L' }), 2000);
    const remote = at(setSyncPoint(real, 3, 33), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.conflicts).toBe(0);
    expect(r.song.title).toBe('L');
    expect(r.song.syncPoints).toEqual([
      { measureId: 'A', timeSec: 0 },
      { measureId: 'D', timeSec: 33 },
    ]);
  });
});

// ---------- validity ----------

describe('mergeSongs: result is always normalized', () => {
  it('a busy two-sided merge is valid and normalizeSong is a no-op on it', () => {
    const base = at(setVoicing(setSyncPoint(baseSong(), 2, 20), 'G', G), 1000);
    let local = insertNamed(base, 2, 'X');
    local = fret(setChord(local, mi(local, 'X'), 0, 'Am'), 'X', 4, 7);
    local = setMeasureTempo(local, mi(local, 'E'), 150);
    local = setVoicing(updateInfo(local, { title: 'L', bpm: 110 }), 'G', G2);
    local = at(deleteId(local, 'F'), 2000);
    let remote = deleteId(base, 'C');
    remote = setSection(remote, mi(remote, 'A'), 'イントロ');
    remote = insertNamed(remote, 1, 'Y');
    remote = setSyncPoint(remote, mi(remote, 'E'), 45);
    remote = setVoicing(remote, 'G', [3, 2, 0, 0, 0, 3]);
    remote = at(updateInfo(remote, { bpm: 95, artist: 'R' }), 2100);
    const r = mergeSongs(base, local, remote);
    expect(ids(r.song)).toEqual(['A', 'Y', 'B', 'X', 'D', 'E']);
    expect(r.conflicts).toBe(2); // bpm, voicing G
    expect([r.song.title, r.song.artist, r.song.bpm]).toEqual(['L', 'R', 110]);
    expectNormalized(r.song);
  });

  it("remote's 4/4 measure is fitted to local's new 3/4 time signature", () => {
    const base = baseSong();
    const local = at(changeTimeSig(base, '3/4').song, 2000);
    const remote = at(fret(fret(insertNamed(base, 6, 'Y'), 'Y', 0, 1), 'Y', 12, 2), 2000);
    const r = mergeSongs(base, local, remote);
    expect(r.song.timeSig).toBe('3/4');
    expect(fretAt(r.song, 'Y', 0)).toBe(1);
    expect(fretAt(r.song, 'Y', 12)).toBeUndefined(); // beyond a 3/4 bar
    expectNormalized(r.song);
  });

  it('fast-path results are normalized too', () => {
    const base = baseSong();
    const remote = at(setMeasureTempo(base, 3, 140), 2000);
    expectNormalized(mergeSongs(base, base, remote).song);
    expectNormalized(mergeSongs(base, remote, base).song);
  });
});
