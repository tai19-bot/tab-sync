import { describe, expect, it } from 'vitest';
import { applyVoicingAt, eventAt, fillVoicings, removeVoicing, setVoicing, voicingFor } from './ops';
import type { Fret, Measure, Song, SongVoicing, StringCell, TabEvent } from './types';

// ---------- fixtures (same style as ops.test.ts) ----------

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

// strings[0] = string 1 (high E) ... strings[5] = string 6 (low E)
const G = strs({ 5: 3, 4: 2, 3: 0, 2: 0, 1: 3, 0: 3 }); // 320033
const G2 = strs({ 5: 3, 4: 2, 3: 0, 2: 0, 1: 0, 0: 3 }); // 320003
const D = strs({ 5: 'x', 4: 'x', 3: 0, 2: 2, 1: 3, 0: 2 }); // xx0232
const C = strs({ 5: 'x', 4: 3, 3: 2, 2: 0, 1: 1, 0: 0 }); // x32010
const Am = strs({ 5: 'x', 4: 0, 3: 2, 2: 2, 1: 1, 0: 0 }); // x02210

const v = (chordName: string, strings: StringCell[]): SongVoicing => ({ chordName, strings });

const stringsAt = (m: Measure, tick: number): StringCell[] | undefined => {
  const ev = eventAt(m, tick);
  return ev?.type === 'notes' ? ev.strings : undefined;
};

// ---------- voicingFor ----------

describe('voicingFor', () => {
  const s = makeSong(1, { voicings: [v('G', G), v('D', D)] });

  it('returns the registered strings for a chord name (trimmed)', () => {
    expect(voicingFor(s, 'G')).toEqual(G);
    expect(voicingFor(s, '  D ')).toEqual(D);
  });

  it('returns null for an unknown name or when the song has no voicings', () => {
    expect(voicingFor(s, 'Am')).toBeNull();
    expect(voicingFor(s, '')).toBeNull();
    expect(voicingFor(makeSong(1), 'G')).toBeNull();
  });
});

// ---------- setVoicing ----------

describe('setVoicing', () => {
  it('works when song.voicings is undefined, without touching the input', () => {
    const s = makeSong(2);
    expect(s.voicings).toBeUndefined();
    const n = setVoicing(s, 'G', G);
    expect(n.voicings).toEqual([v('G', G)]);
    expect(n.measures).toBe(s.measures);
    expect(s.voicings).toBeUndefined();
  });

  it('stores the chord name trimmed', () => {
    const n = setVoicing(makeSong(1), '  Am  ', Am);
    expect(n.voicings).toEqual([v('Am', Am)]);
    expect(voicingFor(n, 'Am')).toEqual(Am);
  });

  it('appends a new name at the end', () => {
    const s = makeSong(1, { voicings: [v('C', C), v('G', G)] });
    expect(setVoicing(s, 'D', D).voicings).toEqual([v('C', C), v('G', G), v('D', D)]);
  });

  it('upserts by trimmed name and keeps the order (other entries are shared)', () => {
    const s = makeSong(1, { voicings: [v('C', C), v('G', G), v('Am', Am)] });
    const n = setVoicing(s, ' G ', G2);
    expect(n).not.toBe(s);
    expect(n.voicings).toEqual([v('C', C), v('G', G2), v('Am', Am)]);
    expect(n.voicings?.[0]).toBe(s.voicings?.[0]);
    expect(n.voicings?.[2]).toBe(s.voicings?.[2]);
    expect(s.voicings?.[1].strings).toEqual(G);
  });

  it('returns the same song when the voicing is identical', () => {
    const s = makeSong(1, { voicings: [v('G', G), v('D', D)] });
    expect(setVoicing(s, 'G', [...G])).toBe(s);
    expect(setVoicing(s, ' G ', [...G])).toBe(s);
    expect(setVoicing(s, 'D', D)).toBe(s);
  });

  it('ignores an empty or blank chord name', () => {
    const s = makeSong(1, { voicings: [v('G', G)] });
    expect(setVoicing(s, '', C)).toBe(s);
    expect(setVoicing(s, '   ', C)).toBe(s);
    const bare = makeSong(1);
    expect(setVoicing(bare, '', C)).toBe(bare);
  });

  it('ignores all-null strings (does not register, does not delete an existing entry)', () => {
    const bare = makeSong(1);
    expect(setVoicing(bare, 'G', strs())).toBe(bare);
    const s = makeSong(1, { voicings: [v('G', G)] });
    expect(setVoicing(s, 'G', strs())).toBe(s);
  });

  it('accepts muted-only and fret-0 voicings (not all-null)', () => {
    const s = makeSong(1);
    expect(setVoicing(s, 'Xm', strs({ 0: 'x' })).voicings).toEqual([v('Xm', strs({ 0: 'x' }))]);
    expect(setVoicing(s, 'E5', strs({ 5: 0 })).voicings).toEqual([v('E5', strs({ 5: 0 }))]);
  });

  it('copies the strings (later mutation does not leak in) and truncates to 6', () => {
    const input: StringCell[] = [3, 3, 0, 0, 2, 3, 9];
    const n = setVoicing(makeSong(1), 'G', input);
    input[0] = 7;
    expect(n.voicings?.[0].strings).toEqual([3, 3, 0, 0, 2, 3]);
  });
});

