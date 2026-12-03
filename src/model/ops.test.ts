import { describe, expect, it } from 'vitest';
import {
  appendMeasures,
  cellAt,
  changeTimeSig,
  clearCell,
  clearColumn,
  countOffGrid,
  deleteMeasures,
  duplicateRange,
  eventAt,
  insertEmptyMeasures,
  insertMeasures,
  pasteInsert,
  pasteOverwrite,
  placeShape,
  setChord,
  setColumn,
  setDivision,
  setFret,
  setMeasureTempo,
  setSection,
  toggleRest,
  updateInfo,
  usedChordNames,
} from './ops';
import { buildSyncMap } from '../sync/syncMap';
import { barDurations, tempoList } from './tempo';
import type { Fret, Measure, Song, StringCell, SyncPoint, TabEvent, TimeSig } from './types';

// ---------- fixtures ----------

/** Freeze recursively: any mutation of the input inside ops (strict-mode ESM) throws a TypeError. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function strs(map: Record<number, Fret> = {}): StringCell[] {
  const a: StringCell[] = [null, null, null, null, null, null];
  for (const [k, v] of Object.entries(map)) a[Number(k)] = v;
  return a;
}
const notes = (tick: number, map: Record<number, Fret>): TabEvent => ({ tick, type: 'notes', strings: strs(map) });
const rest = (tick: number): TabEvent => ({ tick, type: 'rest' });

function measure(id: string, partial: Partial<Measure> = {}): Measure {
  return { id, division: 4, chords: [], events: [], ...partial };
}

function makeSong(measures: Measure[] | number = 4, over: Partial<Song> = {}): Song {
  const ms = typeof measures === 'number' ? Array.from({ length: measures }, (_, i) => measure(`m${i}`)) : measures;
  const song: Song = {
    id: 'song',
    schemaVersion: 1,
    title: 't',
    artist: 'a',
    timeSig: '4/4',
    bpm: 120,
    defaultDivision: 4,
    youtube: null,
    syncPoints: [{ measureId: ms[0].id, timeSec: 0 }],
    measures: ms,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
  return deepFreeze(song);
}

/** Every measure except `changed` keeps its object identity. */
function expectOthersShared(prev: Song, next: Song, changed: number[]) {
  expect(next.measures).toHaveLength(prev.measures.length);
  prev.measures.forEach((m, i) => {
    if (changed.includes(i)) expect(next.measures[i]).not.toBe(m);
    else expect(next.measures[i]).toBe(m);
  });
}

const ids = (s: Song) => s.measures.map((m) => m.id);
const ticks = (m: Measure) => m.events.map((e) => e.tick);
const bySyncOrder = (s: Song) => [...s.syncPoints].sort((a, b) => ids(s).indexOf(a.measureId) - ids(s).indexOf(b.measureId));

/** 4/4 @ 120, measures m0..m{n-1}; `tempo` maps a measure index to its tempo-change mark (Measure.bpm). */
function songWithTempo(
  n: number,
  tempo: Record<number, number>,
  syncPoints: SyncPoint[] = [{ measureId: 'm0', timeSec: 0 }],
  over: Partial<Song> = {},
): Song {
  const ms = Array.from({ length: n }, (_, i) => measure(`m${i}`, tempo[i] === undefined ? {} : { bpm: tempo[i] }));
  return makeSong(ms, { syncPoints, ...over });
}

// ---------- eventAt / cellAt ----------

describe('eventAt / cellAt', () => {
  const m = measure('x', { events: [notes(0, { 5: 3 }), rest(4)] });
  it('finds the event at a tick', () => {
    expect(eventAt(m, 0)?.type).toBe('notes');
    expect(eventAt(m, 4)?.type).toBe('rest');
    expect(eventAt(m, 8)).toBeUndefined();
  });
  it('returns the fret or null', () => {
    expect(cellAt(m, 0, 5)).toBe(3);
    expect(cellAt(m, 0, 0)).toBeNull();
    expect(cellAt(m, 4, 5)).toBeNull(); // rest
    expect(cellAt(m, 8, 5)).toBeNull(); // nothing
  });
});

// ---------- setFret ----------

describe('setFret', () => {
  it('creates a notes event on an empty cell, sharing untouched measures', () => {
    const s = makeSong();
    const n = setFret(s, 1, 4, 5, 3);
    expect(n).not.toBe(s);
    expect(n.measures[1].events).toEqual([notes(4, { 5: 3 })]);
    expectOthersShared(s, n, [1]);
    expect(n.syncPoints).toBe(s.syncPoints);
    expect(s.measures[1].events).toEqual([]);
  });

  it('adds a string to an existing event without touching the original event', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 5: 3 })] })]);
    const n = setFret(s, 0, 0, 4, 2);
    expect(n.measures[0].events).toEqual([notes(0, { 5: 3, 4: 2 })]);
    expect(s.measures[0].events[0]).toEqual(notes(0, { 5: 3 }));
  });

  it('overwrites a different fret and accepts mute "x" and fret 0', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 5: 3 })] })]);
    expect(cellAt(setFret(s, 0, 0, 5, 5).measures[0], 0, 5)).toBe(5);
    expect(cellAt(setFret(s, 0, 0, 5, 'x').measures[0], 0, 5)).toBe('x');
    expect(cellAt(setFret(s, 0, 0, 5, 0).measures[0], 0, 5)).toBe(0);
  });

  it('returns the same song when the fret is already set', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 5: 3, 0: 'x' })] })]);
    expect(setFret(s, 0, 0, 5, 3)).toBe(s);
    expect(setFret(s, 0, 0, 0, 'x')).toBe(s);
  });

  it('replaces a rest at that tick with a notes event', () => {
    const s = makeSong([measure('m0', { events: [rest(4)] })]);
    const n = setFret(s, 0, 4, 2, 1);
    expect(n.measures[0].events).toEqual([notes(4, { 2: 1 })]);
  });

  it('keeps events sorted by tick', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1 }), notes(8, { 0: 1 })] })]);
    const n = setFret(s, 0, 4, 0, 1);
    expect(ticks(n.measures[0])).toEqual([0, 4, 8]);
  });

  it('returns the same song for an out-of-range measure index', () => {
    const s = makeSong();
    expect(setFret(s, 99, 0, 0, 1)).toBe(s);
    expect(setFret(s, -1, 0, 0, 1)).toBe(s);
  });
});

// ---------- clearCell ----------

