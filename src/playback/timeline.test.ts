import { describe, expect, it } from 'vitest';
import type { Fret, Measure, Song, StringCell, TabEvent } from '../model/types';
import {
  OPEN_STRING_MIDI,
  buildTimeline,
  firstBeatAtOrAfter,
  firstEventAtOrAfter,
  positionAt,
  timeOfMeasure,
} from './timeline';
import type { Timeline } from './timeline';

// ---------- fixtures (same style as src/model/ops.test.ts) ----------

/** Freeze recursively: any mutation of the input (strict-mode ESM) throws a TypeError. */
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
  return { id, division: 16, chords: [], events: [], ...partial };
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

/**
 * 4/4 @ 120 BPM: 1 bar = 2 s, 1 beat = 0.5 s, 1 tick = 0.125 s.
 * Event times: m0/t0 = 0, m0/t8 = 1, m1/t4 = 2.5, m3/t12 = 7.5
 */
const basic = () =>
  makeSong([
    measure('m0', { events: [notes(0, { 5: 3 }), notes(8, { 0: 0 })] }),
    measure('m1', { events: [notes(4, { 4: 2 })] }),
    measure('m2'),
    measure('m3', { events: [notes(12, { 3: 'x' })] }),
  ]);

const at = (tl: ReturnType<typeof buildTimeline>) => tl.events.map((e) => ({ mi: e.mi, tick: e.tick, time: e.time }));

/** Seconds per tick inside bar mi (bars can have different tempos now). */
const tickSecOf = (tl: Timeline, mi = 0) => tl.barDur[mi] / tl.ticksPerBar;
/** Spacing of the first two metronome beats (both in bar 0). */
const beatSecOf = (tl: Timeline) => tl.beats[1].time - tl.beats[0].time;

// ---------- buildTimeline: tempo ----------

describe('buildTimeline: tempo and bar length', () => {
  it('4/4 at 120 BPM: 2 s per bar, 0.5 s per beat, 0.125 s per tick', () => {
    const tl = buildTimeline(makeSong(4));
    expect(tl).toMatchObject({ ticksPerBar: 16, ticksPerBeat: 4, totalSec: 8 });
    expect(tl.barDur).toEqual([2, 2, 2, 2]);
    expect(tl.barStart).toEqual([0, 2, 4, 6, 8]);
    expect(tickSecOf(tl)).toBe(0.125);
    expect(beatSecOf(tl)).toBe(0.5);
  });

  it('3/4 at 120 BPM: 1.5 s per bar (3 quarter-note beats)', () => {
    const tl = buildTimeline(makeSong(4, { timeSig: '3/4', defaultDivision: 3 }));
    expect(tl).toMatchObject({ ticksPerBar: 12, ticksPerBeat: 4, totalSec: 6 });
    expect(tl.barDur).toEqual([1.5, 1.5, 1.5, 1.5]);
    expect(tl.barStart).toEqual([0, 1.5, 3, 4.5, 6]);
    expect(tickSecOf(tl)).toBe(0.125);
    expect(beatSecOf(tl)).toBe(0.5);
  });

  it('6/8 at 60 BPM: dotted-quarter beat, 2 beats per bar -> 2 s per bar', () => {
    const tl = buildTimeline(makeSong(3, { timeSig: '6/8', bpm: 60, defaultDivision: 2 }));
    expect(tl.barDur).toEqual([2, 2, 2]);
    expect(tl.ticksPerBar).toBe(12);
    expect(tl.ticksPerBeat).toBe(6);
    expect(tickSecOf(tl)).toBeCloseTo(1 / 6, 12);
    expect(beatSecOf(tl)).toBeCloseTo(1, 12);
    expect(tl.totalSec).toBe(6);
  });

  it('6/8 at 120 BPM: 1 s per bar (not 1.5 s like 3/4)', () => {
    const tl = buildTimeline(makeSong(1, { timeSig: '6/8', defaultDivision: 2 }));
    expect(tl.barDur).toEqual([1]);
    expect(beatSecOf(tl)).toBeCloseTo(0.5, 12);
  });

  it('totalSec counts every measure, including empty trailing ones', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1 })] }), measure('m1'), measure('m2')]);
    expect(buildTimeline(s).totalSec).toBe(6);
  });

  it('barStart has one entry per measure plus the song end; totalSec = last entry = sum of barDur', () => {
    const tl = buildTimeline(makeSong(5, { bpm: 90 }));
    expect(tl.barDur).toHaveLength(5);
    expect(tl.barStart).toHaveLength(6);
    expect(tl.barStart[0]).toBe(0);
    expect(tl.totalSec).toBe(tl.barStart[5]);
    expect(tl.totalSec).toBeCloseTo(tl.barDur.reduce((a, b) => a + b, 0), 9);
  });

  it('tempoFactor 0.5 doubles bar length, tick, beat, totalSec, every time and every duration', () => {
    const s = basic();
    const t1 = buildTimeline(s, 1);
    const half = buildTimeline(s, 0.5);
    expect(half.barDur).toEqual([4, 4, 4, 4]);
    expect(half.barStart).toEqual(t1.barStart.map((x) => x * 2));
    expect(tickSecOf(half)).toBe(tickSecOf(t1) * 2);
    expect(beatSecOf(half)).toBe(beatSecOf(t1) * 2);
    expect(half.totalSec).toBe(t1.totalSec * 2);
    expect(half.ticksPerBar).toBe(t1.ticksPerBar);
    expect(half.ticksPerBeat).toBe(t1.ticksPerBeat);
    expect(half.events.map((e) => e.time)).toEqual(t1.events.map((e) => e.time * 2));
    expect(half.events.map((e) => e.duration)).toEqual(t1.events.map((e) => e.duration * 2));
    expect(half.events.map((e) => e.notes)).toEqual(t1.events.map((e) => e.notes));
    expect(half.beats).toEqual(t1.beats.map((b) => ({ time: b.time * 2, accent: b.accent })));
  });

  it('tempoFactor 2 halves the bar; the default factor is 1', () => {
    const s = basic();
    expect(buildTimeline(s, 2).barDur[0]).toBe(1);
    expect(buildTimeline(s)).toEqual(buildTimeline(s, 1));
  });
});

