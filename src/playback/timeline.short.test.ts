/** buildTimeline / positionAt with short measures (pickup, 2-beat bar, 6/8 eighth pickup). */
import { describe, expect, it } from 'vitest';
import type { Fret, Measure, Song, StringCell, TabEvent } from '../model/types';
import { OPEN_STRING_MIDI, buildTimeline, firstBeatAtOrAfter, firstEventAtOrAfter, positionAt, timeOfMeasure } from './timeline';
import type { Timeline } from './timeline';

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
const notes = (tick: number, map: Record<number, Fret> = { 0: 0 }): TabEvent => ({ tick, type: 'notes', strings: strs(map) });
const rest = (tick: number): TabEvent => ({ tick, type: 'rest' });

function measure(id: string, partial: Partial<Measure> = {}): Measure {
  return { id, division: 4, chords: [], events: [], ...partial };
}

function makeSong(parts: Partial<Measure>[], over: Partial<Song> = {}): Song {
  const measures = parts.map((p, i) => measure(`m${i}`, p));
  return deepFreeze<Song>({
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
  });
}

/** beat may never be outside the measure (e.g. "beat 2" of a 1-beat pickup) and tick stays inside its length */
function expectInsideMeasure(tl: Timeline, sec: number) {
  const p = positionAt(tl, sec);
  const len = tl.barTicks[p.mi];
  expect(p.tick).toBeGreaterThanOrEqual(0);
  expect(p.tick).toBeLessThan(len);
  expect(p.beat).toBeGreaterThanOrEqual(0);
  expect(p.beat).toBeLessThanOrEqual(Math.ceil(len / tl.ticksPerBeat) - 1);
}

/** 4/4 @ 120: one-beat pickup (0.5 s), then full bars of 2 s */
const pickupSong = () =>
  makeSong([{ lengthTicks: 4, events: [notes(0, { 0: 3 })] }, { events: [notes(0), notes(4)] }, {}]);

describe('buildTimeline with a one-beat pickup (4/4 @ 120)', () => {
  it('bar timing: the pickup lasts 0.5 s', () => {
    const tl = buildTimeline(pickupSong());
    expect(tl.barTicks).toEqual([4, 16, 16]);
    expect(tl.barDur).toEqual([0.5, 2, 2]);
    expect(tl.barStart).toEqual([0, 0.5, 2.5, 4.5]);
    expect(tl.totalSec).toBe(4.5);
    expect(tl.ticksPerBar).toBe(16);
    expect(timeOfMeasure(tl, 1)).toBe(0.5);
  });

  it('event times after the pickup are shifted by 0.5 s', () => {
    const tl = buildTimeline(pickupSong());
    expect(tl.events.map((e) => [e.mi, e.tick, e.time, e.duration])).toEqual([
      [0, 0, 0, 0.5],
      [1, 0, 0.5, 0.5],
      [1, 4, 1, 1.5],
    ]);
    expect(tl.events[0].notes).toEqual([{ string: 0, midi: OPEN_STRING_MIDI[0] + 3 }]);
  });

  it('beats: one accented beat in the pickup, then 4 per bar', () => {
    const tl = buildTimeline(pickupSong());
    expect(tl.beats.map((b) => b.time)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]);
    expect(tl.beats.map((b) => b.accent)).toEqual([true, true, false, false, false, true, false, false, false]);
    expect(firstBeatAtOrAfter(tl, 0.5)).toBe(1);
    expect(firstEventAtOrAfter(tl, 0.5)).toBe(1);
    expect(firstEventAtOrAfter(tl, 0.6)).toBe(2);
  });

  it('tempoFactor 0.5 doubles the pickup too', () => {
    const tl = buildTimeline(pickupSong(), 0.5);
    expect(tl.barDur).toEqual([1, 4, 4]);
    expect(tl.events.map((e) => e.time)).toEqual([0, 1, 2]);
    expect(tl.events[0].duration).toBe(1);
  });

  it('events at or beyond the measure length are not played; durations stop at the measure end', () => {
    // in-memory inconsistent data: notes at tick 8 inside a 4-tick pickup
    const tl = buildTimeline(makeSong([{ lengthTicks: 4, events: [notes(0), notes(8)] }, {}]));
    expect(tl.events).toHaveLength(1);
    expect(tl.events[0]).toMatchObject({ mi: 0, tick: 0, time: 0, duration: 0.5 });
  });

  it('16th pickup events: each lasts until the next event, the last until the end of the pickup', () => {
    const tl = buildTimeline(makeSong([{ division: 16, lengthTicks: 4, events: [notes(1), rest(2), notes(3)] }, {}]));
    expect(tl.events.map((e) => [e.tick, e.time, e.duration])).toEqual([
      [1, 0.125, 0.125],
      [3, 0.375, 0.125],
    ]);
  });
});