// ---------- removeVoicing ----------

describe('removeVoicing', () => {
  it('removes the entry and keeps the order of the others', () => {
    const s = makeSong(1, { voicings: [v('C', C), v('G', G), v('Am', Am)] });
    const n = removeVoicing(s, 'G');
    expect(n.voicings).toEqual([v('C', C), v('Am', Am)]);
    expect(n.measures).toBe(s.measures);
    expect(s.voicings).toHaveLength(3);
  });

  it('removing the last entry leaves an empty list', () => {
    const s = makeSong(1, { voicings: [v('G', G)] });
    expect(removeVoicing(s, 'G').voicings).toEqual([]);
  });

  it('returns the same song when the name is not present', () => {
    const s = makeSong(1, { voicings: [v('C', C)] });
    expect(removeVoicing(s, 'G')).toBe(s);
    const bare = makeSong(1);
    expect(removeVoicing(bare, 'G')).toBe(bare);
  });
});

// ---------- applyVoicingAt ----------

describe('applyVoicingAt', () => {
  /**
   * m0 (div 4): G@0, D@8, Em@12 (no voicing), empty TAB
   * m1 (div 1): G@0, D@4 (off the 1-per-bar grid)
   * m2 (div 4): G@0 with notes already at 0
   * m3 (div 4): D@4 with a rest at 4
   */
  const base = () =>
    makeSong(
      [
        measure('m0', {
          chords: [
            { tick: 0, name: 'G' },
            { tick: 8, name: 'D' },
            { tick: 12, name: 'Em' },
          ],
        }),
        measure('m1', {
          division: 1,
          chords: [
            { tick: 0, name: 'G' },
            { tick: 4, name: 'D' },
          ],
        }),
        measure('m2', { chords: [{ tick: 0, name: 'G' }], events: [notes(0, { 0: 1 })] }),
        measure('m3', { chords: [{ tick: 4, name: 'D' }], events: [rest(4)] }),
      ],
      { voicings: [v('G', G), v('D', D)] },
    );

  it('fills the registered voicing at a chord position on an empty, on-grid column', () => {
    const s = base();
    const n = applyVoicingAt(s, 0, 0);
    expect(n.measures[0].events).toEqual([{ tick: 0, type: 'notes', strings: G }]);
    expect(n.measures[0].chords).toBe(s.measures[0].chords);
    expect(n.voicings).toBe(s.voicings);
    for (const i of [1, 2, 3]) expect(n.measures[i]).toBe(s.measures[i]);
    expect(s.measures[0].events).toEqual([]);
  });

  it('fills a chord that is not at the start of the measure', () => {
    const n = applyVoicingAt(base(), 0, 8);
    expect(n.measures[0].events).toEqual([{ tick: 8, type: 'notes', strings: D }]);
  });

  it('does nothing when there is no chord at exactly that tick (even if a chord is sounding)', () => {
    const s = base();
    expect(applyVoicingAt(s, 0, 4)).toBe(s);
    expect(applyVoicingAt(s, 0, 9)).toBe(s);
  });

  it('does nothing when the chord has no registered voicing', () => {
    const s = base();
    expect(applyVoicingAt(s, 0, 12)).toBe(s);
    const bare = makeSong([measure('m0', { chords: [{ tick: 0, name: 'G' }] })]);
    expect(applyVoicingAt(bare, 0, 0)).toBe(bare);
  });

  it('does nothing when the column already has notes', () => {
    const s = base();
    expect(applyVoicingAt(s, 2, 0)).toBe(s);
  });

  it('does nothing when the column has a rest', () => {
    const s = base();
    expect(applyVoicingAt(s, 3, 4)).toBe(s);
  });

  it('does nothing off the measure grid (chord at tick 4 in a division-1 measure)', () => {
    const s = base();
    expect(applyVoicingAt(s, 1, 4)).toBe(s);
    // on-grid position of the same measure still works
    expect(stringsAt(applyVoicingAt(s, 1, 0).measures[1], 0)).toEqual(G);
  });

  it('uses the song time signature for the grid (3/4 and 6/8)', () => {
    // 3/4, division 3 -> grid every 4 ticks
    const s34 = makeSong(
      [
        measure('m0', {
          division: 3,
          chords: [
            { tick: 2, name: 'G' },
            { tick: 4, name: 'D' },
          ],
        }),
      ],
      { timeSig: '3/4', defaultDivision: 3, voicings: [v('G', G), v('D', D)] },
    );
    expect(applyVoicingAt(s34, 0, 2)).toBe(s34);
    expect(stringsAt(applyVoicingAt(s34, 0, 4).measures[0], 4)).toEqual(D);
    // 6/8, division 2 -> grid every 6 ticks
    const s68 = makeSong(
      [
        measure('m0', {
          division: 2,
          chords: [
            { tick: 4, name: 'G' },
            { tick: 6, name: 'D' },
          ],
        }),
      ],
      { timeSig: '6/8', defaultDivision: 2, voicings: [v('G', G), v('D', D)] },
    );
    expect(applyVoicingAt(s68, 0, 4)).toBe(s68);
    expect(stringsAt(applyVoicingAt(s68, 0, 6).measures[0], 6)).toEqual(D);
  });

  it('keeps existing events sorted when filling between them', () => {
    const s = makeSong(
      [measure('m0', { chords: [{ tick: 4, name: 'G' }], events: [notes(0, { 5: 3 }), notes(8, { 0: 1 })] })],
      { voicings: [v('G', G)] },
    );
    const n = applyVoicingAt(s, 0, 4);
    expect(n.measures[0].events.map((e) => e.tick)).toEqual([0, 4, 8]);
    expect(n.measures[0].events[0]).toBe(s.measures[0].events[0]);
  });

  it('returns the same song for an out-of-range measure index', () => {
    const s = base();
    expect(applyVoicingAt(s, 4, 0)).toBe(s);
    expect(applyVoicingAt(s, -1, 0)).toBe(s);
  });
});