// ---------- buildTimeline: beats ----------

describe('buildTimeline: metronome beats', () => {
  it('4/4: 4 beats per bar, accent on each bar head', () => {
    const tl = buildTimeline(makeSong(2));
    expect(tl.beats).toEqual([
      { time: 0, accent: true },
      { time: 0.5, accent: false },
      { time: 1, accent: false },
      { time: 1.5, accent: false },
      { time: 2, accent: true },
      { time: 2.5, accent: false },
      { time: 3, accent: false },
      { time: 3.5, accent: false },
    ]);
  });

  it('3/4: 3 quarter-note beats per bar', () => {
    const tl = buildTimeline(makeSong(2, { timeSig: '3/4', defaultDivision: 3 }));
    expect(tl.beats.map((b) => b.time)).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
    expect(tl.beats.map((b) => b.accent)).toEqual([true, false, false, true, false, false]);
  });

  it('6/8: 2 dotted-quarter beats per bar', () => {
    const tl = buildTimeline(makeSong(3, { timeSig: '6/8', bpm: 60, defaultDivision: 2 }));
    expect(tl.beats).toHaveLength(6);
    expect(tl.beats.map((b) => b.accent)).toEqual([true, false, true, false, true, false]);
    tl.beats.forEach((b, k) => expect(b.time).toBeCloseTo(k, 12));
  });

  it('beats exist for empty measures and are in strictly increasing time order', () => {
    const tl = buildTimeline(makeSong(6, { bpm: 97.3 }));
    expect(tl.beats).toHaveLength(24);
    for (let k = 1; k < tl.beats.length; k++) expect(tl.beats[k].time).toBeGreaterThan(tl.beats[k - 1].time);
  });

  it('every accented beat is exactly a bar start', () => {
    const tl = buildTimeline(makeSong(5, { bpm: 61 }));
    expect(tl.beats.filter((b) => b.accent).map((b) => b.time)).toEqual(tl.barStart.slice(0, 5));
  });
});

// ---------- buildTimeline: events ----------