describe('positionAt with a pickup', () => {
  const tl = buildTimeline(pickupSong());

  it('inside the pickup', () => {
    expect(positionAt(tl, 0)).toEqual({ mi: 0, tick: 0, beat: 0 });
    expect(positionAt(tl, 0.25)).toEqual({ mi: 0, tick: 2, beat: 0 });
  });

  it('just before the end of the pickup: still bar 0, beat 0 (never beat 1)', () => {
    const p = positionAt(tl, 0.4999999);
    expect(p.mi).toBe(0);
    expect(p.beat).toBe(0);
    expect(p.tick).toBeLessThan(4);
    expect(p.tick).toBeGreaterThan(3.99);
  });

  it('after the pickup', () => {
    expect(positionAt(tl, 0.5)).toEqual({ mi: 1, tick: 0, beat: 0 });
    expect(positionAt(tl, 1)).toEqual({ mi: 1, tick: 4, beat: 1 });
    expect(positionAt(tl, 2)).toEqual({ mi: 1, tick: 12, beat: 3 });
    expect(positionAt(tl, 2.5)).toEqual({ mi: 2, tick: 0, beat: 0 });
  });

  it('past the end: last bar, last beat', () => {
    const p = positionAt(tl, 100);
    expect(p.mi).toBe(2);
    expect(p.beat).toBe(3);
  });

  it('a song ending with a 1-beat bar: past the end is beat 0 of that bar', () => {
    const t2 = buildTimeline(makeSong([{}, { lengthTicks: 4 }]));
    const p = positionAt(t2, 100);
    expect(p.mi).toBe(1);
    expect(p.beat).toBe(0);
    expect(p.tick).toBeLessThan(4);
  });

  it('beat never exceeds the measure (sweep)', () => {
    for (let t = 0; t <= tl.totalSec + 0.5; t += 0.01) expectInsideMeasure(tl, t);
    for (const t of tl.barStart) {
      expectInsideMeasure(tl, t - 1e-7);
      expectInsideMeasure(tl, t);
    }
  });
});

describe('2-beat bar mid-song (4/4 @ 120)', () => {
  const song = makeSong([{}, { lengthTicks: 8, events: [notes(4)] }, { events: [notes(0)] }]);
  const tl = buildTimeline(song);

  it('timing', () => {
    expect(tl.barStart).toEqual([0, 2, 3, 5]);
    expect(tl.events.map((e) => [e.mi, e.tick, e.time, e.duration])).toEqual([
      [1, 4, 2.5, 0.5],
      [2, 0, 3, 2],
    ]);
    expect(tl.beats.map((b) => b.time)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5]);
    expect(tl.beats.filter((b) => b.accent).map((b) => b.time)).toEqual([0, 2, 3]);
  });

  it('positionAt', () => {
    expect(positionAt(tl, 2.5)).toEqual({ mi: 1, tick: 4, beat: 1 });
    const p = positionAt(tl, 2.9999999);
    expect(p.mi).toBe(1);
    expect(p.beat).toBe(1);
    expect(positionAt(tl, 3)).toEqual({ mi: 2, tick: 0, beat: 0 });
    for (let t = 0; t <= tl.totalSec; t += 0.01) expectInsideMeasure(tl, t);
  });

  it('with a tempo change on the short bar', () => {
    const t2 = buildTimeline(makeSong([{}, { lengthTicks: 8, bpm: 60 }, {}]));
    expect(t2.barDur).toEqual([2, 2, 4]);
    expect(t2.beats.map((b) => b.time)).toEqual([0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 7]);
  });
});

describe('6/8 with a one-eighth pickup (@ 60: dotted quarter = 1 s)', () => {
  const song = makeSong([{ division: 6, lengthTicks: 2, events: [notes(0)] }, { division: 6, events: [notes(0)] }], {
    timeSig: '6/8',
    bpm: 60,
    defaultDivision: 6,
  });
  const tl = buildTimeline(song);

  it('timing', () => {
    expect(tl.barTicks).toEqual([2, 12]);
    expect(tl.barDur[0]).toBeCloseTo(1 / 3, 12);
    expect(tl.barStart[1]).toBeCloseTo(1 / 3, 12);
    expect(tl.events).toHaveLength(2);
    expect(tl.events[0].duration).toBeCloseTo(1 / 3, 12);
    expect(tl.events[1].time).toBeCloseTo(1 / 3, 12);
    expect(tl.events[1].duration).toBeCloseTo(2, 12);
  });

  it('beats: one in the pickup, two dotted-quarter beats per full bar', () => {
    expect(tl.beats).toHaveLength(3);
    expect(tl.beats[0]).toEqual({ time: 0, accent: true });
    expect(tl.beats[1].time).toBeCloseTo(1 / 3, 12);
    expect(tl.beats[1].accent).toBe(true);
    expect(tl.beats[2].time).toBeCloseTo(4 / 3, 12);
    expect(tl.beats[2].accent).toBe(false);
  });

  it('positionAt', () => {
    const p = positionAt(tl, 1 / 6);
    expect(p.mi).toBe(0);
    expect(p.tick).toBeCloseTo(1, 9);
    expect(p.beat).toBe(0);
    expect(positionAt(tl, 1 / 3 + 1)).toMatchObject({ mi: 1, beat: 1 });
    for (let t = 0; t <= tl.totalSec + 0.2; t += 0.01) expectInsideMeasure(tl, t);
  });

  it('a 6/8 bar of 4 eighths has 2 beats (the second one partial) and beat stays <= 1', () => {
    const t2 = buildTimeline(
      makeSong([{ division: 6, lengthTicks: 8 }, { division: 6 }], { timeSig: '6/8', bpm: 60, defaultDivision: 6 }),
    );
    expect(t2.beats.filter((b) => b.time < t2.barStart[1] - 1e-9)).toHaveLength(2);
    const p = positionAt(t2, t2.barStart[1] - 1e-7);
    expect(p).toMatchObject({ mi: 0, beat: 1 });
    for (let t = 0; t <= t2.totalSec; t += 0.01) expectInsideMeasure(t2, t);
  });
});

describe('3/4 with a 2-beat bar', () => {
  it('has 2 beats', () => {
    const tl = buildTimeline(
      makeSong([{ division: 3, lengthTicks: 8 }, { division: 3 }], { timeSig: '3/4', defaultDivision: 3 }),
    );
    expect(tl.barDur).toEqual([1, 1.5]);
    expect(tl.beats.map((b) => b.time)).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(positionAt(tl, 0.9999999)).toMatchObject({ mi: 0, beat: 1 });
  });
});