describe('clearCell', () => {
  it('clears one string and keeps the event while others remain', () => {
    const s = makeSong([measure('m0'), measure('m1', { events: [notes(0, { 5: 3, 4: 2 })] })]);
    const n = clearCell(s, 1, 0, 5);
    expect(n.measures[1].events).toEqual([notes(0, { 4: 2 })]);
    expectOthersShared(s, n, [1]);
    expect(s.measures[1].events[0]).toEqual(notes(0, { 5: 3, 4: 2 }));
  });

  it('removes the event when the last string is cleared', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1 }), notes(4, { 5: 3 }), rest(8)] })]);
    const n = clearCell(s, 0, 4, 5);
    expect(ticks(n.measures[0])).toEqual([0, 8]);
    expect(eventAt(n.measures[0], 4)).toBeUndefined();
  });

  it('clears fret 0 (falsy value) correctly', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 1: 0 })] })]);
    expect(clearCell(s, 0, 0, 1).measures[0].events).toEqual([]);
  });

  it('returns the same song when there is nothing to clear', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 5: 3 }), rest(4)] })]);
    expect(clearCell(s, 0, 0, 0)).toBe(s); // string already empty
    expect(clearCell(s, 0, 4, 0)).toBe(s); // rest event
    expect(clearCell(s, 0, 8, 0)).toBe(s); // no event
    expect(clearCell(s, 5, 0, 5)).toBe(s); // no measure
  });
});

// ---------- clearColumn ----------

describe('clearColumn', () => {
  it('removes a notes or rest event at the tick', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1, 5: 3 }), rest(4), notes(8, { 2: 2 })] })]);
    expect(ticks(clearColumn(s, 0, 0).measures[0])).toEqual([4, 8]);
    expect(ticks(clearColumn(s, 0, 4).measures[0])).toEqual([0, 8]);
  });
  it('returns the same song when the column is empty', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1 })] })]);
    expect(clearColumn(s, 0, 4)).toBe(s);
  });
});

// ---------- toggleRest ----------

describe('toggleRest', () => {
  it('adds a rest on an empty cell', () => {
    const s = makeSong(2);
    const n = toggleRest(s, 0, 4);
    expect(n.measures[0].events).toEqual([rest(4)]);
    expectOthersShared(s, n, [0]);
  });

  it('removes an existing rest', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1 }), rest(4)] })]);
    expect(toggleRest(s, 0, 4).measures[0].events).toEqual([notes(0, { 0: 1 })]);
  });

  it('replaces notes with a rest and keeps other events sorted', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1 }), notes(4, { 5: 3 }), notes(8, { 1: 1 })] })]);
    const n = toggleRest(s, 0, 4);
    expect(n.measures[0].events).toEqual([notes(0, { 0: 1 }), rest(4), notes(8, { 1: 1 })]);
  });

  it('toggling twice on an empty cell removes it again', () => {
    const s = makeSong(1);
    expect(toggleRest(toggleRest(s, 0, 8), 0, 8).measures[0].events).toEqual([]);
  });
});

// ---------- setColumn ----------

describe('setColumn', () => {
  it('replaces the whole column', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 5: 3, 4: 2 })] }), measure('m1')]);
    const n = setColumn(s, 0, 0, strs({ 0: 0, 1: 1 }));
    expect(n.measures[0].events).toEqual([notes(0, { 0: 0, 1: 1 })]);
    expectOthersShared(s, n, [0]);
  });

  it('replaces a rest with notes', () => {
    const s = makeSong([measure('m0', { events: [rest(0)] })]);
    expect(setColumn(s, 0, 0, strs({ 2: 2 })).measures[0].events).toEqual([notes(0, { 2: 2 })]);
  });

  it('returns the same song for identical strings', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 5: 3, 4: 2 })] })]);
    expect(setColumn(s, 0, 0, strs({ 5: 3, 4: 2 }))).toBe(s);
  });

  it('all-empty strings remove the event (or are a no-op)', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 5: 3 }), notes(4, { 0: 1 })] })]);
    expect(ticks(setColumn(s, 0, 0, strs()).measures[0])).toEqual([4]);
    expect(setColumn(s, 0, 8, strs())).toBe(s);
  });

  it('copies the passed array (later mutation does not leak in) and truncates to 6 strings', () => {
    const s = makeSong(1);
    const input: StringCell[] = [1, null, null, null, null, null, 7];
    const n = setColumn(s, 0, 0, input);
    input[0] = 9;
    const ev = n.measures[0].events[0];
    expect(ev.type === 'notes' && ev.strings).toEqual([1, null, null, null, null, null]);
  });
});

// ---------- placeShape ----------

describe('placeShape', () => {
  const C = { strings: strs({ 0: 0, 1: 1, 2: 0, 3: 2, 4: 3 }), chordName: 'C' };

  it('places the shape and adds the chord name on an empty measure', () => {
    const s = makeSong(2);
    const n = placeShape(s, 0, 0, C);
    expect(n.measures[0].events).toEqual([{ tick: 0, type: 'notes', strings: C.strings }]);
    expect(n.measures[0].chords).toEqual([{ tick: 0, name: 'C' }]);
    expectOthersShared(s, n, [0]);
  });

  it('does not add the chord when the previous chord in the measure is the same', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 0, name: 'C' }] })]);
    const n = placeShape(s, 0, 8, C);
    expect(n.measures[0].chords).toEqual([{ tick: 0, name: 'C' }]);
    expect(eventAt(n.measures[0], 8)).toBeDefined();
  });

  it('adds the chord when the previous chord in the measure differs', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 0, name: 'G' }] })]);
    expect(placeShape(s, 0, 8, C).measures[0].chords).toEqual([
      { tick: 0, name: 'G' },
      { tick: 8, name: 'C' },
    ]);
  });

  it('compares with the closest preceding chord only', () => {
    const s1 = makeSong([measure('m0', { chords: [{ tick: 0, name: 'C' }, { tick: 4, name: 'G' }] })]);
    expect(placeShape(s1, 0, 8, C).measures[0].chords.map((c) => c.name)).toEqual(['C', 'G', 'C']);
    const s2 = makeSong([measure('m0', { chords: [{ tick: 0, name: 'G' }, { tick: 4, name: 'C' }] })]);
    expect(placeShape(s2, 0, 8, C).measures[0].chords.map((c) => c.name)).toEqual(['G', 'C']);
  });

  it('ignores chords at later ticks', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 12, name: 'C' }] })]);
    expect(placeShape(s, 0, 4, C).measures[0].chords).toEqual([
      { tick: 4, name: 'C' },
      { tick: 12, name: 'C' },
    ]);
  });

  it('never overwrites an existing chord at that tick', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 8, name: 'Am' }] })]);
    expect(placeShape(s, 0, 8, C).measures[0].chords).toEqual([{ tick: 8, name: 'Am' }]);
  });

  it('only looks inside the same measure (previous measure chord does not count)', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 0, name: 'C' }] }), measure('m1')]);
    expect(placeShape(s, 1, 0, C).measures[1].chords).toEqual([{ tick: 0, name: 'C' }]);
  });

  it('trims the chord name and skips blank names', () => {
    const s = makeSong(1);
    expect(placeShape(s, 0, 0, { strings: C.strings, chordName: '  Am ' }).measures[0].chords).toEqual([
      { tick: 0, name: 'Am' },
    ]);
    expect(placeShape(s, 0, 0, { strings: C.strings, chordName: '   ' }).measures[0].chords).toEqual([]);
    expect(placeShape(s, 0, 0, { strings: C.strings }).measures[0].chords).toEqual([]);
  });

  it('returns the same song when placing the same shape again', () => {
    const s = makeSong(1);
    const once = deepFreeze(placeShape(s, 0, 0, C));
    expect(placeShape(once, 0, 0, C)).toBe(once);
  });
});