describe('buildTimeline: events', () => {
  it('time = (mi * ticksPerBar + tick) * tickSec (4/4)', () => {
    expect(at(buildTimeline(basic()))).toEqual([
      { mi: 0, tick: 0, time: 0 },
      { mi: 0, tick: 8, time: 1 },
      { mi: 1, tick: 4, time: 2.5 },
      { mi: 3, tick: 12, time: 7.5 },
    ]);
  });

  it('uses the 12-tick bar for 3/4', () => {
    const s = makeSong([measure('m0'), measure('m1', { events: [notes(6, { 0: 1 })] })], {
      timeSig: '3/4',
      defaultDivision: 3,
    });
    // (12 + 6) * 0.125
    expect(at(buildTimeline(s))).toEqual([{ mi: 1, tick: 6, time: 2.25 }]);
  });

  it('uses the 12-tick bar and dotted-quarter tempo for 6/8', () => {
    const s = makeSong([measure('m0', { events: [notes(3, { 0: 1 })] }), measure('m1', { events: [notes(6, { 0: 1 })] })], {
      timeSig: '6/8',
      bpm: 60,
      defaultDivision: 2,
    });
    const tl = buildTimeline(s);
    expect(tl.events.map((e) => [e.mi, e.tick])).toEqual([
      [0, 3],
      [1, 6],
    ]);
    expect(tl.events[0].time).toBeCloseTo(0.5, 12); // 3 ticks * 1/6 s
    expect(tl.events[0].duration).toBeCloseTo(1.5, 12); // 9 ticks to bar end
    expect(tl.events[1].time).toBeCloseTo(3, 12); // (12 + 6) * 1/6 s
    expect(tl.events[1].duration).toBeCloseTo(1, 12); // 6 ticks to bar end
  });

  it('duration runs to the next event in the same measure, else to the bar end (never across a bar line)', () => {
    const tl = buildTimeline(basic());
    // m0/t0 -> m0/t8 (8 ticks), m0/t8 -> bar end (8 ticks, although m1 has an event),
    // m1/t4 -> bar end (12 ticks), m3/t12 -> bar end (4 ticks)
    expect(tl.events.map((e) => e.duration)).toEqual([1, 1, 1.5, 0.5]);
  });

  it('an event in the next measure at tick 0 does not shorten the last note of the previous measure', () => {
    const s = makeSong([measure('m0', { events: [notes(12, { 0: 1 })] }), measure('m1', { events: [notes(0, { 0: 1 })] })]);
    const tl = buildTimeline(s);
    expect(tl.events.map((e) => [e.time, e.duration])).toEqual([
      [1.5, 0.5],
      [2, 2],
    ]);
  });

  it('a rest ends the previous notes and produces no TimedEvent', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 1 }), rest(4), notes(8, { 1: 1 }), rest(14)] })]);
    const tl = buildTimeline(s);
    expect(tl.events.map((e) => ({ tick: e.tick, duration: e.duration }))).toEqual([
      { tick: 0, duration: 0.5 }, // 0 -> rest at 4
      { tick: 8, duration: 0.75 }, // 8 -> rest at 14
    ]);
  });

  it('rest-only measures and all-null columns produce no TimedEvent', () => {
    const s = makeSong([
      measure('m0', { events: [rest(0), rest(8)] }),
      measure('m1', { events: [notes(0, {}), notes(4, { 2: 0 })] }),
      measure('m2', { events: [{ tick: 0, type: 'notes', strings: [null, null, null, null, null, null] }] }),
    ]);
    const tl = buildTimeline(s);
    expect(tl.events.map((e) => [e.mi, e.tick])).toEqual([[1, 4]]);
    expect(tl.totalSec).toBe(6);
  });

  it('a song without any notes has no events but still has a length', () => {
    const tl = buildTimeline(makeSong(2));
    expect(tl.events).toEqual([]);
    expect(tl.totalSec).toBe(4);
  });

  it('midi = OPEN_STRING_MIDI[string] + fret; "x" -> midi null; null strings are skipped', () => {
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 0, 2: 'x', 5: 3 }), notes(4, { 0: 24, 3: 7 })] })]);
    const tl = buildTimeline(s);
    expect(tl.events[0].notes).toEqual([
      { string: 0, midi: 64 }, // string 1 (high E) open = E4
      { string: 2, midi: null }, // muted
      { string: 5, midi: 43 }, // string 6 fret 3 = G2
    ]);
    expect(tl.events[1].notes).toEqual([
      { string: 0, midi: 88 }, // 64 + 24
      { string: 3, midi: 57 }, // 50 + 7 = A3
    ]);
  });

  it('open strings follow standard tuning E4 B3 G3 D3 A2 E2 (index 0 = string 1)', () => {
    expect([...OPEN_STRING_MIDI]).toEqual([64, 59, 55, 50, 45, 40]);
    const s = makeSong([measure('m0', { events: [notes(0, { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 })] })]);
    expect(buildTimeline(s).events[0].notes).toEqual([
      { string: 0, midi: 64 },
      { string: 1, midi: 59 },
      { string: 2, midi: 55 },
      { string: 3, midi: 50 },
      { string: 4, midi: 45 },
      { string: 5, midi: 40 },
    ]);
  });

  it('a column with only muted strings is still an event (all midi null)', () => {
    const s = makeSong([measure('m0', { events: [notes(4, { 4: 'x', 5: 'x' })] })]);
    expect(buildTimeline(s).events).toEqual([
      {
        mi: 0,
        tick: 4,
        time: 0.5,
        duration: 1.5,
        notes: [
          { string: 4, midi: null },
          { string: 5, midi: null },
        ],
      },
    ]);
  });

  it('events come out in time order across measures', () => {
    const s = makeSong([
      measure('m0', { events: [notes(0, { 0: 1 }), notes(15, { 0: 1 })] }),
      measure('m1', { events: [notes(0, { 0: 1 }), notes(1, { 0: 1 }), rest(2), notes(9, { 0: 1 })] }),
      measure('m2', { events: [notes(3, { 0: 1 })] }),
    ]);
    const times = buildTimeline(s).events.map((e) => e.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
  });
});

