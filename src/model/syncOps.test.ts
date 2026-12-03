import { describe, expect, it } from 'vitest';
import { bpmFromSyncPoints, nudgeSyncPoint, removeSyncPoint, setSyncPoint, syncPointsWithIndex } from './syncOps';
import type { Measure, Song, SyncPoint } from './types';

// ---------- fixtures (same style as src/model/ops.test.ts) ----------

/** Freeze recursively: any mutation of the input inside ops (strict-mode ESM) throws a TypeError. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function measure(id: string): Measure {
  return { id, division: 4, chords: [], events: [] };
}

/** Measures are m0..m{n-1}, or the given ids in that order. */
function makeSong(measures: number | string[], syncPoints: SyncPoint[], over: Partial<Song> = {}): Song {
  const ids = typeof measures === 'number' ? Array.from({ length: measures }, (_, i) => `m${i}`) : measures;
  const song: Song = {
    id: 'song',
    schemaVersion: 1,
    title: 't',
    artist: 'a',
    timeSig: '4/4',
    bpm: 120,
    defaultDivision: 4,
    youtube: null,
    syncPoints,
    measures: ids.map(measure),
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
  return deepFreeze(song);
}

/** Sync point on measure `m${mi}`. */
function sp(mi: number, timeSec: number): SyncPoint {
  return { measureId: `m${mi}`, timeSec };
}

/** m0..m{n-1} with a tempo-change mark on measure `mi`. */
function measuresWithTempo(n: number, mi: number, bpm: number): Measure[] {
  return Array.from({ length: n }, (_, i) => (i === mi ? { ...measure(`m${i}`), bpm } : measure(`m${i}`)));
}

const pointOf = (s: Song, id: string) => s.syncPoints.find((p) => p.measureId === id);

// ---------- setSyncPoint ----------

describe('setSyncPoint', () => {
  it('adds a point for a measure that has none', () => {
    const song = makeSong(4, [sp(0, 0)]);
    const next = setSyncPoint(song, 2, 5);
    expect(next).not.toBe(song);
    expect(next.syncPoints).toEqual([sp(0, 0), sp(2, 5)]);
    expect(song.syncPoints).toEqual([sp(0, 0)]); // input untouched
    expect(next.measures).toBe(song.measures);
  });

  it('a new point is a plain {measureId, timeSec} (tempo lives on measures)', () => {
    const next = setSyncPoint(makeSong(4, [sp(0, 0)]), 1, 3);
    const p = pointOf(next, 'm1');
    expect(p).toEqual({ measureId: 'm1', timeSec: 3 });
    expect(p && 'bpm' in p).toBe(false);
  });

  it('replaces the existing point of the same measure (upsert)', () => {
    const song = makeSong(4, [sp(0, 0), sp(2, 5)]);
    const next = setSyncPoint(song, 2, 6.5);
    expect(next.syncPoints).toEqual([sp(0, 0), sp(2, 6.5)]);
    expect(next.syncPoints[0]).toBe(song.syncPoints[0]);
  });

  it('rounds to milliseconds', () => {
    const song = makeSong(4, [sp(0, 0)]);
    expect(pointOf(setSyncPoint(song, 1, 1.23456), 'm1')?.timeSec).toBe(1.235);
    expect(pointOf(setSyncPoint(song, 1, 2.0004), 'm1')?.timeSec).toBe(2);
    expect(pointOf(setSyncPoint(song, 1, 3.9996), 'm1')?.timeSec).toBe(4);
    expect(pointOf(setSyncPoint(song, 1, 0.1 + 0.2), 'm1')?.timeSec).toBe(0.3);
  });

  it('clamps negative times to 0', () => {
    const song = makeSong(4, [sp(0, 5)]);
    expect(pointOf(setSyncPoint(song, 1, -3), 'm1')?.timeSec).toBe(0);
    expect(pointOf(setSyncPoint(song, 0, -0.5), 'm0')?.timeSec).toBe(0);
  });

  it('replacing a point on a measure with a tempo change keeps the tempo mark and yields a plain point', () => {
    const song = makeSong(4, [sp(0, 0), sp(2, 5)], { measures: measuresWithTempo(4, 2, 90) });
    const next = setSyncPoint(song, 2, 6);
    expect(pointOf(next, 'm2')).toEqual({ measureId: 'm2', timeSec: 6 });
    expect(next.measures).toBe(song.measures);
    expect(next.measures[2].bpm).toBe(90);
  });

  it('keeps points sorted by measure order (not by id or insertion order)', () => {
    const song = makeSong(['d', 'c', 'b', 'a'], [{ measureId: 'd', timeSec: 0 }]);
    const s1 = setSyncPoint(song, 3, 9); // 'a'
    const s2 = setSyncPoint(s1, 1, 3); // 'c'
    const s3 = setSyncPoint(s2, 2, 6); // 'b'
    expect(s3.syncPoints.map((p) => p.measureId)).toEqual(['d', 'c', 'b', 'a']);
    // re-setting an existing point keeps its place
    const s4 = setSyncPoint(s3, 0, 1);
    expect(s4.syncPoints.map((p) => p.measureId)).toEqual(['d', 'c', 'b', 'a']);
    expect(s4.syncPoints.map((p) => p.timeSec)).toEqual([1, 3, 6, 9]);
  });

  it('returns the same object when nothing changes', () => {
    const song = makeSong(4, [sp(0, 0), sp(2, 5.123)]);
    expect(setSyncPoint(song, 0, 0)).toBe(song);
    expect(setSyncPoint(song, 0, 0.0004)).toBe(song); // rounds to 0
    expect(setSyncPoint(song, 0, -1)).toBe(song); // clamps to 0
    expect(setSyncPoint(song, 2, 5.1234)).toBe(song); // rounds to 5.123
  });

  it('returns the same object for an invalid measure index or a non-finite time', () => {
    const song = makeSong(4, [sp(0, 0)]);
    expect(setSyncPoint(song, -1, 5)).toBe(song);
    expect(setSyncPoint(song, 4, 5)).toBe(song);
    expect(setSyncPoint(song, 1.5, 5)).toBe(song);
    expect(setSyncPoint(song, 1, Number.NaN)).toBe(song);
    expect(setSyncPoint(song, 1, Number.POSITIVE_INFINITY)).toBe(song);
    expect(setSyncPoint(song, 1, Number.NEGATIVE_INFINITY)).toBe(song);
  });
});

// ---------- removeSyncPoint ----------

describe('removeSyncPoint', () => {
  it('removes the point of the measure', () => {
    const song = makeSong(4, [sp(0, 0), sp(2, 5)]);
    const next = removeSyncPoint(song, 2);
    expect(next.syncPoints).toEqual([sp(0, 0)]);
    expect(next.syncPoints[0]).toBe(song.syncPoints[0]);
    expect(song.syncPoints).toHaveLength(2);
  });

  it('can remove the first point as long as another one remains', () => {
    const next = removeSyncPoint(makeSong(4, [sp(0, 0), sp(2, 5)]), 0);
    expect(next.syncPoints).toEqual([sp(2, 5)]);
  });

  it('keeps at least one point', () => {
    const song = makeSong(4, [sp(2, 5)]);
    expect(removeSyncPoint(song, 2)).toBe(song);
  });

  it('returns the same object when nothing is removed', () => {
    const song = makeSong(4, [sp(0, 0), sp(2, 5)]);
    expect(removeSyncPoint(song, 1)).toBe(song);
    expect(removeSyncPoint(song, -1)).toBe(song);
    expect(removeSyncPoint(song, 99)).toBe(song);
  });
});

// ---------- nudgeSyncPoint ----------

describe('nudgeSyncPoint', () => {
  it('shifts by +0.001 s', () => {
    const next = nudgeSyncPoint(makeSong(4, [sp(0, 0), sp(1, 5)]), 1, 0.001);
    expect(pointOf(next, 'm1')?.timeSec).toBe(5.001);
  });

  it('shifts by -0.1 s', () => {
    const next = nudgeSyncPoint(makeSong(4, [sp(0, 0), sp(1, 5)]), 1, -0.1);
    expect(pointOf(next, 'm1')?.timeSec).toBe(4.9);
  });

  it('repeated nudges do not accumulate floating-point drift', () => {
    let s = makeSong(4, [sp(0, 0), sp(1, 5)]);
    for (let i = 0; i < 10; i++) s = nudgeSyncPoint(s, 1, 0.001);
    expect(pointOf(s, 'm1')?.timeSec).toBe(5.01);
    for (let i = 0; i < 3; i++) s = nudgeSyncPoint(s, 1, -0.1);
    expect(pointOf(s, 'm1')?.timeSec).toBe(4.71);
  });

  it('clamps to 0 below zero', () => {
    const next = nudgeSyncPoint(makeSong(4, [sp(0, 0.05)]), 0, -0.1);
    expect(pointOf(next, 'm0')?.timeSec).toBe(0);
  });

  it('returns the same object when the clamped result does not change', () => {
    const song = makeSong(4, [sp(0, 0)]);
    expect(nudgeSyncPoint(song, 0, -0.1)).toBe(song);
    expect(nudgeSyncPoint(song, 0, 0)).toBe(song);
  });

  it('keeps the tempo mark of the measure and the other points', () => {
    const song = makeSong(4, [sp(0, 0), sp(2, 5)], { measures: measuresWithTempo(4, 2, 90) });
    const next = nudgeSyncPoint(song, 2, 0.001);
    expect(pointOf(next, 'm2')).toEqual({ measureId: 'm2', timeSec: 5.001 });
    expect(next.syncPoints[0]).toBe(song.syncPoints[0]);
    expect(next.measures).toBe(song.measures);
  });

  it('returns the same object when there is no point at that measure', () => {
    const song = makeSong(4, [sp(0, 0), sp(2, 5)]);
    expect(nudgeSyncPoint(song, 1, 0.001)).toBe(song);
    expect(nudgeSyncPoint(song, -1, 0.001)).toBe(song);
    expect(nudgeSyncPoint(song, 99, 0.001)).toBe(song);
  });
});

// ---------- syncPointsWithIndex ----------

describe('syncPointsWithIndex', () => {
  it('lists points with their measure index in measure order', () => {
    const song = makeSong(5, [sp(3, 9), sp(0, 0), sp(1, 2)]);
    const list = syncPointsWithIndex(song);
    expect(list.map((x) => x.mi)).toEqual([0, 1, 3]);
    expect(list[0].point).toBe(song.syncPoints[1]);
    expect(list[1].point).toBe(song.syncPoints[2]);
    expect(list[2].point).toBe(song.syncPoints[0]);
  });

  it('orders by measure position, not by id', () => {
    const song = makeSong(['z', 'y', 'x'], [
      { measureId: 'x', timeSec: 8 },
      { measureId: 'z', timeSec: 0 },
    ]);
    expect(syncPointsWithIndex(song).map((x) => [x.mi, x.point.measureId])).toEqual([
      [0, 'z'],
      [2, 'x'],
    ]);
  });

  it('ignores points that refer to unknown measure ids', () => {
    const song = makeSong(4, [{ measureId: 'gone', timeSec: 3 }, sp(2, 5), { measureId: 'm9', timeSec: 1 }]);
    expect(syncPointsWithIndex(song)).toEqual([{ mi: 2, point: sp(2, 5) }]);
  });
});

// ---------- bpmFromSyncPoints ----------

describe('bpmFromSyncPoints', () => {
  it('4/4: bar 1 = 10.0 s, bar 33 = 74.0 s → 120', () => {
    expect(bpmFromSyncPoints(makeSong(40, [sp(0, 10), sp(32, 74)]))).toBe(120);
  });

  it('uses the first and last points in measure order (middle points and array order do not matter)', () => {
    expect(bpmFromSyncPoints(makeSong(40, [sp(32, 74), sp(10, 33), sp(0, 10)]))).toBe(120);
  });

  it('6/8: beat = dotted quarter (2 per bar)', () => {
    // 8 bars × 2 beats in 16 s → 60
    expect(bpmFromSyncPoints(makeSong(10, [sp(0, 0), sp(8, 16)], { timeSig: '6/8' }))).toBe(60);
  });

  it('3/4: 3 beats per bar', () => {
    // 4 bars × 3 beats in 6 s → 120
    expect(bpmFromSyncPoints(makeSong(6, [sp(0, 0), sp(4, 6)], { timeSig: '3/4' }))).toBe(120);
  });

  it('rounds to 2 decimals', () => {
    // 3 bars × 4 beats in 7 s → 102.857…
    expect(bpmFromSyncPoints(makeSong(4, [sp(0, 0), sp(3, 7)]))).toBe(102.86);
  });

  it('returns null with fewer than 2 (valid) points', () => {
    expect(bpmFromSyncPoints(makeSong(4, [sp(0, 0)]))).toBeNull();
    expect(bpmFromSyncPoints(makeSong(4, []))).toBeNull();
    expect(bpmFromSyncPoints(makeSong(4, [sp(0, 0), { measureId: 'gone', timeSec: 10 }]))).toBeNull();
  });

  it('returns null for a non-positive interval', () => {
    expect(bpmFromSyncPoints(makeSong(4, [sp(0, 5), sp(3, 5)]))).toBeNull();
    expect(bpmFromSyncPoints(makeSong(4, [sp(0, 5), sp(3, 2)]))).toBeNull();
    // two points on the same measure → 0 bars
    expect(bpmFromSyncPoints(makeSong(4, [sp(1, 0), sp(1, 5)]))).toBeNull();
  });
});
