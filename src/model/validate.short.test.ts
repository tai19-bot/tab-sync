/** validate.ts: short measures (lengthTicks) and migrateLegacyTempo. */
import { describe, expect, it } from 'vitest';
import { changeTimeSig } from './ops';
import { tempoList } from './tempo';
import { measureTicks } from './time';
import type { ChordMark, Measure, Song, SyncPoint, TabEvent, TimeSig } from './types';
import { migrateLegacyTempo } from './migrate';
import { normalizeSong, parseBackupText, songSchema } from './validate';

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const n = (tick: number): TabEvent => ({ tick, type: 'notes', strings: [1, null, null, null, null, null] });
const ch = (tick: number, name: string): ChordMark => ({ tick, name });

function measure(id: string, partial: Partial<Measure> = {}): Measure {
  return { id, division: 4, chords: [], events: [], ...partial };
}

function makeSong(parts: Partial<Measure>[], over: Partial<Song> = {}): Song {
  const measures = parts.map((p, i) => measure(`m${i}`, p));
  return {
    id: 'song-1',
    schemaVersion: 1,
    title: 'Title',
    artist: 'Artist',
    timeSig: '4/4',
    bpm: 120,
    defaultDivision: 4,
    youtube: null,
    syncPoints: [{ measureId: 'm0', timeSec: 0 }],
    measures,
    createdAt: 1000,
    updatedAt: 2000,
    ...over,
  };
}

/** old format: tempo per sync point */
type LegacyPoint = SyncPoint & { bpm?: number };

function backup(songs: unknown[]) {
  return JSON.stringify({ app: 'tab-sync', format: 1, exportedAt: '2026-12-03T00:00:00.000Z', songs });
}

describe('songSchema: lengthTicks', () => {
  it('accepts integers 1..15 and no value', () => {
    for (const l of [1, 2, 4, 8, 12, 15]) {
      expect(songSchema.safeParse(makeSong([{ lengthTicks: l }])).success).toBe(true);
    }
    expect(songSchema.safeParse(makeSong([{}])).success).toBe(true);
  });

  it('rejects 0, 16, negatives, fractions and strings', () => {
    for (const l of [0, 16, -4, 2.5, '4'] as unknown[]) {
      expect(songSchema.safeParse(makeSong([{ lengthTicks: l as number }])).success).toBe(false);
    }
  });

  it('keeps lengthTicks in the parsed output (not stripped as an unknown key)', () => {
    const parsed = songSchema.parse(makeSong([{ lengthTicks: 4 }, {}]));
    expect(parsed.measures[0].lengthTicks).toBe(4);
    expect(parsed.measures[1].lengthTicks).toBeUndefined();
  });
});

describe('lengthTicks round-trip through backup JSON', () => {
  it('single-song JSON', () => {
    const song = makeSong([{ lengthTicks: 4, events: [n(0)], chords: [ch(0, 'G')] }, { events: [n(0), n(12)] }, { lengthTicks: 8 }]);
    const [loaded] = parseBackupText(JSON.stringify(song)).songs;
    expect(loaded.measures.map((m) => m.lengthTicks)).toEqual([4, undefined, 8]);
    expect(loaded.measures[0].events).toEqual([n(0)]);
    expect(loaded.measures[0].chords).toEqual([ch(0, 'G')]);
    expect(loaded.measures[1].events).toEqual([n(0), n(12)]);
    expect(loaded).toEqual(normalizeSong(song));
  });

  it('backup format, 6/8 one-eighth pickup', () => {
    const song = makeSong([{ division: 6, lengthTicks: 2, events: [n(0)] }, { division: 6 }], {
      timeSig: '6/8',
      defaultDivision: 6,
    });
    const [loaded] = parseBackupText(backup([song])).songs;
    expect(loaded.measures[0].lengthTicks).toBe(2);
    expect(loaded.measures[0].events).toEqual([n(0)]);
  });

  it('a song without short measures has no lengthTicks key after loading', () => {
    const [loaded] = parseBackupText(JSON.stringify(makeSong([{}, {}]))).songs;
    for (const m of loaded.measures) expect('lengthTicks' in m).toBe(false);
  });
});