// ---------- positionAt ----------

describe('positionAt', () => {
  const tl = buildTimeline(makeSong(4)); // 4/4 @ 120: 2 s per bar, 0.125 s per tick

  it('0 s is bar 0, tick 0, beat 0', () => {
    expect(positionAt(tl, 0)).toEqual({ mi: 0, tick: 0, beat: 0 });
  });

  it('inside a bar: fractional tick and 0-based beat', () => {
    const p = positionAt(tl, 0.6); // 4.8 ticks
    expect(p.mi).toBe(0);
    expect(p.tick).toBeCloseTo(4.8, 9);
    expect(p.beat).toBe(1);
    expect(positionAt(tl, 3.75)).toEqual({ mi: 1, tick: 14, beat: 3 });
  });

  it('exactly on a bar line belongs to the new bar', () => {
    expect(positionAt(tl, 2)).toEqual({ mi: 1, tick: 0, beat: 0 });
    expect(positionAt(tl, 6)).toEqual({ mi: 3, tick: 0, beat: 0 });
  });

  it('just before a bar line is still the previous bar, last beat', () => {
    const p = positionAt(tl, 1.999);
    expect(p.mi).toBe(0);
    expect(p.tick).toBeCloseTo(15.992, 9);
    expect(p.beat).toBe(3);
  });

  it('exactly on a beat starts that beat', () => {
    expect(positionAt(tl, 2.5)).toEqual({ mi: 1, tick: 4, beat: 1 });
    expect(positionAt(tl, 3.5)).toEqual({ mi: 1, tick: 12, beat: 3 });
  });

  it('negative input clamps to 0', () => {
    expect(positionAt(tl, -1)).toEqual({ mi: 0, tick: 0, beat: 0 });
    expect(positionAt(tl, -0.0001)).toEqual({ mi: 0, tick: 0, beat: 0 });
  });

  it('3/4 at 120 BPM: 12-tick bars, 4-tick beats', () => {
    const t34 = buildTimeline(makeSong(4, { timeSig: '3/4', defaultDivision: 3 }));
    expect(positionAt(t34, 1.5)).toEqual({ mi: 1, tick: 0, beat: 0 });
    expect(positionAt(t34, 2)).toEqual({ mi: 1, tick: 4, beat: 1 });
    expect(positionAt(t34, 2.9)).toMatchObject({ mi: 1, beat: 2 });
  });

  it('6/8 at 60 BPM: 6-tick (dotted-quarter) beats', () => {
    const t68 = buildTimeline(makeSong(4, { timeSig: '6/8', bpm: 60, defaultDivision: 2 }));
    expect(positionAt(t68, 0.9)).toMatchObject({ mi: 0, beat: 0 }); // 5.4 ticks
    expect(positionAt(t68, 1.1)).toMatchObject({ mi: 0, beat: 1 }); // 6.6 ticks
    const p = positionAt(t68, 2.5); // 15 ticks = bar 1, tick 3
    expect(p.mi).toBe(1);
    expect(p.tick).toBeCloseTo(3, 9);
    expect(p.beat).toBe(0);
  });

  it('follows the tempo factor', () => {
    const slow = buildTimeline(makeSong(4), 0.5); // 4 s per bar
    expect(positionAt(slow, 2)).toEqual({ mi: 0, tick: 8, beat: 2 });
    expect(positionAt(slow, 4)).toEqual({ mi: 1, tick: 0, beat: 0 });
  });

  it('maps every bar start (timeOfMeasure) back to that bar for exact tempos', () => {
    const cases = [
      buildTimeline(makeSong(8)),
      buildTimeline(makeSong(8), 0.5),
      buildTimeline(makeSong(8, { timeSig: '3/4', defaultDivision: 3 })),
      buildTimeline(makeSong(8, { timeSig: '6/8', bpm: 60, defaultDivision: 2 })),
    ];
    for (const t of cases) {
      for (let mi = 0; mi < 8; mi++) {
        expect(positionAt(t, timeOfMeasure(t, mi))).toMatchObject({ mi, beat: 0 });
      }
    }
  });

  it('round-trips every event time back to its bar and tick', () => {
    const t = buildTimeline(basic());
    for (const e of t.events) {
      const p = positionAt(t, e.time);
      expect(p.mi).toBe(e.mi);
      expect(p.tick).toBeCloseTo(e.tick, 9);
    }
  });

  // 以前の不具合: timeOfMeasure() は mi * barSec、positionAt() は tickSec で割るため、
  // 90 BPM などで小節の頭が 111.99999… になり前の小節に落ちていた（positionAt で誤差を丸めて修正済み）
  it('maps the exact start of a bar to that bar at any tempo (4/4 @ 90 BPM, bar 7)', () => {
    const t = buildTimeline(makeSong(8, { bpm: 90 }));
    expect(positionAt(t, timeOfMeasure(t, 7))).toMatchObject({ mi: 7, beat: 0 });
  });
});

