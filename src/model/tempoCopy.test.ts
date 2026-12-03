/**
 * Tempo preservation for copy / paste / duplicate, and the tempo-mark helpers
 * (cleanTempoMarks, keepTempoAt, withSourceTempo, setStartTempo).
 */
import { describe, expect, it } from 'vitest';
import { deleteMeasures, duplicateRange, pasteInsert, pasteOverwrite, setStartTempo, withSourceTempo } from './ops';
import { cleanTempoMarks, keepTempoAt, tempoChanges, tempoList } from './tempo';
import type { Measure, Song } from './types';

// ---------- fixtures ----------

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function measure(id: string, bpm?: number, partial: Partial<Measure> = {}): Measure {
  const m: Measure = { id, division: 4, chords: [], events: [], ...partial };
  return bpm === undefined ? m : { ...m, bpm };
}

/** n measures m0..m{n-1}; `tempo` maps a measure index to its tempo-change mark (Measure.bpm). */
function makeSong(n: number, tempo: Record<number, number> = {}, over: Partial<Song> = {}): Song {
  const measures = Array.from({ length: n }, (_, i) => measure(`m${i}`, tempo[i]));
  const song: Song = {
    id: 'song',
    schemaVersion: 1,
    title: 't',
    artist: 'a',
    timeSig: '4/4',
    bpm: 120,
    defaultDivision: 4,
    youtube: null,
    syncPoints: [{ measureId: 'm0', timeSec: 0 }],
    measures,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
  return deepFreeze(song);
}

/** Tempo marks as { measureIndex: bpm } */
function marks(song: Song): Record<number, number> {
  const out: Record<number, number> = {};
  song.measures.forEach((m, i) => {
    if (m.bpm !== undefined) out[i] = m.bpm;
  });
  return out;
}

const ids = (song: Song) => song.measures.map((m) => m.id);

/** What the editor's copyMeasures puts on the clipboard */
const copyClip = (song: Song, s: number, e: number): Measure[] =>
  deepFreeze(withSourceTempo(song, s, structuredClone(song.measures.slice(s, e + 1))));

// ---------- duplicateRange ----------

describe('duplicateRange: tempo', () => {
  it('a constant-tempo song gets NO tempo marks', () => {
    const s = makeSong(4);
    for (const [a, b] of [
      [0, 0],
      [1, 2],
      [3, 3],
      [0, 3],
    ]) {
      const next = duplicateRange(s, a, b);
      expect(marks(next)).toEqual({});
      expect(next.bpm).toBe(120);
      expect(next.measures).toHaveLength(4 + b - a + 1);
    }
  });

  it('the copy starts at its source tempo; the bar after the copy keeps its tempo', () => {
    // tempos [120, 120, 60, 60]
    const s = makeSong(4, { 2: 60 });
    const next = duplicateRange(s, 1, 2);
    expect(ids(next)[0]).toBe('m0');
    expect(ids(next).slice(0, 3)).toEqual(['m0', 'm1', 'm2']);
    expect(ids(next)[5]).toBe('m3');
    expect(tempoList(next)).toEqual([120, 120, 60, 120, 60, 60]);
    expect(marks(next)).toEqual({ 2: 60, 3: 120, 4: 60 });
  });

  it('duplicating a bar that already is in the new tempo adds no redundant mark', () => {
    const s = makeSong(4, { 2: 60 });
    const next = duplicateRange(s, 2, 2);
    expect(tempoList(next)).toEqual([120, 120, 60, 60, 60]);
    expect(marks(next)).toEqual({ 2: 60 });
  });

  it('copying the bar before a tempo change: the change stays on its bar', () => {
    const s = makeSong(4, { 1: 60 });
    const next = duplicateRange(s, 0, 0);
    expect(ids(next)[2]).toBe('m1');
    expect(tempoList(next)).toEqual([120, 120, 60, 60, 60]);
    expect(marks(next)).toEqual({ 2: 60 });
  });

  it('a range containing a tempo change, with more changes after it', () => {
    // tempos [120, 60, 60, 90, 90]
    const s = makeSong(5, { 1: 60, 3: 90 });
    const next = duplicateRange(s, 0, 1);
    expect(tempoList(next)).toEqual([120, 60, 120, 60, 60, 90, 90]);
    expect(tempoChanges(next)).toEqual([
      { mi: 1, bpm: 60 },
      { mi: 2, bpm: 120 },
      { mi: 3, bpm: 60 },
      { mi: 5, bpm: 90 },
    ]);
  });

  it('duplicating the last bars (nothing after the copy)', () => {
    const s = makeSong(4, { 2: 60 });
    const next = duplicateRange(s, 2, 3);
    expect(tempoList(next)).toEqual([120, 120, 60, 60, 60, 60]);
    expect(marks(next)).toEqual({ 2: 60 });
  });

  it('copies a pickup length too', () => {
    const s = deepFreeze({ ...makeSong(3), measures: [measure('m0', undefined, { lengthTicks: 4 }), measure('m1'), measure('m2')] });
    const next = duplicateRange(s, 0, 0);
    expect(next.measures[1].lengthTicks).toBe(4);
    expect(next.measures[1].id).not.toBe('m0');
    expect(next.measures[2].lengthTicks).toBeUndefined();
  });
});

// ---------- pasteInsert ----------

describe('pasteInsert: tempo', () => {
  it('copy + paste in a constant-tempo song gets NO tempo marks (anywhere)', () => {
    const s = makeSong(4);
    const clip = copyClip(s, 1, 2);
    expect(clip[0].bpm).toBe(120); // the clipboard carries the source tempo
    for (const at of [0, 1, 3, 4]) {
      const next = pasteInsert(s, at, clip);
      expect(next.measures).toHaveLength(6);
      expect(marks(next)).toEqual({});
      expect(next.bpm).toBe(120);
    }
  });

  it('a clip from a 60 bpm section plays at 60; the bar after it keeps 120', () => {
    const s = makeSong(4);
    const clip = deepFreeze([measure('c0', 60), measure('c1')]);
    const next = pasteInsert(s, 2, clip);
    expect(tempoList(next)).toEqual([120, 120, 60, 60, 120, 120]);
    expect(marks(next)).toEqual({ 2: 60, 4: 120 });
    expect(ids(next)[4]).toBe('m2');
  });

  it('a clip that ends in a different tempo: the bar after still keeps its tempo', () => {
    const s = makeSong(4);
    const next = pasteInsert(s, 1, deepFreeze([measure('c0', 60), measure('c1', 90)]));
    expect(tempoList(next)).toEqual([120, 60, 90, 120, 120, 120]);
  });

  it('pasting at bar 0: the clip tempo becomes the song bpm (no bar-0 mark)', () => {
    const s = makeSong(4);
    const next = pasteInsert(s, 0, deepFreeze([measure('c0', 90), measure('c1')]));
    expect(next.bpm).toBe(90);
    expect(next.measures[0].bpm).toBeUndefined();
    expect('bpm' in next.measures[0]).toBe(false);
    expect(tempoList(next)).toEqual([90, 90, 120, 120, 120, 120]);
    expect(marks(next)).toEqual({ 2: 120 });
  });

  it('pasting at the end', () => {
    const s = makeSong(2);
    const next = pasteInsert(s, 2, deepFreeze([measure('c0', 60), measure('c1')]));
    expect(tempoList(next)).toEqual([120, 120, 60, 60]);
    expect(marks(next)).toEqual({ 2: 60 });
  });

  it('a clip without a tempo (unknown source) plays at the tempo before the insertion point', () => {
    const s1 = makeSong(4, { 1: 60 });
    const a = pasteInsert(s1, 2, deepFreeze([measure('x')]));
    expect(tempoList(a)).toEqual([120, 60, 60, 60, 60]);
    expect(marks(a)).toEqual({ 1: 60 });

    const s2 = makeSong(4, { 2: 60 });
    const b = pasteInsert(s2, 2, deepFreeze([measure('x')]));
    expect(tempoList(b)).toEqual([120, 120, 120, 60, 60]);
    expect(marks(b)).toEqual({ 3: 60 });
  });

  it('pasted measures get new ids; the clip itself is not modified', () => {
    const s = makeSong(2);
    const clip = deepFreeze([measure('c0', 60)]);
    const next = pasteInsert(s, 1, clip);
    expect(next.measures[1].id).not.toBe('c0');
    expect(clip[0]).toEqual(measure('c0', 60));
  });
});

// ---------- pasteOverwrite ----------

describe('pasteOverwrite: tempo', () => {
  it('copy + overwrite in a constant-tempo song gets NO tempo marks; ids are kept', () => {
    const s = makeSong(4);
    const clip = copyClip(s, 0, 1);
    for (const at of [0, 1, 2]) {
      const next = pasteOverwrite(s, at, clip);
      expect(marks(next)).toEqual({});
      expect(next.bpm).toBe(120);
      expect(ids(next)).toEqual(['m0', 'm1', 'm2', 'm3']);
    }
  });

  it('overwriting past the end appends measures with new ids and no marks', () => {
    const s = makeSong(4);
    const next = pasteOverwrite(s, 3, copyClip(s, 0, 1));
    expect(next.measures).toHaveLength(5);
    expect(ids(next).slice(0, 4)).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(['m0', 'm1', 'm2', 'm3']).not.toContain(next.measures[4].id);
    expect(marks(next)).toEqual({});
  });

  it('the bar after the overwritten range keeps its original tempo', () => {
    // tempos [120, 120, 60, 60, 60]; overwrite bar 2 with a 120 bpm bar
    const s = makeSong(5, { 2: 60 });
    const next = pasteOverwrite(s, 2, deepFreeze([measure('x', 120)]));
    expect(tempoList(next)).toEqual([120, 120, 120, 60, 60]);
    expect(marks(next)).toEqual({ 3: 60 });
    expect(ids(next)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
  });

  it('overwriting a bar that carried a tempo change: the change moves to the bar after the range', () => {
    const s = makeSong(5, { 2: 60 });
    const next = pasteOverwrite(s, 1, deepFreeze([measure('a', 120), measure('b')]));
    expect(tempoList(next)).toEqual([120, 120, 120, 60, 60]);
    expect(marks(next)).toEqual({ 3: 60 });
  });

  it('a clip without a tempo takes the destination tempo', () => {
    const s = makeSong(5, { 2: 60 });
    const a = pasteOverwrite(s, 2, deepFreeze([measure('x')]));
    expect(tempoList(a)).toEqual([120, 120, 60, 60, 60]);
    expect(marks(a)).toEqual({ 2: 60 });
    const b = pasteOverwrite(s, 3, deepFreeze([measure('x')]));
    expect(tempoList(b)).toEqual([120, 120, 60, 60, 60]);
    expect(marks(b)).toEqual({ 2: 60 });
  });

  it('overwriting bar 0 with a 90 bpm clip: the song bpm becomes 90, bar 1 keeps 120', () => {
    const s = makeSong(4);
    const next = pasteOverwrite(s, 0, deepFreeze([measure('x', 90)]));
    expect(next.bpm).toBe(90);
    expect('bpm' in next.measures[0]).toBe(false);
    expect(next.measures[0].id).toBe('m0');
    expect(tempoList(next)).toEqual([90, 120, 120, 120]);
    expect(marks(next)).toEqual({ 1: 120 });
  });

  it('takes over the clip measure length (pickup) and clears it when overwritten by a full bar', () => {
    const s = deepFreeze({ ...makeSong(3), measures: [measure('m0', undefined, { lengthTicks: 4 }), measure('m1'), measure('m2')] });
    const full = pasteOverwrite(s, 0, deepFreeze([measure('x')]));
    expect(full.measures[0].lengthTicks).toBeUndefined();
    const pick = pasteOverwrite(s, 2, copyClip(s, 0, 0));
    expect(pick.measures[2].lengthTicks).toBe(4);
    expect(pick.measures[2].id).toBe('m2');
    expect(marks(pick)).toEqual({});
  });
});

// ---------- setStartTempo ----------

describe('setStartTempo', () => {
  it('ignores invalid values', () => {
    const s = makeSong(3);
    for (const v of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) expect(setStartTempo(s, v)).toBe(s);
  });

  it('same value and no bar-0 mark -> same object', () => {
    const s = makeSong(3, { 2: 60 });
    expect(setStartTempo(s, 120)).toBe(s);
  });

  it('changes the start tempo and keeps later changes', () => {
    const s = makeSong(4, { 2: 60 });
    const next = setStartTempo(s, 100);
    expect(next.bpm).toBe(100);
    expect(marks(next)).toEqual({ 2: 60 });
    expect(tempoList(next)).toEqual([100, 100, 60, 60]);
  });

  it('removes a bar-0 mark (it would otherwise override the new start tempo)', () => {
    const s = makeSong(4, { 0: 80 });
    const next = setStartTempo(s, 100);
    expect(next.bpm).toBe(100);
    expect('bpm' in next.measures[0]).toBe(false);
    expect(tempoList(next)).toEqual([100, 100, 100, 100]);
  });

  it('removes a bar-0 mark even when the value equals the current song bpm', () => {
    const s = makeSong(3, { 0: 80 });
    const next = setStartTempo(s, 120);
    expect(next).not.toBe(s);
    expect(next.bpm).toBe(120);
    expect(marks(next)).toEqual({});
    expect(tempoList(next)).toEqual([120, 120, 120]);
  });

  it('rounds to 0.01 and caps at 999', () => {
    expect(setStartTempo(makeSong(1), 97.456).bpm).toBe(97.46);
    expect(setStartTempo(makeSong(1), 1500).bpm).toBe(999);
  });

  it('cleans a later mark that becomes redundant (tempos unchanged)', () => {
    const s = makeSong(4, { 2: 90 });
    const next = setStartTempo(s, 90);
    expect(tempoList(next)).toEqual([90, 90, 90, 90]);
    expect(marks(next)).toEqual({});
  });
});

// ---------- withSourceTempo ----------

describe('withSourceTempo', () => {
  it('returns the same array when empty or when the first measure already has a tempo', () => {
    const s = makeSong(3);
    const empty: Measure[] = [];
    expect(withSourceTempo(s, 0, empty)).toBe(empty);
    const ms = deepFreeze([measure('a', 75), measure('b')]);
    expect(withSourceTempo(s, 0, ms)).toBe(ms);
  });

  it('marks the first measure with the tempo at `start`; the rest are shared', () => {
    const s = makeSong(5, { 2: 60 });
    const ms = deepFreeze([measure('a'), measure('b')]);
    const out = withSourceTempo(s, 3, ms);
    expect(out).not.toBe(ms);
    expect(out[0]).toEqual({ ...ms[0], bpm: 60 });
    expect(out[1]).toBe(ms[1]);
    expect(ms[0].bpm).toBeUndefined();
    expect(withSourceTempo(s, 1, ms)[0].bpm).toBe(120);
    expect(withSourceTempo(makeSong(3, { 0: 80 }), 1, ms)[0].bpm).toBe(80);
  });
});

// ---------- keepTempoAt ----------

describe('keepTempoAt', () => {
  it('no-op when out of range, already marked, or the tempo is already in effect', () => {
    const s = makeSong(4, { 2: 60 });
    expect(keepTempoAt(s, 9, 90)).toBe(s);
    expect(keepTempoAt(s, -1, 90)).toBe(s);
    expect(keepTempoAt(s, 2, 90)).toBe(s);
    expect(keepTempoAt(s, 3, 60)).toBe(s);
    expect(keepTempoAt(s, 1, 120)).toBe(s);
  });

  it('adds a mark when the tempo differs', () => {
    const s = makeSong(4, { 2: 60 });
    const next = keepTempoAt(s, 3, 120);
    expect(marks(next)).toEqual({ 2: 60, 3: 120 });
    expect(next.measures[0]).toBe(s.measures[0]);
    expect(next.measures[2]).toBe(s.measures[2]);
    expect(tempoList(next)).toEqual([120, 120, 60, 120]);
  });
});

// ---------- cleanTempoMarks ----------

describe('cleanTempoMarks', () => {
  it('returns the same object when there is nothing to clean', () => {
    const a = makeSong(3);
    expect(cleanTempoMarks(a)).toBe(a);
    const b = makeSong(5, { 1: 60, 3: 120 });
    expect(cleanTempoMarks(b)).toBe(b);
  });

  it('moves a bar-0 mark into song.bpm', () => {
    const s = makeSong(3, { 0: 80, 2: 100 });
    const next = cleanTempoMarks(s);
    expect(next.bpm).toBe(80);
    expect('bpm' in next.measures[0]).toBe(false);
    expect(marks(next)).toEqual({ 2: 100 });
  });

  it('a bar-0 mark equal to song.bpm is simply removed', () => {
    const s = makeSong(3, { 0: 120 });
    const next = cleanTempoMarks(s);
    expect(next).not.toBe(s);
    expect(next.bpm).toBe(120);
    expect(marks(next)).toEqual({});
  });

  it('removes marks equal to the preceding tempo; keeps real changes', () => {
    const s = makeSong(6, { 1: 120, 2: 60, 3: 60, 4: 120 });
    const next = cleanTempoMarks(s);
    expect(marks(next)).toEqual({ 2: 60, 4: 120 });
    expect(next.measures[0]).toBe(s.measures[0]);
    expect(next.measures[2]).toBe(s.measures[2]);
    expect(next.measures[5]).toBe(s.measures[5]);
  });

  it('bar-0 mark followed by the same tempo on bar 1', () => {
    const next = cleanTempoMarks(makeSong(3, { 0: 80, 1: 80 }));
    expect(next.bpm).toBe(80);
    expect(marks(next)).toEqual({});
  });

  it('never changes the tempo of any bar', () => {
    const cases: Record<number, number>[] = [
      {},
      { 0: 80 },
      { 0: 120 },
      { 1: 120 },
      { 0: 90, 1: 90, 2: 60, 3: 60, 4: 90 },
      { 2: 60, 3: 120, 4: 120, 5: 60 },
    ];
    for (const c of cases) {
      const s = makeSong(6, c);
      const next = cleanTempoMarks(s);
      expect(tempoList(next)).toEqual(tempoList(s));
      // idempotent
      expect(cleanTempoMarks(next)).toBe(next);
      // no bar-0 mark, no redundant mark
      expect(next.measures[0].bpm).toBeUndefined();
      expect(tempoChanges(next).length).toBe(Object.keys(marks(next)).length);
    }
  });

  it('deleteMeasures cleans marks that become redundant', () => {
    // tempos [120, 60, 120, 120] -> delete bar 1 -> bar 2's 120 mark is now redundant
    const s = makeSong(4, { 1: 60, 2: 120 });
    const next = deleteMeasures(s, 1, 1);
    expect(ids(next)).toEqual(['m0', 'm2', 'm3']);
    expect(marks(next)).toEqual({});
    expect(tempoList(next)).toEqual([120, 120, 120]);
  });
});
