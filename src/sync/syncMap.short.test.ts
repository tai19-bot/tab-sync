/** buildSyncMap / positionAt / timeOfPosition with short measures. */
import { describe, expect, it } from 'vitest';
import type { Measure, Song, SyncPoint } from '../model/types';
import { buildSyncMap, endOfMeasure, positionAt, timeOfPosition } from './syncMap';
import type { SyncMap } from './syncMap';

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

function makeSong(parts: Partial<Measure>[], syncPoints: SyncPoint[], over: Partial<Song> = {}): Song {
  return deepFreeze<Song>({
    id: 'song',
    schemaVersion: 1,
    title: 't',
    artist: 'a',
    timeSig: '4/4',
    bpm: 120,
    defaultDivision: 4,
    youtube: null,
    syncPoints,
    measures: parts.map((p, i) => measure(`m${i}`, p)),
    createdAt: 0,
    updatedAt: 0,
    ...over,
  });
}

const sp = (mi: number, timeSec: number): SyncPoint => ({ measureId: `m${mi}`, timeSec });

function expectBar(map: SyncMap, t: number, mi: number, tick: number, beat: number) {
  const p = positionAt(map, t);
  expect(p.kind).toBe('bar');
  if (p.kind !== 'bar') return;
  expect(p.mi).toBe(mi);
  expect(p.tick).toBeCloseTo(tick, 6);
  expect(p.beat).toBe(beat);
}

describe('syncMap with a one-beat pickup (4/4 @ 120), sync point on bar 1 @ 10 s', () => {
  const map = buildSyncMap(makeSong([{ lengthTicks: 4 }, {}, {}, {}], [sp(1, 10)]));

  it('bar 0 starts 0.5 s before bar 1', () => {
    expect(map.barTicks).toEqual([4, 16, 16, 16]);
    expect(map.barDur).toEqual([0.5, 2, 2, 2]);
    expect(map.barStart).toEqual([9.5, 10, 12, 14]);
    expect(endOfMeasure(map, 0)).toBe(10);
  });

  it('positionAt before / inside / after the pickup', () => {
    expect(positionAt(map, 9)).toEqual({ kind: 'before', secToNext: 0.5 });
    expectBar(map, 9.5, 0, 0, 0);
    expectBar(map, 9.75, 0, 2, 0);
    expectBar(map, 10, 1, 0, 0);
    expectBar(map, 11, 1, 8, 2);
    expectBar(map, 12, 2, 0, 0);
    expect(positionAt(map, 16.5)).toEqual({ kind: 'after' });
  });

  it('just before bar 1: still bar 0 and beat 0 (never beat 1 of a 1-beat bar)', () => {
    const p = positionAt(map, 10 - 1e-5);
    expect(p).toMatchObject({ kind: 'bar', mi: 0, beat: 0 });
    if (p.kind === 'bar') {
      expect(p.tick).toBeLessThan(4);
      expect(p.tick).toBeGreaterThan(3.99);
    }
    // within the 1e-6 tolerance it already counts as the head of bar 1
    expect(positionAt(map, 10 - 5e-7)).toMatchObject({ kind: 'bar', mi: 1, tick: 0, beat: 0 });
  });

  it('timeOfPosition uses the pickup length', () => {
    expect(timeOfPosition(map, 0)).toBe(9.5);
    expect(timeOfPosition(map, 0, 2)).toBe(9.75);
    expect(timeOfPosition(map, 0, 4)).toBe(10);
    expect(timeOfPosition(map, 1, 8)).toBe(11);
    expect(timeOfPosition(map, 2, 4)).toBe(12.5);
  });

  it('timeOfPosition -> positionAt round-trips', () => {
    for (let mi = 0; mi < 4; mi++) {
      for (let tick = 0; tick < map.barTicks[mi]; tick++) expectBar(map, timeOfPosition(map, mi, tick), mi, tick, Math.floor(tick / 4));
    }
  });

  it('beat never exceeds the measure (sweep)', () => {
    for (let t = 9.5; t < 16; t += 0.01) {
      const p = positionAt(map, t);
      if (p.kind !== 'bar') continue;
      expect(p.tick).toBeLessThan(map.barTicks[p.mi]);
      expect(p.beat).toBeLessThanOrEqual(Math.ceil(map.barTicks[p.mi] / map.ticksPerBeat) - 1);
    }
  });
});

describe('syncMap with a pickup and the sync point on bar 0', () => {
  it('bar 1 starts 0.5 s after bar 0', () => {
    const map = buildSyncMap(makeSong([{ lengthTicks: 4 }, {}, {}], [sp(0, 3)]));
    expect(map.barStart).toEqual([3, 3.5, 5.5]);
    expectBar(map, 3.25, 0, 2, 0);
    expectBar(map, 3.5, 1, 0, 0);
  });
});

describe('syncMap with a 2-beat bar mid-song', () => {
  it('without a later sync point: the next bar starts after 1 s', () => {
    const map = buildSyncMap(makeSong([{}, { lengthTicks: 8 }, {}], [sp(0, 0)]));
    expect(map.barStart).toEqual([0, 2, 3]);
    expectBar(map, 2.5, 1, 4, 1);
    expectBar(map, 3, 2, 0, 0);
  });

  it('with a later sync point: the gap starts at the end of the short bar', () => {
    const map = buildSyncMap(makeSong([{}, { lengthTicks: 8 }, {}], [sp(0, 0), sp(2, 10)]));
    expect(map.barStart).toEqual([0, 2, 10]);
    expect(endOfMeasure(map, 1)).toBe(3);
    expectBar(map, 2.5, 1, 4, 1);
    const p = positionAt(map, 2.9999);
    expect(p).toMatchObject({ kind: 'bar', mi: 1, beat: 1 });
    expect(positionAt(map, 3)).toEqual({ kind: 'gap', nextMi: 2, secToNext: 7 });
    expect(positionAt(map, 5)).toEqual({ kind: 'gap', nextMi: 2, secToNext: 5 });
    expectBar(map, 10, 2, 0, 0);
  });
});

describe('syncMap 6/8 with a one-eighth pickup (@ 60)', () => {
  const map = buildSyncMap(
    makeSong([{ division: 6, lengthTicks: 2 }, { division: 6 }, { division: 6 }], [sp(1, 5)], {
      timeSig: '6/8',
      bpm: 60,
      defaultDivision: 6,
    }),
  );

  it('bar 0 starts 1/3 s before bar 1', () => {
    expect(map.barTicks).toEqual([2, 12, 12]);
    expect(map.barStart[0]).toBeCloseTo(5 - 1 / 3, 12);
    expect(timeOfPosition(map, 0, 1)).toBeCloseTo(5 - 1 / 6, 12);
  });

  it('positionAt in the pickup and bar 1', () => {
    expectBar(map, 5 - 1 / 6, 0, 1, 0);
    expectBar(map, 5, 1, 0, 0);
    expectBar(map, 6, 1, 6, 1);
    expect(positionAt(map, 4.5)).toMatchObject({ kind: 'before' });
  });
});