// ---------- timeOfMeasure ----------

describe('timeOfMeasure', () => {
  it('is barStart[mi] (constant tempo: mi * bar length)', () => {
    const tl = buildTimeline(makeSong(4));
    expect([0, 1, 2, 3].map((mi) => timeOfMeasure(tl, mi))).toEqual([0, 2, 4, 6]);
    expect(timeOfMeasure(tl, 4)).toBe(tl.totalSec);
  });

  it('follows the time signature and the tempo factor', () => {
    expect(timeOfMeasure(buildTimeline(makeSong(4, { timeSig: '3/4', defaultDivision: 3 })), 2)).toBe(3);
    expect(timeOfMeasure(buildTimeline(makeSong(4, { timeSig: '6/8', bpm: 60, defaultDivision: 2 })), 3)).toBe(6);
    expect(timeOfMeasure(buildTimeline(makeSong(4), 0.5), 3)).toBe(12);
  });

  it('equals the time of a note at tick 0 of that measure', () => {
    const tl = buildTimeline(makeSong([measure('m0'), measure('m1'), measure('m2', { events: [notes(0, { 0: 1 })] })]));
    expect(tl.events[0].time).toBe(timeOfMeasure(tl, 2));
  });
});

// ---------- firstEventAtOrAfter ----------