// ---------- setChord / setSection ----------

describe('setChord', () => {
  it('adds chords sorted by tick, trimmed', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 8, name: 'G' }] }), measure('m1')]);
    const n = setChord(s, 0, 0, '  C ');
    expect(n.measures[0].chords).toEqual([
      { tick: 0, name: 'C' },
      { tick: 8, name: 'G' },
    ]);
    expectOthersShared(s, n, [0]);
  });

  it('replaces the chord at the same tick', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 0, name: 'C' }] })]);
    expect(setChord(s, 0, 0, 'Am').measures[0].chords).toEqual([{ tick: 0, name: 'Am' }]);
  });

  it('removes with null, empty or whitespace-only names', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 0, name: 'C' }, { tick: 8, name: 'G' }] })]);
    for (const v of [null, '', '   ']) {
      expect(setChord(s, 0, 0, v).measures[0].chords).toEqual([{ tick: 8, name: 'G' }]);
    }
  });

  it('returns the same song when nothing changes', () => {
    const s = makeSong([measure('m0', { chords: [{ tick: 0, name: 'C' }] })]);
    expect(setChord(s, 0, 0, 'C')).toBe(s);
    expect(setChord(s, 0, 0, ' C ')).toBe(s);
    expect(setChord(s, 0, 4, null)).toBe(s);
    expect(setChord(s, 0, 4, '')).toBe(s);
  });
});

describe('setSection', () => {
  it('sets a trimmed section name', () => {
    const s = makeSong(2);
    const n = setSection(s, 1, ' サビ ');
    expect(n.measures[1].section).toBe('サビ');
    expectOthersShared(s, n, [1]);
  });

  it('clearing removes the key entirely', () => {
    const s = makeSong([measure('m0', { section: 'イントロ' })]);
    for (const v of [null, '', '  ']) {
      const m = setSection(s, 0, v).measures[0];
      expect('section' in m).toBe(false);
      expect(m.id).toBe('m0');
    }
  });

  it('returns the same song when nothing changes', () => {
    const s = makeSong([measure('m0', { section: 'イントロ' }), measure('m1')]);
    expect(setSection(s, 0, 'イントロ')).toBe(s);
    expect(setSection(s, 0, ' イントロ ')).toBe(s);
    expect(setSection(s, 1, null)).toBe(s);
    expect(setSection(s, 1, '')).toBe(s);
  });
});

// ---------- countOffGrid / setDivision ----------

describe('countOffGrid', () => {
  const m = measure('m0', {
    division: 16,
    events: [notes(0, { 0: 1 }), notes(2, { 0: 1 }), notes(4, { 0: 1 }), rest(6), notes(8, { 0: 1 }), notes(12, { 0: 1 }), notes(15, { 0: 1 })],
  });

  it.each([
    [16, 0],
    [8, 1],
    [4, 3],
    [2, 5],
    [1, 6],
  ])('4/4 division %i -> %i off-grid events (rests included)', (div, expected) => {
    expect(countOffGrid(m, '4/4', div)).toBe(expected);
  });

  it('works for 3/4', () => {
    const m34 = measure('x', { division: 12, events: [0, 2, 4, 6, 10].map((t) => notes(t, { 0: 1 })) });
    expect(countOffGrid(m34, '3/4', 3)).toBe(3);
    expect(countOffGrid(m34, '3/4', 6)).toBe(0);
  });

  it('returns 0 for an empty measure', () => {
    expect(countOffGrid(measure('e'), '4/4', 1)).toBe(0);
  });
});

describe('setDivision', () => {
  const base = () =>
    makeSong([
      measure('m0', {
        division: 16,
        chords: [{ tick: 2, name: 'G' }],
        events: [notes(0, { 0: 1 }), notes(2, { 0: 1 }), notes(4, { 0: 1 }), rest(6), notes(8, { 0: 1 }), notes(15, { 0: 1 })],
      }),
      measure('m1'),
    ]);

  it('drops events that fall off the new grid (count = countOffGrid)', () => {
    const s = base();
    const expectedDrop = countOffGrid(s.measures[0], '4/4', 4);
    const n = setDivision(s, 0, 4);
    expect(n.measures[0].division).toBe(4);
    expect(ticks(n.measures[0])).toEqual([0, 4, 8]);
    expect(s.measures[0].events.length - n.measures[0].events.length).toBe(expectedDrop);
    expectOthersShared(s, n, [0]);
  });

  it('keeps chords untouched', () => {
    const s = base();
    expect(setDivision(s, 0, 4).measures[0].chords).toBe(s.measures[0].chords);
  });

  it('keeps all events when refining the grid', () => {
    const s = makeSong([measure('m0', { division: 4, events: [notes(0, { 0: 1 }), notes(8, { 0: 1 })] })]);
    expect(ticks(setDivision(s, 0, 16).measures[0])).toEqual([0, 8]);
  });

  it('returns the same song for same or invalid division, or bad index', () => {
    const s = base();
    expect(setDivision(s, 0, 16)).toBe(s);
    expect(setDivision(s, 0, 3)).toBe(s); // not valid in 4/4
    expect(setDivision(s, 0, 12)).toBe(s);
    expect(setDivision(s, 9, 4)).toBe(s);
  });

  it('validates against the song time signature (3/4)', () => {
    const s = makeSong([measure('m0', { division: 12, events: [0, 2, 4, 8].map((t) => notes(t, { 0: 1 })) })], {
      timeSig: '3/4',
      defaultDivision: 3,
    });
    expect(setDivision(s, 0, 4)).toBe(s);
    expect(ticks(setDivision(s, 0, 3).measures[0])).toEqual([0, 4, 8]);
  });
});

// ---------- insert / append ----------

describe('insertMeasures / insertEmptyMeasures / appendMeasures', () => {
  it('inserts the given measures at the index, sharing the rest', () => {
    const s = makeSong(3);
    const a = measure('a');
    const b = measure('b');
    const n = insertMeasures(s, 1, [a, b]);
    expect(ids(n)).toEqual(['m0', 'a', 'b', 'm1', 'm2']);
    expect(n.measures[1]).toBe(a);
    expect(n.measures[0]).toBe(s.measures[0]);
    expect(n.measures[3]).toBe(s.measures[1]);
    expect(n.syncPoints).toBe(s.syncPoints);
    expect(ids(s)).toEqual(['m0', 'm1', 'm2']);
  });

  it('clamps the index', () => {
    const s = makeSong(2);
    expect(ids(insertMeasures(s, -5, [measure('a')]))).toEqual(['a', 'm0', 'm1']);
    expect(ids(insertMeasures(s, 99, [measure('a')]))).toEqual(['m0', 'm1', 'a']);
  });

  it('returns the same song for an empty insert', () => {
    const s = makeSong(2);
    expect(insertMeasures(s, 0, [])).toBe(s);
    expect(insertEmptyMeasures(s, 0, 0)).toBe(s);
    expect(appendMeasures(s, 0)).toBe(s);
  });

  it('insertEmptyMeasures creates empty measures with the default division and fresh ids', () => {
    const s = makeSong(2, { defaultDivision: 8 });
    const n = insertEmptyMeasures(s, 1, 2);
    expect(n.measures).toHaveLength(4);
    const added = [n.measures[1], n.measures[2]];
    for (const m of added) {
      expect(m).toMatchObject({ division: 8, chords: [], events: [] });
      expect(['m0', 'm1']).not.toContain(m.id);
    }
    expect(added[0].id).not.toBe(added[1].id);
  });

  it('appendMeasures adds at the end', () => {
    const s = makeSong(2);
    const n = appendMeasures(s, 3);
    expect(n.measures).toHaveLength(5);
    expect(ids(n).slice(0, 2)).toEqual(['m0', 'm1']);
    expect(n.measures[0]).toBe(s.measures[0]);
  });
});

