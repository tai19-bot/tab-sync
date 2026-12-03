import { describe, expect, it } from 'vitest';
import {
  BPM_MAX,
  BPM_MIN,
  barDurations,
  barStartTimes,
  hasTempoChanges,
  parseBpm,
  roundBpm,
  stepBpm,
  tempoAt,
  tempoChanges,
  tempoList,
} from './tempo';
import type { Measure, Song } from './types';

// ---------- fixtures (same style as src/model/ops.test.ts) ----------

/** Freeze recursively: any mutation of the input (strict-mode ESM) throws a TypeError. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function measure(id: string, bpm?: number): Measure {
  const m: Measure = { id, division: 4, chords: [], events: [] };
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
    syncPoints: measures.length > 0 ? [{ measureId: measures[0].id, timeSec: 0 }] : [],
    measures,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
  return deepFreeze(song);
}

// ---------- tempoList ----------

describe('tempoList', () => {
  it('is the song bpm for every bar when there are no marks', () => {
    expect(tempoList(makeSong(4))).toEqual([120, 120, 120, 120]);
    expect(tempoList(makeSong(3, {}, { bpm: 97.3 }))).toEqual([97.3, 97.3, 97.3]);
  });

  it('a mark applies from its bar until the next mark', () => {
    expect(tempoList(makeSong(7, { 2: 60, 5: 90 }))).toEqual([120, 120, 60, 60, 60, 90, 90]);
  });

  it('a mark on bar 0 overrides the song bpm from the very start', () => {
    expect(tempoList(makeSong(3, { 0: 80 }))).toEqual([80, 80, 80]);
  });

  it('a mark can go back to the song bpm; redundant marks change nothing', () => {
    expect(tempoList(makeSong(6, { 1: 60, 3: 120, 4: 120 }))).toEqual([120, 60, 60, 120, 120, 120]);
  });

  it('has one entry per measure (empty song -> [])', () => {
    expect(tempoList(makeSong(0))).toEqual([]);
    expect(tempoList(makeSong(9, { 4: 70 }))).toHaveLength(9);
  });
});

// ---------- tempoAt ----------

describe('tempoAt', () => {
  const song = makeSong(7, { 2: 60, 5: 90 });

  it('returns the tempo in effect at bar mi', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((mi) => tempoAt(song, mi))).toEqual([120, 120, 60, 60, 60, 90, 90]);
  });

  it('agrees with tempoList for every bar', () => {
    const s = makeSong(12, { 0: 100, 3: 61, 4: 61, 7: 133.33, 11: 100 });
    const list = tempoList(s);
    list.forEach((bpm, mi) => expect(tempoAt(s, mi), `bar ${mi}`).toBe(bpm));
  });

  it('mi < 0 is the song bpm (the tempo "before" bar 0), even when bar 0 has a mark', () => {
    expect(tempoAt(song, -1)).toBe(120);
    expect(tempoAt(song, -100)).toBe(120);
    expect(tempoAt(makeSong(3, { 0: 80 }), -1)).toBe(120);
    expect(tempoAt(makeSong(3, { 0: 80 }), 0)).toBe(80);
  });

  it('mi beyond the end is the tempo of the last bar', () => {
    expect(tempoAt(song, 7)).toBe(90);
    expect(tempoAt(song, 1000)).toBe(90);
    expect(tempoAt(makeSong(3, { 2: 75 }), 3)).toBe(75);
  });

  it('an empty song always has the song bpm', () => {
    const empty = makeSong(0);
    expect(tempoAt(empty, 0)).toBe(120);
    expect(tempoAt(empty, -1)).toBe(120);
    expect(tempoAt(empty, 5)).toBe(120);
  });
});

// ---------- barDurations ----------

describe('barDurations', () => {
  it('4/4: 240 / bpm seconds per bar, per bar tempo', () => {
    expect(barDurations(makeSong(5, { 2: 60, 4: 240 }))).toEqual([2, 2, 4, 4, 1]);
  });

  it('3/4: 3 quarter-note beats per bar', () => {
    expect(barDurations(makeSong(4, { 2: 60 }, { timeSig: '3/4', defaultDivision: 3 }))).toEqual([1.5, 1.5, 3, 3]);
  });

  it('6/8: 2 dotted-quarter beats per bar', () => {
    const d = barDurations(makeSong(4, { 1: 120, 3: 90 }, { timeSig: '6/8', bpm: 60, defaultDivision: 2 }));
    expect(d.slice(0, 3)).toEqual([2, 1, 1]);
    expect(d[3]).toBeCloseTo(4 / 3, 12);
  });

  it('tempoFactor scales every bar (0.5 = half speed = twice as long)', () => {
    const s = makeSong(4, { 2: 60 });
    expect(barDurations(s, 0.5)).toEqual([4, 4, 8, 8]);
    expect(barDurations(s, 2)).toEqual([1, 1, 2, 2]);
    expect(barDurations(s, 1)).toEqual(barDurations(s));
  });

  it('tempoFactor also applies in 3/4 and 6/8', () => {
    expect(barDurations(makeSong(2, { 1: 60 }, { timeSig: '3/4', defaultDivision: 3 }), 0.5)).toEqual([3, 6]);
    expect(barDurations(makeSong(2, { 1: 120 }, { timeSig: '6/8', bpm: 60, defaultDivision: 2 }), 0.5)).toEqual([4, 2]);
  });

  it('empty song -> []', () => {
    expect(barDurations(makeSong(0))).toEqual([]);
  });
});

// ---------- barStartTimes ----------

describe('barStartTimes', () => {
  it('is the running sum, starting at 0, with the song end as the last entry', () => {
    expect(barStartTimes([2, 4, 4, 2])).toEqual([0, 2, 6, 10, 12]);
  });

  it('has length durations + 1 ([] -> [0])', () => {
    expect(barStartTimes([])).toEqual([0]);
    expect(barStartTimes([3])).toEqual([0, 3]);
    expect(barStartTimes(barDurations(makeSong(9, { 4: 70 })))).toHaveLength(10);
  });

  it('works on the output of barDurations (with tempo changes and a tempo factor)', () => {
    expect(barStartTimes(barDurations(makeSong(4, { 1: 60, 3: 120 }), 0.5))).toEqual([0, 4, 12, 20, 24]);
  });

  it('does not modify its input', () => {
    const d = Object.freeze([1, 2, 3]) as number[];
    expect(barStartTimes(d)).toEqual([0, 1, 3, 6]);
  });
});

// ---------- tempoChanges / hasTempoChanges ----------

describe('tempoChanges', () => {
  it('lists real changes in bar order', () => {
    expect(tempoChanges(makeSong(8, { 2: 60, 5: 90, 7: 120 }))).toEqual([
      { mi: 2, bpm: 60 },
      { mi: 5, bpm: 90 },
      { mi: 7, bpm: 120 },
    ]);
  });

  it('ignores marks equal to the tempo already in effect', () => {
    // bar 0 = song bpm, bar 3 repeats bar 2, bar 6 repeats bar 5
    expect(tempoChanges(makeSong(8, { 0: 120, 2: 90, 3: 90, 5: 120, 6: 120, 7: 60 }))).toEqual([
      { mi: 2, bpm: 90 },
      { mi: 5, bpm: 120 },
      { mi: 7, bpm: 60 },
    ]);
  });

  it('a mark on bar 0 that differs from the song bpm is a change', () => {
    expect(tempoChanges(makeSong(3, { 0: 80 }))).toEqual([{ mi: 0, bpm: 80 }]);
  });

  it('no marks / only redundant marks -> []', () => {
    expect(tempoChanges(makeSong(4))).toEqual([]);
    expect(tempoChanges(makeSong(4, { 0: 120, 2: 120 }))).toEqual([]);
    expect(tempoChanges(makeSong(0))).toEqual([]);
  });
});

describe('hasTempoChanges', () => {
  it('is true only when some mark actually changes the tempo', () => {
    expect(hasTempoChanges(makeSong(4))).toBe(false);
    expect(hasTempoChanges(makeSong(4, { 1: 120, 3: 120 }))).toBe(false);
    expect(hasTempoChanges(makeSong(4, { 3: 121 }))).toBe(true);
    expect(hasTempoChanges(makeSong(2, { 0: 60 }))).toBe(true);
  });
});

// ---------- roundBpm ----------

describe('roundBpm', () => {
  it('rounds to 2 decimals', () => {
    expect(roundBpm(100.456)).toBe(100.46);
    expect(roundBpm(100.454)).toBe(100.45);
    expect(roundBpm(89.999)).toBe(90);
    expect(roundBpm(102.857142)).toBe(102.86);
  });

  it('keeps values that already have at most 2 decimals', () => {
    for (const v of [120, 97.3, 61, 133.33, 0.01, 999]) expect(roundBpm(v)).toBe(v);
  });

  it('values below 0.005 round to 0', () => {
    expect(roundBpm(0.004)).toBe(0);
  });
});

// ---------- parseBpm / stepBpm (BPM input field) ----------

describe('BPM range', () => {
  it('is 20..400', () => {
    expect(BPM_MIN).toBe(20);
    expect(BPM_MAX).toBe(400);
  });
});

describe('parseBpm', () => {
  it('parses integers and decimals in range', () => {
    expect(parseBpm('120')).toBe(120);
    expect(parseBpm('97.3')).toBe(97.3);
    expect(parseBpm('133.33')).toBe(133.33);
    expect(parseBpm('20')).toBe(20);
    expect(parseBpm('400')).toBe(400);
  });

  it('rounds with roundBpm (2 decimals)', () => {
    expect(parseBpm('102.857142')).toBe(102.86);
    expect(parseBpm('89.999')).toBe(90);
    expect(parseBpm('120.001')).toBe(120);
  });

  it('judges the range on the rounded value', () => {
    expect(parseBpm('19.996')).toBe(20);
    expect(parseBpm('400.004')).toBe(400);
    expect(parseBpm('19.99')).toBeNull();
    expect(parseBpm('400.01')).toBeNull();
  });

  it('out of range -> null', () => {
    for (const t of ['0', '19', '401', '1000']) expect(parseBpm(t), t).toBeNull();
  });

  it('empty / not a number -> null', () => {
    for (const t of ['', ' ', '.', '1.2.3', 'abc', '..']) expect(parseBpm(t), JSON.stringify(t)).toBeNull();
  });
});

describe('stepBpm', () => {
  it('adds delta to the current input and keeps decimals', () => {
    expect(stepBpm('120', 100, 1)).toBe(121);
    expect(stepBpm('120', 100, -1)).toBe(119);
    expect(stepBpm('97.3', 100, 1)).toBe(98.3);
    expect(stepBpm('100.1', 100, -1)).toBe(99.1);
  });

  it('clamps to BPM_MIN..BPM_MAX', () => {
    expect(stepBpm('20', 100, -1)).toBe(20);
    expect(stepBpm('400', 100, 1)).toBe(400);
    expect(stepBpm('20.5', 100, -1)).toBe(20);
    expect(stepBpm('399.5', 100, 1)).toBe(400);
  });

  it('uses the fallback when the input is invalid', () => {
    expect(stepBpm('', 90, 1)).toBe(91);
    expect(stepBpm('1000', 90, -1)).toBe(89);
    expect(stepBpm('5', 90, 1)).toBe(91);
    expect(stepBpm('.', 97.3, -1)).toBe(96.3);
  });

  it('result is always a valid parseBpm value', () => {
    for (const t of ['', '20', '400', '97.33', '1000', '0']) {
      for (const d of [-1, 1]) {
        const v = stepBpm(t, 120, d);
        expect(parseBpm(String(v)), `${t} ${d}`).toBe(v);
      }
    }
  });
});