describe('firstEventAtOrAfter', () => {
  const tl = buildTimeline(basic()); // times: [0, 1, 2.5, 7.5]

  it('returns the index of an event exactly at that time', () => {
    expect(firstEventAtOrAfter(tl, 0)).toBe(0);
    expect(firstEventAtOrAfter(tl, 1)).toBe(1);
    expect(firstEventAtOrAfter(tl, 2.5)).toBe(2);
    expect(firstEventAtOrAfter(tl, 7.5)).toBe(3);
  });

  it('returns the next event when the time falls between events', () => {
    expect(firstEventAtOrAfter(tl, 0.5)).toBe(1);
    expect(firstEventAtOrAfter(tl, 1.01)).toBe(2);
    expect(firstEventAtOrAfter(tl, 2)).toBe(2); // bar line without an event
    expect(firstEventAtOrAfter(tl, 3)).toBe(3);
    expect(firstEventAtOrAfter(tl, 7.4999)).toBe(3);
  });

  it('returns 0 for a time before the first event (including negative times)', () => {
    expect(firstEventAtOrAfter(tl, -5)).toBe(0);
    const late = buildTimeline(makeSong([measure('m0'), measure('m1', { events: [notes(4, { 0: 1 })] })]));
    expect(firstEventAtOrAfter(late, 0)).toBe(0);
    expect(firstEventAtOrAfter(late, 2.5)).toBe(0);
  });

  it('returns events.length beyond the last event', () => {
    expect(firstEventAtOrAfter(tl, 7.6)).toBe(tl.events.length);
    expect(firstEventAtOrAfter(tl, tl.totalSec)).toBe(4);
    expect(firstEventAtOrAfter(tl, 1e9)).toBe(4);
  });

  it('tolerates floating-point noise just past an event time', () => {
    expect(firstEventAtOrAfter(tl, 1 + 1e-9)).toBe(1);
    expect(firstEventAtOrAfter(tl, 1 + 1e-3)).toBe(2);
  });

  it('returns 0 for an empty timeline', () => {
    const empty = buildTimeline(makeSong(3));
    expect(empty.events).toHaveLength(0);
    for (const sec of [-1, 0, 1, 100]) expect(firstEventAtOrAfter(empty, sec)).toBe(0);
  });

  it('agrees with a linear scan on a dense timeline (odd and even counts)', () => {
    const dense = (count: number) =>
      buildTimeline(
        makeSong(
          [
            measure('m0', { events: Array.from({ length: count }, (_, k) => notes(k, { 0: k })) }),
            measure('m1', { events: [notes(3, { 1: 1 }), rest(5), notes(11, { 2: 2 })] }),
          ],
          { bpm: 90 },
        ),
      );
    for (const t of [dense(15), dense(16)]) {
      const linear = (sec: number) => {
        const i = t.events.findIndex((e) => e.time >= sec - 1e-6);
        return i === -1 ? t.events.length : i;
      };
      for (let sec = -0.5; sec <= t.totalSec + 0.5; sec += 0.05) {
        expect(firstEventAtOrAfter(t, sec)).toBe(linear(sec));
      }
      for (const e of t.events) expect(firstEventAtOrAfter(t, e.time)).toBe(linear(e.time));
    }
  });
});

// ---------- firstBeatAtOrAfter ----------

describe('firstBeatAtOrAfter', () => {
  const tl = buildTimeline(makeSong(4)); // beats every 0.5 s, 16 beats, ends at 8 s

  it('returns the beat exactly at that time, else the next one', () => {
    expect(firstBeatAtOrAfter(tl, 0)).toBe(0);
    expect(firstBeatAtOrAfter(tl, 0.5)).toBe(1);
    expect(firstBeatAtOrAfter(tl, 0.25)).toBe(1);
    expect(firstBeatAtOrAfter(tl, 2)).toBe(4);
    expect(firstBeatAtOrAfter(tl, 7.5)).toBe(15);
  });

  it('negative times -> 0; past the last beat -> beats.length', () => {
    expect(firstBeatAtOrAfter(tl, -3)).toBe(0);
    expect(firstBeatAtOrAfter(tl, 7.6)).toBe(16);
    expect(firstBeatAtOrAfter(tl, tl.totalSec)).toBe(tl.beats.length);
  });

  it('tolerates floating-point noise just past a beat', () => {
    expect(firstBeatAtOrAfter(tl, 1 + 1e-9)).toBe(2);
    expect(firstBeatAtOrAfter(tl, 1 + 1e-3)).toBe(3);
  });
});

// ---------- tempo changes (Measure.bpm) ----------

/**
 * 4/4, song bpm 120:
 *   m0 @120 (2 s)  0-2     note at t8  -> 1 s
 *   m1 =60  (4 s)  2-6     notes at t4 -> 3 s, t12 -> 5 s   (1 tick = 0.25 s)
 *   m2 (60) (4 s)  6-10    note at t0  -> 6 s
 *   m3 =120 (2 s)  10-12   note at t8  -> 11 s
 */
const tempoSong = () =>
  makeSong([
    measure('m0', { events: [notes(8, { 0: 1 })] }),
    measure('m1', { bpm: 60, events: [notes(4, { 0: 2 }), notes(12, { 0: 3 })] }),
    measure('m2', { events: [notes(0, { 0: 4 })] }),
    measure('m3', { bpm: 120, events: [notes(8, { 0: 5 })] }),
  ]);