// ---------- deleteMeasures ----------

describe('deleteMeasures', () => {
  // 4/4 @ 120 BPM => 1 bar = 2 s
  const eight = (syncPoints: SyncPoint[], over: Partial<Song> = {}) => makeSong(8, { syncPoints, ...over });

  it('removes an inclusive range and shares surviving measures', () => {
    const s = eight([{ measureId: 'm0', timeSec: 0 }]);
    const n = deleteMeasures(s, 2, 4);
    expect(ids(n)).toEqual(['m0', 'm1', 'm5', 'm6', 'm7']);
    expect(n.measures[2]).toBe(s.measures[5]);
    expect(ids(s)).toHaveLength(8);
  });

  it('accepts reversed bounds', () => {
    const s = eight([{ measureId: 'm0', timeSec: 0 }]);
    expect(ids(deleteMeasures(s, 4, 2))).toEqual(ids(deleteMeasures(s, 2, 4)));
  });

  it('clamps the range to existing measures', () => {
    const s = eight([{ measureId: 'm0', timeSec: 0 }]);
    expect(ids(deleteMeasures(s, -2, 1))).toEqual(['m2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    expect(ids(deleteMeasures(s, 6, 100))).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
  });

  it('returns the same song for a range completely outside', () => {
    const s = eight([{ measureId: 'm0', timeSec: 0 }]);
    expect(deleteMeasures(s, 10, 12)).toBe(s);
    expect(deleteMeasures(s, -3, -1)).toBe(s);
  });

  it('keeps at least one (fresh) measure when everything is deleted', () => {
    const s = eight([{ measureId: 'm3', timeSec: 7 }], { defaultDivision: 8 });
    for (const n of [deleteMeasures(s, 0, 7), deleteMeasures(s, 0, 100)]) {
      expect(n.measures).toHaveLength(1);
      expect(n.measures[0]).toMatchObject({ division: 8, chords: [], events: [] });
      expect(ids(s)).not.toContain(n.measures[0].id);
      expect(n.syncPoints).toEqual([{ measureId: n.measures[0].id, timeSec: 0 }]);
    }
    const one = makeSong(1);
    const n1 = deleteMeasures(one, 0, 0);
    expect(n1.measures).toHaveLength(1);
    expect(n1.measures[0].id).not.toBe('m0');
  });

  it('moves a sync point on a deleted measure to the first survivor after the range', () => {
    const s = eight([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm3', timeSec: 10 },
    ]);
    const n = deleteMeasures(s, 2, 4);
    // m3 -> m5 is 2 bars => +4 s
    expect(bySyncOrder(n)).toEqual([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm5', timeSec: 14 },
    ]);
  });

  it('uses the deleted bars own tempo when moving (and carries the tempo to the survivor)', () => {
    const s = makeSong(
      Array.from({ length: 8 }, (_, i) => measure(`m${i}`, i === 3 ? { bpm: 60 } : {})),
      {
        syncPoints: [
          { measureId: 'm0', timeSec: 0 },
          { measureId: 'm3', timeSec: 10 },
        ],
      },
    );
    const n = deleteMeasures(s, 3, 4);
    // 2 bars at 60 BPM = 8 s
    expect(n.syncPoints.find((p) => p.measureId === 'm5')).toEqual({ measureId: 'm5', timeSec: 18 });
    expect(n.measures.find((m) => m.id === 'm5')?.bpm).toBe(60);
  });

  it('uses the time signature bar length (3/4)', () => {
    const s = eight([{ measureId: 'm2', timeSec: 3 }], { timeSig: '3/4', defaultDivision: 3 });
    // m2 -> m4 is 2 bars of 1.5 s
    expect(deleteMeasures(s, 2, 3).syncPoints).toEqual([{ measureId: 'm4', timeSec: 6 }]);
  });

  it('moves the first-measure point when deleting from the start', () => {
    const s = eight([{ measureId: 'm0', timeSec: 0.5 }]);
    expect(deleteMeasures(s, 0, 1).syncPoints).toEqual([{ measureId: 'm2', timeSec: 4.5 }]);
  });

  it('keeps points before and after the range unchanged (same objects)', () => {
    const p0 = { measureId: 'm1', timeSec: 2.2 };
    const p7 = { measureId: 'm7', timeSec: 15.3 };
    const s = eight([p0, p7]);
    const n = deleteMeasures(s, 3, 5);
    expect(n.syncPoints).toHaveLength(2);
    expect(n.syncPoints).toContain(s.syncPoints[0]);
    expect(n.syncPoints).toContain(s.syncPoints[1]);
  });

  it('does not overwrite a sync point the survivor already has', () => {
    const s = eight([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm3', timeSec: 10 },
      { measureId: 'm5', timeSec: 99 },
    ]);
    const n = deleteMeasures(s, 2, 4);
    expect(bySyncOrder(n)).toEqual([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm5', timeSec: 99 },
    ]);
  });

  it('drops points in the range when deleting to the end', () => {
    const s = eight([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm6', timeSec: 12 },
    ]);
    expect(deleteMeasures(s, 5, 7).syncPoints).toEqual([{ measureId: 'm0', timeSec: 0 }]);
  });

  it('falls back to a 0 s point on the first measure when no point remains', () => {
    const s = eight([{ measureId: 'm6', timeSec: 12 }]);
    const n = deleteMeasures(s, 5, 7);
    expect(n.syncPoints).toEqual([{ measureId: 'm0', timeSec: 0 }]);
  });

  it('every resulting sync point refers to an existing measure', () => {
    const s = eight([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm2', timeSec: 4 },
      { measureId: 'm6', timeSec: 12 },
    ]);
    for (const [a, b] of [
      [0, 0],
      [1, 3],
      [2, 6],
      [5, 7],
      [0, 6],
    ]) {
      const n = deleteMeasures(s, a, b);
      const alive = new Set(ids(n));
      expect(n.syncPoints.length).toBeGreaterThan(0);
      for (const p of n.syncPoints) expect(alive.has(p.measureId)).toBe(true);
    }
  });

  // Several sync points inside the deleted range: the survivor's head time is governed by the
  // nearest preceding point (m4 @ 8.5 s -> m5 = 10.5 s). The code moves the FIRST point in array
  // order (m2 @ 4 s + 3 bars = 10 s), so the time of the following measures shifts.
  it('with several points in the range, keeps the survivor time from the closest one', () => {
    const s = eight([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm2', timeSec: 4 },
      { measureId: 'm4', timeSec: 8.5 },
    ]);
    const moved = deleteMeasures(s, 2, 4).syncPoints.find((p) => p.measureId === 'm5');
    expect(moved?.timeSec).toBe(10.5);
  });
});

// ---------- deleteMeasures: tempo changes ----------

describe('deleteMeasures with tempo changes', () => {
  const p0: SyncPoint = { measureId: 'm0', timeSec: 0 };
  const byId = (s: Song, id: string) => s.measures.find((m) => m.id === id);
  const pointOn = (s: Song, id: string) => s.syncPoints.find((p) => p.measureId === id);

  it('moves a sync point by the actual length of the deleted bars across a tempo change', () => {
    // 4/4: bars 0-1 @120 (2 s), bar 2 marked 60 (4 s), bar 3 still 60 (4 s); point on bar 2 @ 10 s
    const s = songWithTempo(6, { 2: 60 }, [p0, { measureId: 'm2', timeSec: 10 }]);
    const n = deleteMeasures(s, 2, 3);
    expect(ids(n)).toEqual(['m0', 'm1', 'm4', 'm5']);
    // 10 + 4 + 4
    expect(bySyncOrder(n)).toEqual([p0, { measureId: 'm4', timeSec: 18 }]);
    // and the survivor keeps playing at 60
    expect(byId(n, 'm4')?.bpm).toBe(60);
  });

  it('sums the bars after the moved point when the tempo changes inside the range', () => {
    // point on bar 2 (120, 2 s) @ 10 s, bar 3 marked 60 (4 s) → bar 4 = 10 + 2 + 4
    const s = songWithTempo(6, { 3: 60 }, [p0, { measureId: 'm2', timeSec: 10 }]);
    expect(pointOn(deleteMeasures(s, 2, 3), 'm4')?.timeSec).toBe(16);
  });

  it('with several points in the range, sums from the closest one with per-bar tempo', () => {
    // m2 @ 4 s, m3 (marked 60) @ 9 s → m5 = 9 + 4 (m3) + 4 (m4) = 17
    const s = songWithTempo(8, { 3: 60 }, [p0, { measureId: 'm2', timeSec: 4 }, { measureId: 'm3', timeSec: 9 }]);
    expect(pointOn(deleteMeasures(s, 2, 4), 'm5')?.timeSec).toBe(17);
  });

  it('3/4: a moved point uses the 3/4 bar length at the marked tempo', () => {
    // bar 1 marked 60 → 3 s per bar; point on bar 1 @ 2 s; delete 1..2 → bar 3 = 2 + 3 + 3
    const s = songWithTempo(5, { 1: 60 }, [{ measureId: 'm1', timeSec: 2 }], { timeSig: '3/4', defaultDivision: 3 });
    expect(deleteMeasures(s, 1, 2).syncPoints).toEqual([{ measureId: 'm3', timeSec: 8 }]);
  });

  it('the survivor keeps the video time it had before the delete (syncMap agrees before and after)', () => {
    const s = songWithTempo(10, { 3: 60, 5: 90, 7: 133.33 }, [p0, { measureId: 'm2', timeSec: 10 }]);
    const before = buildSyncMap(s);
    for (let e = 2; e <= 8; e++) {
      const n = deleteMeasures(s, 2, e);
      expect(pointOn(n, `m${e + 1}`)?.timeSec, `delete 2..${e}`).toBeCloseTo(before.barStart[e + 1], 9);
      const after = buildSyncMap(n);
      n.measures.forEach((m, k) => {
        const orig = Number(m.id.slice(1));
        expect(after.barStart[k], `delete 2..${e}: ${m.id}`).toBeCloseTo(before.barStart[orig], 9);
        expect(after.barDur[k], `delete 2..${e}: ${m.id}`).toBeCloseTo(before.barDur[orig], 12);
      });
    }
  });

  it('keeps an existing point on the survivor, and still carries the tempo', () => {
    const s = songWithTempo(6, { 2: 60 }, [p0, { measureId: 'm2', timeSec: 10 }, { measureId: 'm4', timeSec: 30 }]);
    const n = deleteMeasures(s, 2, 3);
    expect(bySyncOrder(n)).toEqual([p0, { measureId: 'm4', timeSec: 30 }]);
    expect(byId(n, 'm4')?.bpm).toBe(60);
  });

  it('carries the tempo to the survivor when the range ends in a different tempo (no sync point needed)', () => {
    const s = songWithTempo(6, { 2: 60 });
    const n = deleteMeasures(s, 1, 2);
    expect(ids(n)).toEqual(['m0', 'm3', 'm4', 'm5']);
    expect(byId(n, 'm3')?.bpm).toBe(60);
    expect(tempoList(n)).toEqual([120, 60, 60, 60]);
    expect(n.syncPoints).toEqual([p0]);
  });

  it('carries the tempo in effect at the END of the range', () => {
    const s = songWithTempo(6, { 1: 60, 2: 90 });
    const n = deleteMeasures(s, 1, 2);
    expect(byId(n, 'm3')?.bpm).toBe(90);
    expect(tempoList(n)).toEqual([120, 90, 90, 90]);
  });

  it('carries the tempo when deleting from the start (tempo before the range = song bpm)', () => {
    const s = songWithTempo(5, { 1: 60 });
    const n = deleteMeasures(s, 0, 1);
    expect(n.measures[0].id).toBe('m2');
    // 1小節目になった小節のテンポは「曲の最初の BPM」に移る
    expect(n.measures[0].bpm).toBeUndefined();
    expect(n.bpm).toBe(60);
    expect(tempoList(n)).toEqual([60, 60, 60]);
  });

  it('the carried survivor is a new object with its content kept; the input is untouched', () => {
    const s = makeSong([
      measure('m0'),
      measure('m1', { bpm: 60 }),
      measure('m2', { section: 'B', chords: [{ tick: 0, name: 'C' }], events: [notes(0, { 0: 1 })] }),
    ]);
    const n = deleteMeasures(s, 1, 1);
    expect(n.measures[1]).toEqual({ ...s.measures[2], bpm: 60 });
    expect(n.measures[1]).not.toBe(s.measures[2]);
    expect(n.measures[0]).toBe(s.measures[0]);
    expect('bpm' in s.measures[2]).toBe(false);
  });

  it('no carry when the survivor already has its own tempo mark', () => {
    const s = songWithTempo(6, { 2: 60, 4: 90 });
    const n = deleteMeasures(s, 2, 3);
    expect(n.measures[2]).toBe(s.measures[4]);
    expect(n.measures[2].bpm).toBe(90);
    expect(tempoList(n)).toEqual([120, 120, 90, 90]);
  });

  it('no carry when the tempo at the end of the range equals the tempo before it', () => {
    // the range goes to 60 and back to 120
    const s = songWithTempo(6, { 2: 60, 3: 120 });
    const n = deleteMeasures(s, 2, 3);
    expect(n.measures[2]).toBe(s.measures[4]);
    expect('bpm' in n.measures[2]).toBe(false);
    expect(tempoList(n)).toEqual([120, 120, 120, 120]);
  });

  it('no carry when the range contains no tempo change', () => {
    const s = songWithTempo(6, { 1: 60 });
    const n = deleteMeasures(s, 2, 3);
    expect(n.measures[2]).toBe(s.measures[4]);
    expect(tempoList(n)).toEqual([120, 60, 60, 60]);
  });

  it('deleting to the end drops the marks in the range and leaves the earlier bars alone', () => {
    const s = songWithTempo(5, { 1: 60, 3: 90 });
    const n = deleteMeasures(s, 3, 4);
    expect(tempoList(n)).toEqual([120, 60, 60]);
    n.measures.forEach((m, i) => expect(m).toBe(s.measures[i]));
  });

  it('for any range, every surviving bar keeps its tempo and length', () => {
    const s = songWithTempo(8, { 1: 60, 3: 90, 4: 90, 6: 120 });
    const tempos = tempoList(s);
    const durs = barDurations(s);
    const keep = <T>(a: T[], from: number, to: number) => a.filter((_, i) => i < from || i > to);
    for (let a = 0; a < 8; a++) {
      for (let b = a; b < 8; b++) {
        if (a === 0 && b === 7) continue; // everything deleted → one fresh measure
        const n = deleteMeasures(s, a, b);
        expect(tempoList(n), `delete ${a}..${b}`).toEqual(keep(tempos, a, b));
        expect(barDurations(n), `delete ${a}..${b}`).toEqual(keep(durs, a, b));
      }
    }
  });
});

// ---------- setMeasureTempo ----------

describe('setMeasureTempo', () => {
  it('sets a tempo change from that bar on, sharing the other measures', () => {
    const s = makeSong(4);
    const n = setMeasureTempo(s, 2, 90);
    expect(n).not.toBe(s);
    expect(n.measures[2]).toEqual({ ...s.measures[2], bpm: 90 });
    expectOthersShared(s, n, [2]);
    expect(n.syncPoints).toBe(s.syncPoints);
    expect(tempoList(n)).toEqual([120, 120, 90, 90]);
    expect('bpm' in s.measures[2]).toBe(false);
  });

  it('replaces an existing mark', () => {
    const s = songWithTempo(4, { 2: 90 });
    const n = setMeasureTempo(s, 2, 100);
    expect(n.measures[2].bpm).toBe(100);
    expect(tempoList(n)).toEqual([120, 120, 100, 100]);
  });

  it('a mark on bar 0 that differs from the song bpm is kept', () => {
    const n = setMeasureTempo(makeSong(3), 0, 80);
    expect(n.measures[0].bpm).toBe(80);
    expect(n.bpm).toBe(120);
    expect(tempoList(n)).toEqual([80, 80, 80]);
  });

  it('null clears the mark (the key is removed) and the bars fall back to the previous tempo', () => {
    const s = songWithTempo(4, { 1: 60, 2: 90 });
    const n = setMeasureTempo(s, 2, null);
    expect('bpm' in n.measures[2]).toBe(false);
    expect(n.measures[2]).toEqual(measure('m2'));
    expectOthersShared(s, n, [2]);
    expect(tempoList(n)).toEqual([120, 60, 60, 60]);
  });

  it('a value equal to the tempo in effect before the bar clears the mark', () => {
    // tempo before bar 3 = 60 (from bar 1)
    const s = songWithTempo(5, { 1: 60, 3: 90 });
    const n = setMeasureTempo(s, 3, 60);
    expect('bpm' in n.measures[3]).toBe(false);
    expect(tempoList(n)).toEqual([120, 60, 60, 60, 60]);
    // for bar 0 "before" is the song bpm
    const z = setMeasureTempo(songWithTempo(2, { 0: 80 }), 0, 120);
    expect('bpm' in z.measures[0]).toBe(false);
    expect(tempoList(z)).toEqual([120, 120]);
  });

  it('a value equal to the previous tempo on a bar without a mark returns the same song', () => {
    const s = songWithTempo(5, { 1: 60 });
    expect(setMeasureTempo(s, 3, 60)).toBe(s);
    expect(setMeasureTempo(s, 0, 120)).toBe(s);
  });

  it('rounds to 0.01 BPM', () => {
    const s = makeSong(3);
    expect(setMeasureTempo(s, 1, 100.456).measures[1].bpm).toBe(100.46);
    expect(setMeasureTempo(s, 1, 89.999).measures[1].bpm).toBe(90);
    expect(setMeasureTempo(s, 1, 97.3).measures[1].bpm).toBe(97.3);
  });

  it('a value that rounds to the previous tempo counts as equal (no mark)', () => {
    const s = makeSong(3);
    expect(setMeasureTempo(s, 1, 120.004)).toBe(s);
    const marked = songWithTempo(3, { 1: 60 });
    expect('bpm' in setMeasureTempo(marked, 1, 119.996).measures[1]).toBe(false);
  });

  it('caps at 999 BPM', () => {
    const s = makeSong(3);
    expect(setMeasureTempo(s, 1, 1500).measures[1].bpm).toBe(999);
    expect(setMeasureTempo(s, 1, 999.999).measures[1].bpm).toBe(999);
    const capped = songWithTempo(3, { 1: 999 });
    expect(setMeasureTempo(capped, 1, 5000)).toBe(capped);
  });

  it('returns the same song when nothing changes', () => {
    const s = songWithTempo(4, { 2: 90 });
    expect(setMeasureTempo(s, 2, 90)).toBe(s);
    expect(setMeasureTempo(s, 2, 90.001)).toBe(s); // rounds to 90
    expect(setMeasureTempo(s, 1, null)).toBe(s); // no mark to clear
    expect(setMeasureTempo(s, 3, null)).toBe(s);
    expect(setMeasureTempo(s, 3, 90)).toBe(s); // equals the tempo before bar 3
  });

  it('returns the same song for an invalid measure index', () => {
    const s = songWithTempo(4, { 2: 90 });
    for (const mi of [-1, 4, 99, 1.5]) expect(setMeasureTempo(s, mi, 60), `mi ${mi}`).toBe(s);
  });

  it('invalid tempo values (NaN, ±Infinity, 0, negative) clear the mark, or change nothing', () => {
    for (const v of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -10]) {
      const marked = songWithTempo(4, { 2: 90 });
      const n = setMeasureTempo(marked, 2, v);
      expect('bpm' in n.measures[2], String(v)).toBe(false);
      expect(tempoList(n), String(v)).toEqual([120, 120, 120, 120]);
      const plain = makeSong(4);
      expect(setMeasureTempo(plain, 2, v), String(v)).toBe(plain);
    }
  });

  it('does not touch later marks; they still apply from their own bar', () => {
    const s = songWithTempo(5, { 3: 90 });
    const n = setMeasureTempo(s, 1, 60);
    expect(n.measures[3]).toBe(s.measures[3]);
    expect(tempoList(n)).toEqual([120, 60, 60, 90, 90]);
  });

  it('keeps the other measure fields; set then clear restores the measure', () => {
    const s = makeSong([
      measure('m0'),
      measure('m1', { section: 'サビ', chords: [{ tick: 0, name: 'C' }], events: [notes(0, { 0: 1 })] }),
    ]);
    const n = deepFreeze(setMeasureTempo(s, 1, 60));
    expect(n.measures[1]).toEqual({ ...s.measures[1], bpm: 60 });
    expect(setMeasureTempo(n, 1, null).measures[1]).toEqual(s.measures[1]);
  });

  // 不具合: 0 より大きいが 0.005 未満の値は roundBpm で 0 になり、そのまま bpm: 0 の印として保存される
  // （小節の長さが Infinity になり、書き出した JSON は validate の positive() で読み込めない）。
  // UI（setMeasureTempoAt）は 20〜400 に制限しているので画面からは起きないが、関数の「不正な値は取り消し」に反する。
  it('a tiny positive tempo that rounds to 0 is not stored as a 0 BPM mark', () => {
    const n = setMeasureTempo(makeSong(3), 1, 0.004);
    const bpm = n.measures[1].bpm;
    expect(bpm === undefined || bpm > 0).toBe(true);
  });
});

// ---------- duplicate / paste ----------

describe('duplicateRange', () => {
  const src = () =>
    makeSong([
      measure('m0'),
      measure('m1', { section: 'A', chords: [{ tick: 0, name: 'C' }], events: [notes(0, { 0: 1 })] }),
      measure('m2', { division: 8, events: [rest(2)] }),
      measure('m3'),
    ]);

  it('inserts deep copies with new ids right after the range', () => {
    const s = src();
    const n = duplicateRange(s, 1, 2);
    expect(n.measures).toHaveLength(6);
    expect(ids(n).slice(0, 3)).toEqual(['m0', 'm1', 'm2']);
    expect(n.measures[5]).toBe(s.measures[3]);
    for (const [copy, orig] of [
      [n.measures[3], s.measures[1]],
      [n.measures[4], s.measures[2]],
    ]) {
      expect(copy.id).not.toBe(orig.id);
      expect({ ...copy, id: orig.id }).toEqual(orig);
      expect(copy.events).not.toBe(orig.events);
    }
    expect(new Set(ids(n)).size).toBe(6);
    expect(n.syncPoints).toBe(s.syncPoints);
  });

  it('accepts reversed bounds', () => {
    const s = src();
    expect(duplicateRange(s, 2, 1).measures.map((m) => m.division)).toEqual(
      duplicateRange(s, 1, 2).measures.map((m) => m.division),
    );
  });

  it('returns the same song for an empty range', () => {
    const s = src();
    expect(duplicateRange(s, 10, 12)).toBe(s);
  });
});

describe('pasteOverwrite', () => {
  const clip = (): Measure[] =>
    deepFreeze([
      measure('c0', { division: 8, chords: [{ tick: 0, name: 'Am' }], events: [notes(2, { 1: 1 })] }),
      measure('c1', { section: 'サビ', events: [rest(0)] }),
    ]);

  it('overwrites content but keeps destination ids', () => {
    const s = makeSong(4);
    const c = clip();
    const n = pasteOverwrite(s, 1, c);
    expect(ids(n)).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(n.measures[1]).toEqual({ ...c[0], id: 'm1' });
    expect(n.measures[2]).toEqual({ ...c[1], id: 'm2' });
    expectOthersShared(s, n, [1, 2]);
    expect(n.measures[1].events).not.toBe(c[0].events);
  });

  it('appends measures with fresh ids when the clip runs past the end', () => {
    const s = makeSong(4);
    const c = clip();
    const n = pasteOverwrite(s, 3, c);
    expect(n.measures).toHaveLength(5);
    expect(n.measures[3].id).toBe('m3');
    expect(n.measures[4].id).not.toBe('c1');
    expect(ids(s)).not.toContain(n.measures[4].id);
    expect({ ...n.measures[4], id: 'c1' }).toEqual(c[1]);
  });

  it('returns the same song for an empty clip', () => {
    const s = makeSong(2);
    expect(pasteOverwrite(s, 0, [])).toBe(s);
  });
});

describe('pasteInsert', () => {
  it('inserts copies with new ids', () => {
    const s = makeSong(2);
    const c = deepFreeze([measure('c0', { events: [notes(0, { 0: 3 })] })]);
    const n = pasteInsert(s, 1, c);
    expect(n.measures).toHaveLength(3);
    expect(n.measures[1].id).not.toBe('c0');
    expect({ ...n.measures[1], id: 'c0' }).toEqual(c[0]);
    expect(n.measures[1].events).not.toBe(c[0].events);
    expect(n.measures[0]).toBe(s.measures[0]);
    expect(n.measures[2]).toBe(s.measures[1]);
  });

  it('pasting the same clip twice yields distinct ids', () => {
    const s = makeSong(1);
    const c = deepFreeze([measure('c0')]);
    const n = pasteInsert(pasteInsert(s, 1, c), 1, c);
    expect(new Set(ids(n)).size).toBe(3);
  });
});

// ---------- updateInfo ----------

describe('updateInfo', () => {
  it('applies the patch and shares measures', () => {
    const s = makeSong(2);
    const yt = { url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' };
    const n = updateInfo(s, { title: 'New', artist: 'Who', bpm: 90, youtube: yt });
    expect(n).toMatchObject({ title: 'New', artist: 'Who', bpm: 90, youtube: yt });
    expect(n.measures).toBe(s.measures);
    expect(s.title).toBe('t');
  });

  it('accepts a valid default division and rejects an invalid one', () => {
    const s = makeSong(1);
    expect(updateInfo(s, { defaultDivision: 8 }).defaultDivision).toBe(8);
    expect(updateInfo(s, { defaultDivision: 3 }).defaultDivision).toBe(4);
    expect(updateInfo(s, { title: 'x', defaultDivision: 12 })).toMatchObject({ title: 'x', defaultDivision: 4 });
  });

  // ops.ts header: "変更が無ければ同じオブジェクトを返す" — updateInfo always spreads a new object.
  it('returns the same song when the patch changes nothing', () => {
    const s = makeSong(1);
    expect(updateInfo(s, { title: s.title, bpm: s.bpm })).toBe(s);
  });
});

// ---------- changeTimeSig ----------

describe('changeTimeSig', () => {
  const ev = (...ts: number[]) => ts.map((t) => notes(t, { 0: 1 }));

  it('returns the same song and 0 dropped for the same signature', () => {
    const s = makeSong(2);
    const r = changeTimeSig(s, '4/4');
    expect(r.song).toBe(s);
    expect(r.dropped).toBe(0);
  });

  it('4/4 -> 3/4 maps divisions and drops events/chords past the bar', () => {
    const s = makeSong([
      measure('m0', { division: 4, events: ev(0, 4, 8, 12), chords: [{ tick: 0, name: 'C' }, { tick: 12, name: 'G' }] }),
      measure('m1', { division: 16, events: ev(0, 11, 13, 15) }),
      measure('m2', { division: 8, events: ev(2, 6, 10, 14) }),
      measure('m3', { division: 2, events: ev(0, 8) }),
    ]);
    const { song, dropped } = changeTimeSig(s, '3/4');
    expect(song.timeSig).toBe('3/4');
    expect(song.defaultDivision).toBe(3);
    expect(song.measures.map((m) => m.division)).toEqual([3, 12, 6, 3]);
    expect(ticks(song.measures[0])).toEqual([0, 4, 8]);
    expect(song.measures[0].chords).toEqual([{ tick: 0, name: 'C' }]);
    expect(ticks(song.measures[1])).toEqual([0, 11]);
    expect(ticks(song.measures[2])).toEqual([2, 6, 10]);
    expect(ticks(song.measures[3])).toEqual([0, 8]);
    // m0: 1 event + 1 chord, m1: 2 events, m2: 1 event
    expect(dropped).toBe(5);
    expect(ids(song)).toEqual(ids(s));
    expect(song.syncPoints).toBe(s.syncPoints);
  });

  it('4/4 -> 6/8', () => {
    const s = makeSong([
      measure('m0', { division: 4, events: ev(0, 4, 8, 12) }),
      measure('m1', { division: 2, events: ev(0, 8) }),
    ]);
    const { song, dropped } = changeTimeSig(s, '6/8');
    expect(song.defaultDivision).toBe(6);
    expect(song.measures.map((m) => m.division)).toEqual([6, 6]);
    expect(ticks(song.measures[0])).toEqual([0, 4, 8]);
    expect(ticks(song.measures[1])).toEqual([0, 8]);
    expect(dropped).toBe(1);
  });

  it('3/4 -> 6/8 keeps everything (same bar length)', () => {
    const s = makeSong(
      [
        measure('m0', { division: 3, events: ev(0, 4, 8), chords: [{ tick: 8, name: 'D' }] }),
        measure('m1', { division: 12, events: ev(1, 5, 11) }),
        measure('m2', { division: 1, events: ev(0) }),
      ],
      { timeSig: '3/4', defaultDivision: 3 },
    );
    const { song, dropped } = changeTimeSig(s, '6/8');
    expect(dropped).toBe(0);
    expect(song.timeSig).toBe('6/8');
    expect(song.defaultDivision).toBe(6);
    expect(song.measures.map((m) => m.division)).toEqual([6, 12, 1]);
    expect(song.measures.map(ticks)).toEqual([[0, 4, 8], [1, 5, 11], [0]]);
    expect(song.measures[0].chords).toEqual([{ tick: 8, name: 'D' }]);
  });

  it('3/4 -> 4/4 keeps everything (bar grows)', () => {
    const s = makeSong(
      [measure('m0', { division: 3, events: ev(0, 4, 8) }), measure('m1', { division: 6, events: ev(2, 10) })],
      { timeSig: '3/4', defaultDivision: 6 },
    );
    const { song, dropped } = changeTimeSig(s, '4/4');
    expect(dropped).toBe(0);
    expect(song.defaultDivision).toBe(8);
    expect(song.measures.map((m) => m.division)).toEqual([4, 8]);
  });

  it('6/8 -> 4/4 and 6/8 -> 3/4', () => {
    const s = makeSong([measure('m0', { division: 2, events: ev(0, 6) })], { timeSig: '6/8', defaultDivision: 2 });
    const a = changeTimeSig(s, '4/4');
    expect(a.dropped).toBe(0);
    expect(a.song.measures[0].division).toBe(8);
    expect(a.song.defaultDivision).toBe(8);
    expect(ticks(a.song.measures[0])).toEqual([0, 6]);
    const b = changeTimeSig(s, '3/4');
    expect(b.dropped).toBe(0);
    expect(b.song.measures[0].division).toBe(6);
    expect(ticks(b.song.measures[0])).toEqual([0, 6]);
  });

  it('round trip 4/4 -> 3/4 -> 4/4 loses only the dropped beat', () => {
    const s = makeSong([measure('m0', { division: 4, events: ev(0, 4, 8, 12) })]);
    const there = changeTimeSig(s, '3/4');
    const back = changeTimeSig(there.song, '4/4');
    expect(back.dropped).toBe(0);
    expect(back.song.measures[0].division).toBe(4);
    expect(ticks(back.song.measures[0])).toEqual([0, 4, 8]);
  });
});

// ---------- usedChordNames ----------

describe('usedChordNames', () => {
  it('lists unique chord names in order of appearance', () => {
    const s = makeSong([
      measure('m0', { chords: [{ tick: 0, name: 'C' }, { tick: 8, name: 'G' }] }),
      measure('m1', { chords: [{ tick: 0, name: 'Am' }, { tick: 8, name: 'C' }] }),
      measure('m2'),
      measure('m3', { chords: [{ tick: 4, name: 'F' }, { tick: 12, name: 'G' }] }),
    ]);
    expect(usedChordNames(s)).toEqual(['C', 'G', 'Am', 'F']);
  });

  it('returns [] when there are no chords', () => {
    expect(usedChordNames(makeSong(3))).toEqual([]);
  });
});

// ---------- general invariants ----------

describe('immutability (all inputs are deep-frozen)', () => {
  it('no op throws on a frozen song and the frozen input is unchanged', () => {
    const s = makeSong([
      measure('m0', { section: 'A', chords: [{ tick: 0, name: 'C' }], events: [notes(0, { 0: 1, 5: 3 }), rest(4)] }),
      measure('m1', { division: 16, bpm: 60, events: [notes(1, { 2: 2 })] }),
      measure('m2'),
    ]);
    const snapshot = structuredClone(s);
    const ts: TimeSig[] = ['3/4', '6/8'];
    expect(() => {
      setFret(s, 0, 0, 2, 7);
      clearCell(s, 0, 0, 0);
      clearCell(s, 0, 0, 5);
      clearColumn(s, 0, 0);
      toggleRest(s, 0, 4);
      toggleRest(s, 0, 0);
      setColumn(s, 0, 0, strs({ 1: 1 }));
      placeShape(s, 0, 8, { strings: strs({ 0: 3 }), chordName: 'G' });
      setChord(s, 0, 8, 'G');
      setChord(s, 0, 0, null);
      setSection(s, 0, 'B');
      setSection(s, 0, null);
      setDivision(s, 1, 4);
      insertEmptyMeasures(s, 1, 2);
      appendMeasures(s, 1);
      deleteMeasures(s, 0, 1); // carries m1's tempo (60) to m2
      deleteMeasures(s, 1, 1);
      setMeasureTempo(s, 1, 90);
      setMeasureTempo(s, 1, null);
      setMeasureTempo(s, 2, 75);
      setMeasureTempo(s, 0, 120);
      duplicateRange(s, 0, 1);
      pasteOverwrite(s, 1, [s.measures[0]]);
      pasteInsert(s, 1, [s.measures[0]]);
      updateInfo(s, { title: 'x', defaultDivision: 3 });
      for (const t of ts) changeTimeSig(s, t);
    }).not.toThrow();
    expect(s).toEqual(snapshot);
  });
});
