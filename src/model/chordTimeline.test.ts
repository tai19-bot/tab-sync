import { describe, expect, it } from 'vitest';
import { chordAt, nextChordChange } from './chordTimeline';
import type { ChordMark, Measure, Song } from './types';

// ---------- fixtures (same style as ops.test.ts) ----------

/** Freeze recursively: any mutation of the input (strict-mode ESM) throws a TypeError. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function measure(id: string, partial: Partial<Measure> = {}): Measure {
  return { id, division: 4, chords: [], events: [], ...partial };
}

function makeSong(measures: Measure[], over: Partial<Song> = {}): Song {
  const song: Song = {
    id: 'song',
    schemaVersion: 1,
    title: 't',
    artist: 'a',
    timeSig: '4/4',
    bpm: 120,
    defaultDivision: 4,
    youtube: null,
    syncPoints: [{ measureId: measures[0].id, timeSec: 0 }],
    measures,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
  return deepFreeze(song);
}

/** One measure per argument; each argument lists that measure's chords as [tick, name]. */
function songOf(...bars: [number, string][][]): Song {
  return makeSong(bars.map((cs, i) => measure(`m${i}`, { chords: cs.map(([tick, name]): ChordMark => ({ tick, name })) })));
}

// ---------- chordAt ----------

describe('chordAt', () => {
  // | C . G . | (empty) | . Am . . | F . . . |
  const s = songOf(
    [
      [0, 'C'],
      [8, 'G'],
    ],
    [],
    [[4, 'Am']],
    [[0, 'F']],
  );

  it('a chord at the same tick counts as sounding', () => {
    expect(chordAt(s, 0, 0)).toEqual({ name: 'C', mi: 0, tick: 0 });
    expect(chordAt(s, 0, 8)).toEqual({ name: 'G', mi: 0, tick: 8 });
    expect(chordAt(s, 2, 4)).toEqual({ name: 'Am', mi: 2, tick: 4 });
  });

  it('returns the latest chord at or before the tick within the measure', () => {
    expect(chordAt(s, 0, 7)).toEqual({ name: 'C', mi: 0, tick: 0 });
    expect(chordAt(s, 0, 15)).toEqual({ name: 'G', mi: 0, tick: 8 });
    expect(chordAt(s, 2, 15)).toEqual({ name: 'Am', mi: 2, tick: 4 });
  });

  it('looks back into previous measures (across an empty measure)', () => {
    expect(chordAt(s, 1, 0)).toEqual({ name: 'G', mi: 0, tick: 8 });
    expect(chordAt(s, 1, 15)).toEqual({ name: 'G', mi: 0, tick: 8 });
    // m2's chord is at tick 4, so ticks 0..3 still belong to m0's G
    expect(chordAt(s, 2, 0)).toEqual({ name: 'G', mi: 0, tick: 8 });
    expect(chordAt(s, 2, 3)).toEqual({ name: 'G', mi: 0, tick: 8 });
  });

  it('takes the last chord of the previous measure, not its first', () => {
    const t = songOf(
      [
        [0, 'C'],
        [4, 'Dm'],
        [12, 'E7'],
      ],
      [],
    );
    expect(chordAt(t, 1, 0)).toEqual({ name: 'E7', mi: 0, tick: 12 });
  });

  it('returns null before any chord', () => {
    const t = songOf([], [[4, 'Am']], [[0, 'C']]);
    expect(chordAt(t, 0, 0)).toBeNull();
    expect(chordAt(t, 0, 15)).toBeNull();
    expect(chordAt(t, 1, 3)).toBeNull();
    expect(chordAt(t, 1, 4)).toEqual({ name: 'Am', mi: 1, tick: 4 });
  });

  it('returns null for a song without chords and for a negative measure index', () => {
    expect(chordAt(songOf([], [], []), 2, 8)).toBeNull();
    expect(chordAt(s, -1, 0)).toBeNull();
  });

  it('clamps mi beyond the last measure: the whole last measure counts as already played', () => {
    const t = songOf(
      [[0, 'C']],
      [
        [0, 'F'],
        [12, 'G'],
      ],
    );
    expect(chordAt(t, 2, 0)).toEqual({ name: 'G', mi: 1, tick: 12 });
    expect(chordAt(t, 99, 0)).toEqual({ name: 'G', mi: 1, tick: 12 });
    expect(chordAt(s, 10, 0)).toEqual({ name: 'F', mi: 3, tick: 0 });
  });

  it('clamping still looks back when the last measure has no chord', () => {
    const t = songOf([[8, 'D']], []);
    expect(chordAt(t, 5, 0)).toEqual({ name: 'D', mi: 0, tick: 8 });
  });
});

// ---------- nextChordChange ----------