describe('buildTimeline: tempo changes', () => {
  it('bar lengths and bar starts follow each bar tempo; totalSec is the sum', () => {
    const tl = buildTimeline(tempoSong());
    expect(tl.barDur).toEqual([2, 4, 4, 2]);
    expect(tl.barStart).toEqual([0, 2, 6, 10, 12]);
    expect(tl.totalSec).toBe(12);
    expect([0, 1, 2, 3, 4].map((mi) => timeOfMeasure(tl, mi))).toEqual([0, 2, 6, 10, 12]);
  });

  it('event times and durations use the tick length of their own bar', () => {
    const tl = buildTimeline(tempoSong());
    expect(tl.events.map((e) => ({ mi: e.mi, tick: e.tick, time: e.time, duration: e.duration }))).toEqual([
      { mi: 0, tick: 8, time: 1, duration: 1 }, // 8 ticks x 0.125
      { mi: 1, tick: 4, time: 3, duration: 2 }, // slower bar: 8 ticks x 0.25
      { mi: 1, tick: 12, time: 5, duration: 1 }, // 4 ticks x 0.25
      { mi: 2, tick: 0, time: 6, duration: 4 }, // still 60 BPM (no mark): whole bar
      { mi: 3, tick: 8, time: 11, duration: 1 }, // back to 120
    ]);
  });

  it('beats: 4 per bar, accent on bar heads, spacing follows the bar tempo', () => {
    const tl = buildTimeline(tempoSong());
    expect(tl.beats.map((b) => b.time)).toEqual([0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10.5, 11, 11.5]);
    expect(tl.beats.filter((b) => b.accent).map((b) => b.time)).toEqual([0, 2, 6, 10]);
    expect(tl.beats.map((b) => b.accent)).toEqual(Array.from({ length: 16 }, (_, k) => k % 4 === 0));
  });

  it('3/4 and 6/8 with a tempo change: beats per bar stay 3 / 2', () => {
    const waltz = buildTimeline(
      makeSong([measure('m0'), measure('m1', { bpm: 60 })], { timeSig: '3/4', defaultDivision: 3 }),
    );
    expect(waltz.barDur).toEqual([1.5, 3]);
    expect(waltz.beats.map((b) => b.time)).toEqual([0, 0.5, 1, 1.5, 2.5, 3.5]);

    const six = buildTimeline(
      makeSong([measure('m0'), measure('m1', { bpm: 120 })], { timeSig: '6/8', bpm: 60, defaultDivision: 2 }),
    );
    expect(six.barDur).toEqual([2, 1]);
    expect(six.beats.map((b) => b.accent)).toEqual([true, false, true, false]);
    expect(six.beats[3].time).toBeCloseTo(2.5, 12);
  });

  it('positionAt across the change: bar / tick / beat', () => {
    const tl = buildTimeline(tempoSong());
    expect(positionAt(tl, 1.5)).toEqual({ mi: 0, tick: 12, beat: 3 });
    expect(positionAt(tl, 2.5)).toEqual({ mi: 1, tick: 2, beat: 0 });
    expect(positionAt(tl, 3)).toEqual({ mi: 1, tick: 4, beat: 1 });
    expect(positionAt(tl, 5.5)).toEqual({ mi: 1, tick: 14, beat: 3 });
    expect(positionAt(tl, 9.75)).toEqual({ mi: 2, tick: 15, beat: 3 });
    expect(positionAt(tl, 11)).toEqual({ mi: 3, tick: 8, beat: 2 });
    const p = positionAt(tl, 1.999);
    expect(p.mi).toBe(0);
    expect(p.beat).toBe(3);
  });

  it('positionAt: exact bar starts belong to the new bar on both sides of a change', () => {
    const tl = buildTimeline(tempoSong());
    expect(positionAt(tl, 2)).toEqual({ mi: 1, tick: 0, beat: 0 });
    expect(positionAt(tl, 6)).toEqual({ mi: 2, tick: 0, beat: 0 });
    expect(positionAt(tl, 10)).toEqual({ mi: 3, tick: 0, beat: 0 });
  });

  it('round-trips every event time and every beat time', () => {
    const tl = buildTimeline(tempoSong());
    for (const e of tl.events) {
      const p = positionAt(tl, e.time);
      expect(p.mi).toBe(e.mi);
      expect(p.tick).toBeCloseTo(e.tick, 9);
    }
    tl.beats.forEach((b, k) => {
      expect(positionAt(tl, b.time), `beat ${k}`).toEqual({ mi: Math.floor(k / 4), tick: (k % 4) * 4, beat: k % 4 });
    });
  });

  it('awkward tempos: every tick of every bar maps back to that bar and tick', () => {
    const tl = buildTimeline(
      makeSong(
        [
          measure('m0'),
          measure('m1'),
          measure('m2', { bpm: 97.3 }),
          measure('m3'),
          measure('m4', { bpm: 61 }),
          measure('m5', { bpm: 133.33 }),
          measure('m6'),
          measure('m7', { bpm: 90 }),
        ],
        { bpm: 90 },
      ),
    );
    for (let mi = 0; mi < 8; mi++) {
      for (let tick = 0; tick < 16; tick++) {
        const t = tl.barStart[mi] + tick * tickSecOf(tl, mi);
        expect(positionAt(tl, t), `bar ${mi} tick ${tick}`).toEqual({ mi, tick, beat: Math.floor(tick / 4) });
      }
    }
  });

  it('tempoFactor scales every bar of a song with tempo changes', () => {
    const t1 = buildTimeline(tempoSong());
    const half = buildTimeline(tempoSong(), 0.5);
    expect(half.barDur).toEqual([4, 8, 8, 4]);
    expect(half.totalSec).toBe(24);
    expect(half.events.map((e) => e.time)).toEqual(t1.events.map((e) => e.time * 2));
    expect(half.events.map((e) => e.duration)).toEqual(t1.events.map((e) => e.duration * 2));
    expect(positionAt(half, 4)).toEqual({ mi: 1, tick: 0, beat: 0 });
    expect(positionAt(half, 6)).toEqual({ mi: 1, tick: 4, beat: 1 });
  });

  it('a mark equal to the tempo already in effect changes nothing', () => {
    const plain = buildTimeline(makeSong([measure('m0', { events: [notes(4, { 0: 1 })] }), measure('m1'), measure('m2')]));
    const redundant = buildTimeline(
      makeSong([measure('m0', { bpm: 120, events: [notes(4, { 0: 1 })] }), measure('m1', { bpm: 120 }), measure('m2')]),
    );
    expect(redundant).toEqual(plain);
  });

  it('firstBeatAtOrAfter across the change', () => {
    const tl = buildTimeline(tempoSong());
    expect(firstBeatAtOrAfter(tl, 2)).toBe(4);
    expect(firstBeatAtOrAfter(tl, 2 + 1e-9)).toBe(4);
    expect(firstBeatAtOrAfter(tl, 2.1)).toBe(5);
    expect(firstBeatAtOrAfter(tl, 5.5)).toBe(8);
    expect(firstBeatAtOrAfter(tl, 9.5)).toBe(12);
    expect(firstBeatAtOrAfter(tl, 11.6)).toBe(16);
  });

  it('firstEventAtOrAfter across the change', () => {
    const tl = buildTimeline(tempoSong()); // times [1, 3, 5, 6, 11]
    expect(firstEventAtOrAfter(tl, 2)).toBe(1);
    expect(firstEventAtOrAfter(tl, 5)).toBe(2);
    expect(firstEventAtOrAfter(tl, 5.5)).toBe(3);
    expect(firstEventAtOrAfter(tl, 7)).toBe(4);
  });

  // 不具合: positionAt の beat が小節の拍数を超える（4/4 で beat = 4）。
  // player.ts は positionAt(tl, min(now, totalSec - 1e-6)) で呼ぶので、最後の小節が 4 秒より長い
  // （遅いテンポ変更や 0.5 倍速）と、曲の終わりで必ず「5拍目」になる。
  // 原因: timeline.ts の positionAt は tick を ticksPerBar 未満に抑えるが、beat は snap(tick / ticksPerBeat)
  // を floor するので、tick が 16 に 4e-6 以内まで近いと 4 に丸められる。
  it('beat stays inside the bar at the end of a slow last bar (as the player queries it)', () => {
    const tl = buildTimeline(makeSong([measure('m0'), measure('m1', { bpm: 50 })])); // last bar = 4.8 s
    const p = positionAt(tl, tl.totalSec - 1e-6);
    expect(p.mi).toBe(1);
    expect(p.tick).toBeLessThan(16);
    expect(p.beat).toBe(3);
  });
});