// ---------- fillVoicings ----------

describe('fillVoicings', () => {
  const base = () =>
    makeSong(
      [
        measure('m0', {
          chords: [
            { tick: 0, name: 'G' },
            { tick: 8, name: 'D' },
            { tick: 12, name: 'Em' }, // no voicing
          ],
        }),
        measure('m1', {
          division: 1,
          chords: [
            { tick: 0, name: 'G' },
            { tick: 4, name: 'D' }, // off-grid
          ],
        }),
        measure('m2', { chords: [{ tick: 0, name: 'G' }], events: [notes(0, { 0: 1 })] }), // occupied
        measure('m3', { chords: [{ tick: 4, name: 'D' }], events: [rest(4)] }), // rest
        measure('m4', { events: [notes(0, { 2: 2 })] }), // no chords
      ],
      { voicings: [v('G', G), v('D', D)] },
    );

  it('fills every eligible chord position and counts them', () => {
    const s = base();
    const { song, filled } = fillVoicings(s);
    expect(filled).toBe(3);
    expect(song.measures[0].events).toEqual([
      { tick: 0, type: 'notes', strings: G },
      { tick: 8, type: 'notes', strings: D },
    ]);
    expect(song.measures[1].events).toEqual([{ tick: 0, type: 'notes', strings: G }]);
  });

  it('leaves existing notes and rests untouched (unchanged measures keep their identity)', () => {
    const s = base();
    const { song } = fillVoicings(s);
    expect(song.measures[2]).toBe(s.measures[2]);
    expect(song.measures[2].events).toEqual([notes(0, { 0: 1 })]);
    expect(song.measures[3]).toBe(s.measures[3]);
    expect(song.measures[3].events).toEqual([rest(4)]);
    expect(song.measures[4]).toBe(s.measures[4]);
    expect(song.measures.map((m) => m.chords)).toEqual(s.measures.map((m) => m.chords));
    expect(song.voicings).toBe(s.voicings);
  });

  it('never mutates the (deep-frozen) input', () => {
    const s = base();
    expect(Object.isFrozen(s.measures[0].events)).toBe(true);
    const snapshot = structuredClone(s);
    expect(() => fillVoicings(s)).not.toThrow();
    expect(s).toEqual(snapshot);
  });

  it('returns the same song and 0 when there is nothing to fill', () => {
    const noVoicings = makeSong([measure('m0', { chords: [{ tick: 0, name: 'G' }] })]);
    expect(fillVoicings(noVoicings)).toEqual({ song: noVoicings, filled: 0 });
    expect(fillVoicings(noVoicings).song).toBe(noVoicings);
    const noChords = makeSong(3, { voicings: [v('G', G)] });
    expect(fillVoicings(noChords).song).toBe(noChords);
  });

  it('is idempotent: a second run fills nothing and returns the same object', () => {
    const once = deepFreeze(fillVoicings(base()).song);
    const twice = fillVoicings(once);
    expect(twice.filled).toBe(0);
    expect(twice.song).toBe(once);
  });

  it('gives the same result as applying applyVoicingAt at every chord', () => {
    const s = base();
    let manual = s;
    s.measures.forEach((m, mi) => {
      for (const c of m.chords) manual = applyVoicingAt(manual, mi, c.tick);
    });
    expect(fillVoicings(s).song).toEqual(manual);
  });
});