describe('nextChordChange', () => {
  it('skips chords with the same name as the current one (G | G | D)', () => {
    const s = songOf([[0, 'G']], [[0, 'G']], [[0, 'D']]);
    expect(nextChordChange(s, 0, 0)).toEqual({ name: 'D', mi: 2, tick: 0 });
    expect(nextChordChange(s, 1, 5)).toEqual({ name: 'D', mi: 2, tick: 0 });
  });

  it('skips a repeated name later in the same measure', () => {
    const s = songOf([
      [0, 'C'],
      [8, 'C'],
      [12, 'G'],
    ]);
    expect(nextChordChange(s, 0, 0)).toEqual({ name: 'G', mi: 0, tick: 12 });
  });

  it('finds a chord later in the same measure', () => {
    const s = songOf(
      [
        [0, 'C'],
        [8, 'G'],
      ],
      [[0, 'Am']],
    );
    expect(nextChordChange(s, 0, 0)).toEqual({ name: 'G', mi: 0, tick: 8 });
    expect(nextChordChange(s, 0, 7)).toEqual({ name: 'G', mi: 0, tick: 8 });
  });

  it('is strictly after the position: a chord at the current tick is the current chord', () => {
    const s = songOf(
      [
        [0, 'C'],
        [8, 'G'],
      ],
      [[0, 'Am']],
    );
    expect(nextChordChange(s, 0, 8)).toEqual({ name: 'Am', mi: 1, tick: 0 });
    expect(nextChordChange(s, 0, 15)).toEqual({ name: 'Am', mi: 1, tick: 0 });
  });

  it('compares with the chord carried over from a previous measure', () => {
    // | G . . . | . . D . |  — at m1 tick 0 the current chord is still G
    const s = songOf([[0, 'G']], [[8, 'D']], [[0, 'G']]);
    expect(nextChordChange(s, 1, 0)).toEqual({ name: 'D', mi: 1, tick: 8 });
    expect(nextChordChange(s, 1, 8)).toEqual({ name: 'G', mi: 2, tick: 0 });
  });

  it('returns a chord that comes back to an earlier name (C | G | C)', () => {
    const s = songOf([[0, 'C']], [[0, 'G']], [[0, 'C']]);
    expect(nextChordChange(s, 0, 0)).toEqual({ name: 'G', mi: 1, tick: 0 });
    expect(nextChordChange(s, 1, 0)).toEqual({ name: 'C', mi: 2, tick: 0 });
  });

  it('returns null when no different chord follows', () => {
    const same = songOf([[0, 'G']], [[0, 'G']], [[8, 'G']]);
    expect(nextChordChange(same, 0, 0)).toBeNull();
    const s = songOf([[0, 'C']], [[0, 'G']]);
    expect(nextChordChange(s, 1, 0)).toBeNull();
    expect(nextChordChange(s, 1, 15)).toBeNull();
  });

  it('returns null for a song without chords and past the last measure', () => {
    expect(nextChordChange(songOf([], []), 0, 0)).toBeNull();
    const s = songOf([[0, 'C']], [[0, 'G']]);
    expect(nextChordChange(s, 2, 0)).toBeNull();
    expect(nextChordChange(s, 99, 0)).toBeNull();
  });

  it('without a current chord, returns the first upcoming chord', () => {
    const s = songOf([], [[4, 'Am']], [[0, 'C']]);
    expect(chordAt(s, 0, 0)).toBeNull();
    expect(nextChordChange(s, 0, 0)).toEqual({ name: 'Am', mi: 1, tick: 4 });
    expect(nextChordChange(s, 1, 2)).toEqual({ name: 'Am', mi: 1, tick: 4 });
  });

  it('from a negative measure index (before the song), returns the very first chord', () => {
    const s = songOf([[0, 'C']], [[0, 'G']]);
    expect(nextChordChange(s, -1, 0)).toEqual({ name: 'C', mi: 0, tick: 0 });
  });

  it('agrees with chordAt: the returned position has a different chord than the current one', () => {
    const s = songOf(
      [
        [0, 'C'],
        [8, 'G'],
      ],
      [[0, 'G']],
      [],
      [
        [4, 'Am'],
        [12, 'Am'],
      ],
      [[0, 'F']],
    );
    for (let mi = 0; mi < s.measures.length; mi++) {
      for (let tick = 0; tick < 16; tick++) {
        const next = nextChordChange(s, mi, tick);
        if (!next) continue;
        expect(next.mi > mi || (next.mi === mi && next.tick > tick)).toBe(true);
        expect(chordAt(s, next.mi, next.tick)?.name).toBe(next.name);
        expect(next.name).not.toBe(chordAt(s, mi, tick)?.name);
      }
    }
  });
});
