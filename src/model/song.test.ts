import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BPM,
  INITIAL_MEASURES,
  SCHEMA_VERSION,
  cloneMeasure,
  createMeasure,
  createSong,
  duplicateSong,
  emptyStrings,
  songDisplayTitle,
} from './song';
import type { Measure, Song } from './types';

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

describe('emptyStrings / createMeasure', () => {
  it('emptyStrings returns a fresh array of six nulls', () => {
    const a = emptyStrings();
    const b = emptyStrings();
    expect(a).toEqual([null, null, null, null, null, null]);
    expect(a).not.toBe(b);
  });

  it('createMeasure creates an empty measure with a unique id', () => {
    const a = createMeasure(8);
    const b = createMeasure(8);
    expect(a).toMatchObject({ division: 8, chords: [], events: [] });
    expect(a.section).toBeUndefined();
    expect(typeof a.id).toBe('string');
    expect(a.id.length).toBeGreaterThan(0);
    expect(a.id).not.toBe(b.id);
  });
});

describe('createSong', () => {
  it('uses sensible defaults', () => {
    const before = Date.now();
    const s = createSong();
    const after = Date.now();
    expect(s.schemaVersion).toBe(SCHEMA_VERSION);
    expect(s.title).toBe('');
    expect(s.artist).toBe('');
    expect(s.timeSig).toBe('4/4');
    expect(s.bpm).toBe(DEFAULT_BPM);
    expect(s.defaultDivision).toBe(4);
    expect(s.youtube).toBeNull();
    expect(s.measures).toHaveLength(INITIAL_MEASURES);
    expect(s.createdAt).toBe(s.updatedAt);
    expect(s.createdAt).toBeGreaterThanOrEqual(before);
    expect(s.createdAt).toBeLessThanOrEqual(after);
  });

  it('starts with one sync point at 0s on the first measure', () => {
    const s = createSong();
    expect(s.syncPoints).toEqual([{ measureId: s.measures[0].id, timeSec: 0 }]);
  });

  it('creates empty measures with unique ids and the default division', () => {
    const s = createSong({}, 5);
    expect(s.measures).toHaveLength(5);
    expect(new Set(s.measures.map((m) => m.id)).size).toBe(5);
    for (const m of s.measures) {
      expect(m).toMatchObject({ division: 4, chords: [], events: [] });
    }
  });

  it('applies the init values', () => {
    const yt = { url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' };
    const s = createSong({ title: 'Song', artist: 'Band', bpm: 90, timeSig: '6/8', defaultDivision: 6, youtube: yt });
    expect(s).toMatchObject({ title: 'Song', artist: 'Band', bpm: 90, timeSig: '6/8', defaultDivision: 6, youtube: yt });
    expect(s.measures.every((m) => m.division === 6)).toBe(true);
  });

  it('derives the default division from the time signature', () => {
    expect(createSong({ timeSig: '3/4' }).defaultDivision).toBe(3);
    expect(createSong({ timeSig: '6/8' }).defaultDivision).toBe(2);
  });

  it('ignores a division that is invalid for the time signature', () => {
    const s = createSong({ timeSig: '3/4', defaultDivision: 4 });
    expect(s.defaultDivision).toBe(3);
    expect(s.measures.every((m) => m.division === 3)).toBe(true);
  });

  it('always creates at least one measure', () => {
    expect(createSong({}, 0).measures).toHaveLength(1);
    expect(createSong({}, -3).measures).toHaveLength(1);
  });

  it('gives every song a distinct id', () => {
    expect(createSong().id).not.toBe(createSong().id);
  });
});

describe('cloneMeasure', () => {
  const m: Measure = deepFreeze({
    id: 'orig',
    division: 8,
    section: 'Aメロ',
    chords: [{ tick: 0, name: 'C' }],
    events: [
      { tick: 0, type: 'notes', strings: [0, 1, 0, 2, 3, null] },
      { tick: 8, type: 'rest' },
    ],
  });

  it('copies the content with a new id', () => {
    const c = cloneMeasure(m);
    expect(c.id).not.toBe('orig');
    const { id: _a, ...restC } = c;
    const { id: _b, ...restM } = m;
    expect(restC).toEqual(restM);
  });

  it('is a deep copy (nested arrays are not shared, clone is mutable)', () => {
    const c = cloneMeasure(m);
    expect(c.events).not.toBe(m.events);
    expect(c.chords).not.toBe(m.chords);
    expect(c.events[0]).not.toBe(m.events[0]);
    (c.events[0] as { strings: unknown[] }).strings[0] = 5;
    expect((m.events[0] as { strings: unknown[] }).strings[0]).toBe(0);
  });
});

describe('duplicateSong', () => {
  function sample(): Song {
    const s = createSong({ title: 'Original', youtube: { url: 'u', videoId: 'dQw4w9WgXcQ' } }, 3);
    s.measures[1] = { ...s.measures[1], events: [{ tick: 4, type: 'notes', strings: [3, null, null, null, null, null] }] };
    s.measures[2] = { ...s.measures[2], bpm: 100 };
    s.syncPoints = [
      { measureId: s.measures[0].id, timeSec: 1.5 },
      { measureId: s.measures[2].id, timeSec: 9 },
    ];
    s.createdAt = 1;
    s.updatedAt = 2;
    return deepFreeze(s);
  }

  it('creates a new song id and a "のコピー" title', () => {
    const s = sample();
    const d = duplicateSong(s);
    expect(d.id).not.toBe(s.id);
    expect(d.title).toBe('Original のコピー');
  });

  it('uses the display title for untitled songs', () => {
    const s = deepFreeze(createSong({ title: '   ' }));
    expect(duplicateSong(s).title).toBe('無題の曲 のコピー');
  });

  it('re-ids every measure while keeping the content', () => {
    const s = sample();
    const d = duplicateSong(s);
    expect(d.measures).toHaveLength(3);
    d.measures.forEach((m, i) => {
      expect(m.id).not.toBe(s.measures[i].id);
      expect(m.events).toEqual(s.measures[i].events);
      expect(m.events).not.toBe(s.measures[i].events);
    });
  });

  it('keeps per-measure tempo changes', () => {
    const d = duplicateSong(sample());
    expect(d.measures.map((m) => m.bpm)).toEqual([undefined, undefined, 100]);
  });

  it('remaps sync points to the new measure ids', () => {
    const s = sample();
    const d = duplicateSong(s);
    expect(d.syncPoints).toEqual([
      { measureId: d.measures[0].id, timeSec: 1.5 },
      { measureId: d.measures[2].id, timeSec: 9 },
    ]);
  });

  it('points an orphan sync point at the first measure', () => {
    const s = createSong({}, 2);
    s.syncPoints = [{ measureId: 'ghost', timeSec: 3 }];
    const d = duplicateSong(deepFreeze(s));
    expect(d.syncPoints).toEqual([{ measureId: d.measures[0].id, timeSec: 3 }]);
  });

  it('deep-copies the youtube ref and refreshes timestamps without touching the original', () => {
    const s = sample();
    const before = Date.now();
    const d = duplicateSong(s);
    expect(d.youtube).toEqual(s.youtube);
    expect(d.youtube).not.toBe(s.youtube);
    expect(d.createdAt).toBeGreaterThanOrEqual(before);
    expect(d.updatedAt).toBe(d.createdAt);
    expect(s.createdAt).toBe(1);
    expect(s.title).toBe('Original');
  });
});

describe('songDisplayTitle', () => {
  it('returns the trimmed title or a placeholder', () => {
    expect(songDisplayTitle({ title: '  Hello ' })).toBe('Hello');
    expect(songDisplayTitle({ title: '' })).toBe('無題の曲');
    expect(songDisplayTitle({ title: ' \t ' })).toBe('無題の曲');
  });
});