describe('normalizeSong: invalid lengthTicks', () => {
  it.each<[TimeSig, number, number]>([
    ['3/4', 14, 3],
    ['6/8', 15, 6],
    ['4/4', 0, 4],
    ['4/4', 2.5, 4],
  ])('%s lengthTicks %s is cleared (normal bar)', (ts, l, division) => {
    const song = deepFreeze(makeSong([{ division, lengthTicks: l }, { division }], { timeSig: ts, defaultDivision: division }));
    const out = normalizeSong(song);
    expect(out.measures[0].lengthTicks).toBeUndefined();
    expect('lengthTicks' in out.measures[0]).toBe(false);
  });

  // SUSPECTED BUG (validate.ts:101): a lengthTicks is only cleared when measureTicks() differs from it.
  // measureTicks() falls back to the full bar, so a lengthTicks EQUAL to the full bar (3/4 / 6/8: 12, which the
  // zod schema accepts) survives as a redundant `lengthTicks: 12` (shown as a "3拍" length mark on a normal bar).
  const fullBar = (ts: TimeSig, division: number, l: number) =>
    makeSong([{ division, lengthTicks: l, events: [n(0)] }, { division }], { timeSig: ts, defaultDivision: division });

  it('3/4 lengthTicks 12 (= full bar) from JSON is cleared', () => {
    const [loaded] = parseBackupText(JSON.stringify(fullBar('3/4', 3, 12))).songs;
    expect(loaded.measures[0].lengthTicks).toBeUndefined();
  });

  it('6/8 lengthTicks 12 (= full bar) from JSON is cleared', () => {
    const [loaded] = parseBackupText(JSON.stringify(fullBar('6/8', 6, 12))).songs;
    expect(loaded.measures[0].lengthTicks).toBeUndefined();
  });

  it('4/4 lengthTicks 16 (= full bar, in memory) is cleared by normalizeSong', () => {
    expect(normalizeSong(fullBar('4/4', 4, 16)).measures[0].lengthTicks).toBeUndefined();
  });

  it('consequence: that full 3/4 bar becomes a 3-beat bar after changing the song to 4/4', () => {
    const [loaded] = parseBackupText(JSON.stringify(fullBar('3/4', 3, 12))).songs;
    // a normal full 3/4 bar becomes a full 4/4 bar (16 ticks); this one keeps lengthTicks 12
    expect(measureTicks('4/4', changeTimeSig(loaded, '4/4').song.measures[0])).toBe(16);
  });

  it('control: the same bars without lengthTicks behave normally', () => {
    const [loaded] = parseBackupText(JSON.stringify(makeSong([{ division: 3 }], { timeSig: '3/4', defaultDivision: 3 }))).songs;
    expect(measureTicks('4/4', changeTimeSig(loaded, '4/4').song.measures[0])).toBe(16);
    // and the redundant value is harmless for the 3/4 timing itself
    expect(measureTicks('3/4', { lengthTicks: 12 })).toBe(12);
  });

  it('through parseBackupText: 3/4 lengthTicks 14 is cleared and events of the full bar are kept', () => {
    const song = makeSong([{ division: 3, lengthTicks: 14, events: [n(0), n(4), n(8)] }, { division: 3 }], {
      timeSig: '3/4',
      defaultDivision: 3,
    });
    const [loaded] = parseBackupText(JSON.stringify(song)).songs;
    expect(loaded.measures[0].lengthTicks).toBeUndefined();
    expect(loaded.measures[0].events).toEqual([n(0), n(4), n(8)]);
  });

  it('valid short lengths are kept', () => {
    const out = normalizeSong(makeSong([{ lengthTicks: 4 }, { lengthTicks: 8 }, { lengthTicks: 12 }, {}]));
    expect(out.measures.map((m) => m.lengthTicks)).toEqual([4, 8, 12, undefined]);
  });
});

describe('normalizeSong: events / chords beyond a short measure are dropped', () => {
  it('4/4 one-beat pickup', () => {
    const song = deepFreeze(
      makeSong([{ lengthTicks: 4, events: [n(0), n(4), n(8)], chords: [ch(0, 'C'), ch(2, 'D'), ch(8, 'G')] }, {}]),
    );
    const out = normalizeSong(song);
    expect(out.measures[0].lengthTicks).toBe(4);
    expect(out.measures[0].events).toEqual([n(0)]);
    expect(out.measures[0].chords).toEqual([ch(0, 'C'), ch(2, 'D')]);
  });

  it('6/8 pickup of two eighths, 16th grid', () => {
    const song = makeSong([{ division: 12, lengthTicks: 4, events: [n(0), n(3), n(4), n(11)] }, { division: 12 }], {
      timeSig: '6/8',
      defaultDivision: 12,
    });
    const [loaded] = parseBackupText(JSON.stringify(song)).songs;
    expect(loaded.measures[0].events).toEqual([n(0), n(3)]);
  });

  it('a 2-beat bar mid-song', () => {
    const out = normalizeSong(makeSong([{}, { lengthTicks: 8, events: [n(4), n(8), n(12)], chords: [ch(8, 'Am')] }, {}]));
    expect(out.measures[1].events).toEqual([n(4)]);
    expect(out.measures[1].chords).toEqual([]);
  });
});

describe('migrateLegacyTempo', () => {
  it('returns the same object when there is nothing to migrate', () => {
    const a = deepFreeze(makeSong([{}, {}, {}]));
    expect(migrateLegacyTempo(a)).toBe(a);
    // even with tempo marks (including a bar-0 mark) and short measures
    const b = deepFreeze(makeSong([{ bpm: 80, lengthTicks: 4 }, {}, { bpm: 60 }]));
    expect(migrateLegacyTempo(b)).toBe(b);
    const c = deepFreeze(makeSong([{}, {}], { syncPoints: [{ measureId: 'm0', timeSec: 0 }, { measureId: 'm1', timeSec: 2 }] }));
    expect(migrateLegacyTempo(c)).toBe(c);
  });

  it('moves per-sync-point tempos onto the measures', () => {
    const legacy = deepFreeze(
      makeSong([{}, {}, {}, {}], {
        syncPoints: [
          { measureId: 'm2', timeSec: 4, bpm: 60 },
          { measureId: 'm0', timeSec: 0, bpm: 100 },
        ] as LegacyPoint[],
      }),
    );
    const out = migrateLegacyTempo(legacy);
    expect(out).not.toBe(legacy);
    expect(out.bpm).toBe(100);
    expect(tempoList(out)).toEqual([100, 100, 60, 60]);
    for (const p of out.syncPoints) expect('bpm' in p).toBe(false);
    expect(out.syncPoints.map((p) => p.measureId).sort()).toEqual(['m0', 'm2']);
  });

  it('a later legacy point without tempo used the song bpm', () => {
    const legacy = makeSong([{}, {}, {}, {}], {
      syncPoints: [
        { measureId: 'm0', timeSec: 0, bpm: 100 },
        { measureId: 'm2', timeSec: 4 },
      ] as LegacyPoint[],
    });
    expect(tempoList(migrateLegacyTempo(legacy))).toEqual([100, 100, 120, 120]);
  });
});
