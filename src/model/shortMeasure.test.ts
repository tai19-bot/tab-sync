/**
 * Short measures (pickup / anacrusis, or a shorter bar mid-song):
 * time.ts helpers, cursor movement, setMeasureLength / countBeyondLength, changeTimeSig,
 * barDurations / barTickLengths, ticksBetween, deleteMeasures with a pickup.
 */
import { describe, expect, it } from 'vitest';
import { ticksBetween } from './chordTimeline';
import { clampCursor, nextStep, prevStep, type Cursor } from './cursor';
import { changeTimeSig, countBeyondLength, deleteMeasures, setMeasureLength } from './ops';
import { barDurations, barStartTimes, barTickLengths } from './tempo';
import { lastStepTick, lengthLabel, lengthOptions, measureStepTicks, measureTicks, ticksPerBar } from './time';
import type { ChordMark, Measure, Song, TabEvent, TimeSig } from './types';

// ---------- fixtures ----------

/** Freeze recursively: any mutation of the input (strict-mode ESM) throws a TypeError. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const n = (tick: number, fret = 1): TabEvent => ({ tick, type: 'notes', strings: [fret, null, null, null, null, null] });
const ch = (tick: number, name: string): ChordMark => ({ tick, name });

function measure(id: string, partial: Partial<Measure> = {}): Measure {
  return { id, division: 4, chords: [], events: [], ...partial };
}

/** measures given as partials; ids m0..m{n-1} */
function makeSong(parts: Partial<Measure>[], over: Partial<Song> = {}): Song {
  const measures = parts.map((p, i) => measure(`m${i}`, p));
  const song: Song = {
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
  };
  return deepFreeze(song);
}

const cur = (mi: number, tick: number, string = 0): Cursor => ({ mi, tick, string });

// ---------- time.ts ----------

describe('measureTicks', () => {
  it('is the full bar when there is no lengthTicks', () => {
    expect(measureTicks('4/4', {})).toBe(16);
    expect(measureTicks('3/4', {})).toBe(12);
    expect(measureTicks('6/8', {})).toBe(12);
  });

  it.each<[TimeSig, number]>([
    ['4/4', 4],
    ['4/4', 8],
    ['4/4', 12],
    ['4/4', 1],
    ['4/4', 15],
    ['3/4', 4],
    ['3/4', 8],
    ['6/8', 2],
    ['6/8', 10],
  ])('%s with lengthTicks %i -> that length', (ts, l) => {
    expect(measureTicks(ts, { lengthTicks: l })).toBe(l);
  });

  it.each<[TimeSig, number]>([
    ['4/4', 16],
    ['4/4', 20],
    ['3/4', 12],
    ['3/4', 14],
    ['6/8', 12],
    ['4/4', 0],
    ['4/4', -4],
    ['4/4', 2.5],
    ['4/4', Number.NaN],
    ['4/4', Number.POSITIVE_INFINITY],
  ])('%s with invalid / >= full lengthTicks %s -> full bar', (ts, l) => {
    expect(measureTicks(ts, { lengthTicks: l })).toBe(ticksPerBar(ts));
  });
});

describe('measureStepTicks', () => {
  it('is the normal grid step for a full measure', () => {
    expect(measureStepTicks('4/4', { division: 4 })).toBe(4);
    expect(measureStepTicks('4/4', { division: 16 })).toBe(1);
    expect(measureStepTicks('4/4', { division: 1 })).toBe(16);
    expect(measureStepTicks('3/4', { division: 3 })).toBe(4);
    expect(measureStepTicks('6/8', { division: 2 })).toBe(6);
  });

  it('never exceeds the measure length', () => {
    expect(measureStepTicks('4/4', { division: 4, lengthTicks: 4 })).toBe(4);
    expect(measureStepTicks('4/4', { division: 16, lengthTicks: 4 })).toBe(1);
    expect(measureStepTicks('4/4', { division: 1, lengthTicks: 4 })).toBe(4);
    expect(measureStepTicks('4/4', { division: 2, lengthTicks: 4 })).toBe(4);
    expect(measureStepTicks('4/4', { division: 2, lengthTicks: 12 })).toBe(8);
    expect(measureStepTicks('4/4', { division: 1, lengthTicks: 8 })).toBe(8);
    expect(measureStepTicks('3/4', { division: 1, lengthTicks: 8 })).toBe(8);
    expect(measureStepTicks('6/8', { division: 2, lengthTicks: 2 })).toBe(2);
    expect(measureStepTicks('6/8', { division: 6, lengthTicks: 2 })).toBe(2);
    expect(measureStepTicks('6/8', { division: 12, lengthTicks: 2 })).toBe(1);
    expect(measureStepTicks('6/8', { division: 2, lengthTicks: 10 })).toBe(6);
  });
});

describe('lastStepTick', () => {
  it('full measures: the last grid cell', () => {
    expect(lastStepTick('4/4', { division: 4 })).toBe(12);
    expect(lastStepTick('4/4', { division: 16 })).toBe(15);
    expect(lastStepTick('4/4', { division: 1 })).toBe(0);
    expect(lastStepTick('3/4', { division: 3 })).toBe(8);
    expect(lastStepTick('6/8', { division: 2 })).toBe(6);
  });

  it('short measures: the last cell that starts inside the length', () => {
    expect(lastStepTick('4/4', { division: 4, lengthTicks: 4 })).toBe(0);
    expect(lastStepTick('4/4', { division: 16, lengthTicks: 4 })).toBe(3);
    expect(lastStepTick('4/4', { division: 4, lengthTicks: 8 })).toBe(4);
    expect(lastStepTick('4/4', { division: 2, lengthTicks: 12 })).toBe(8);
    expect(lastStepTick('4/4', { division: 1, lengthTicks: 12 })).toBe(0);
    expect(lastStepTick('6/8', { division: 2, lengthTicks: 2 })).toBe(0);
    expect(lastStepTick('6/8', { division: 12, lengthTicks: 2 })).toBe(1);
    expect(lastStepTick('6/8', { division: 2, lengthTicks: 10 })).toBe(6);
    expect(lastStepTick('6/8', { division: 6, lengthTicks: 10 })).toBe(8);
  });

  it('is always < measureTicks and a multiple of measureStepTicks', () => {
    for (const ts of ['4/4', '3/4', '6/8'] as TimeSig[]) {
      const divs = ts === '4/4' ? [1, 2, 4, 8, 16] : ts === '3/4' ? [1, 3, 6, 12] : [1, 2, 6, 12];
      for (const division of divs) {
        for (const lengthTicks of lengthOptions(ts)) {
          const m = { division, lengthTicks };
          const last = lastStepTick(ts, m);
          expect(last).toBeGreaterThanOrEqual(0);
          expect(last).toBeLessThan(measureTicks(ts, m));
          expect(last % measureStepTicks(ts, m)).toBe(0);
          // the next cell would be outside the measure
          expect(last + measureStepTicks(ts, m)).toBeGreaterThanOrEqual(measureTicks(ts, m));
        }
      }
    }
  });
});

describe('lengthOptions / lengthLabel', () => {
  it('beat units for 4/4 and 3/4, eighth units for 6/8; last option is the full bar', () => {
    expect(lengthOptions('4/4')).toEqual([4, 8, 12, 16]);
    expect(lengthOptions('3/4')).toEqual([4, 8, 12]);
    expect(lengthOptions('6/8')).toEqual([2, 4, 6, 8, 10, 12]);
    for (const ts of ['4/4', '3/4', '6/8'] as TimeSig[]) {
      const opts = lengthOptions(ts);
      expect(opts[opts.length - 1]).toBe(ticksPerBar(ts));
    }
  });

  it('labels', () => {
    expect(lengthLabel('4/4', 4)).toBe('1拍');
    expect(lengthLabel('4/4', 8)).toBe('2拍');
    expect(lengthLabel('4/4', 12)).toBe('3拍');
    expect(lengthLabel('4/4', 16)).toBe('4拍');
    expect(lengthLabel('3/4', 4)).toBe('1拍');
    expect(lengthLabel('3/4', 12)).toBe('3拍');
    expect(lengthLabel('6/8', 2)).toBe('8分×1');
    expect(lengthLabel('6/8', 10)).toBe('8分×5');
    expect(lengthLabel('6/8', 12)).toBe('8分×6');
  });
});

// ---------- cursor ----------

describe('cursor: 1-beat pickup at bar 0 (4/4, division 4)', () => {
  const song = makeSong([{ lengthTicks: 4 }, {}, {}, {}]);

  it('clampCursor keeps the cursor on the single cell of the pickup', () => {
    expect(clampCursor(song, cur(0, 8, 2))).toEqual(cur(0, 0, 2));
    expect(clampCursor(song, cur(0, 15))).toEqual(cur(0, 0));
    expect(clampCursor(song, cur(0, 3))).toEqual(cur(0, 0));
    expect(clampCursor(song, cur(1, 12))).toEqual(cur(1, 12));
  });

  it('nextStep from the pickup goes straight to bar 1', () => {
    expect(nextStep(song, cur(0, 0))).toEqual({ cursor: cur(1, 0), needsAppend: false });
  });

  it('prevStep from bar 1 lands on the (only) cell of the pickup; stays at the very start', () => {
    expect(prevStep(song, cur(1, 0))).toEqual(cur(0, 0));
    expect(prevStep(song, cur(0, 0))).toEqual(cur(0, 0));
  });

  it('keeps the string', () => {
    expect(nextStep(song, cur(0, 0, 4)).cursor.string).toBe(4);
    expect(prevStep(song, cur(1, 0, 5)).string).toBe(5);
  });
});

describe('cursor: 1-beat pickup at bar 0 (4/4, division 16)', () => {
  const song = makeSong([{ division: 16, lengthTicks: 4 }, { division: 16 }, {}]);

  it('the pickup has four 16th cells 0..3', () => {
    const visited: [number, number][] = [];
    let c = cur(0, 0);
    for (let i = 0; i < 5; i++) {
      visited.push([c.mi, c.tick]);
      c = nextStep(song, c).cursor;
    }
    expect(visited).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [0, 3],
      [1, 0],
    ]);
  });

  it('clampCursor clamps to tick 3', () => {
    expect(clampCursor(song, cur(0, 12))).toEqual(cur(0, 3));
    expect(clampCursor(song, cur(0, 4))).toEqual(cur(0, 3));
    expect(clampCursor(song, cur(0, 2))).toEqual(cur(0, 2));
  });

  it('prevStep into the pickup lands on its last cell (tick 3)', () => {
    expect(prevStep(song, cur(1, 0))).toEqual(cur(0, 3));
    expect(prevStep(song, cur(0, 3))).toEqual(cur(0, 2));
  });
});

describe('cursor: 2-beat bar mid-song (4/4)', () => {
  const song = makeSong([{}, { lengthTicks: 8 }, {}]);

  it('walks 0, 4 then leaves the short bar', () => {
    expect(nextStep(song, cur(0, 12))).toEqual({ cursor: cur(1, 0), needsAppend: false });
    expect(nextStep(song, cur(1, 0))).toEqual({ cursor: cur(1, 4), needsAppend: false });
    expect(nextStep(song, cur(1, 4))).toEqual({ cursor: cur(2, 0), needsAppend: false });
  });

  it('prevStep into the short bar lands on tick 4 (its last cell), not 12', () => {
    expect(prevStep(song, cur(2, 0))).toEqual(cur(1, 4));
    expect(prevStep(song, cur(1, 4))).toEqual(cur(1, 0));
    expect(prevStep(song, cur(1, 0))).toEqual(cur(0, 12));
  });

  it('clampCursor', () => {
    expect(clampCursor(song, cur(1, 12))).toEqual(cur(1, 4));
    expect(clampCursor(song, cur(1, 7))).toEqual(cur(1, 4));
    expect(clampCursor(song, cur(1, 5))).toEqual(cur(1, 4));
  });

  it('division 16: prevStep lands on tick 7', () => {
    const s16 = makeSong([{}, { division: 16, lengthTicks: 8 }, {}]);
    expect(prevStep(s16, cur(2, 0))).toEqual(cur(1, 7));
    expect(nextStep(s16, cur(1, 7))).toEqual({ cursor: cur(2, 0), needsAppend: false });
  });

  it('division 1 (whole bar) in a 2-beat bar: one cell at 0', () => {
    const s1 = makeSong([{}, { division: 1, lengthTicks: 8 }, {}]);
    expect(nextStep(s1, cur(1, 0))).toEqual({ cursor: cur(2, 0), needsAppend: false });
    expect(prevStep(s1, cur(2, 0))).toEqual(cur(1, 0));
    expect(clampCursor(s1, cur(1, 12))).toEqual(cur(1, 0));
  });

  it('a short LAST bar: nextStep from its last cell asks for a new bar', () => {
    const s = makeSong([{}, { lengthTicks: 8 }]);
    expect(nextStep(s, cur(1, 4))).toEqual({ cursor: cur(2, 0), needsAppend: true });
  });
});

describe('cursor: 6/8 with a one-eighth pickup', () => {
  it('division 6 (8th grid): one cell, next goes to bar 1, prev from bar 1 lands on tick 0', () => {
    const song = makeSong([{ division: 6, lengthTicks: 2 }, { division: 6 }], { timeSig: '6/8', defaultDivision: 6 });
    expect(nextStep(song, cur(0, 0))).toEqual({ cursor: cur(1, 0), needsAppend: false });
    expect(prevStep(song, cur(1, 0))).toEqual(cur(0, 0));
    expect(clampCursor(song, cur(0, 10))).toEqual(cur(0, 0));
    // bar 1 is a full 6/8 bar: last cell 10
    expect(clampCursor(song, cur(1, 11))).toEqual(cur(1, 10));
    expect(prevStep(song, cur(1, 2))).toEqual(cur(1, 0));
  });

  it('division 2 (dotted-quarter grid): the step shrinks to the pickup length', () => {
    const song = makeSong([{ division: 2, lengthTicks: 2 }, { division: 2 }], { timeSig: '6/8', defaultDivision: 2 });
    expect(nextStep(song, cur(0, 0))).toEqual({ cursor: cur(1, 0), needsAppend: false });
    expect(clampCursor(song, cur(0, 5))).toEqual(cur(0, 0));
    expect(prevStep(song, cur(1, 0))).toEqual(cur(0, 0));
    expect(prevStep(song, cur(1, 6))).toEqual(cur(1, 0));
  });

  it('division 12 (16th grid): two cells 0, 1', () => {
    const song = makeSong([{ division: 12, lengthTicks: 2 }, { division: 12 }], { timeSig: '6/8', defaultDivision: 12 });
    expect(nextStep(song, cur(0, 0))).toEqual({ cursor: cur(0, 1), needsAppend: false });
    expect(nextStep(song, cur(0, 1))).toEqual({ cursor: cur(1, 0), needsAppend: false });
    expect(prevStep(song, cur(1, 0))).toEqual(cur(0, 1));
  });
});

// ---------- countBeyondLength / setMeasureLength ----------

describe('countBeyondLength', () => {
  const m = measure('x', { events: [n(0), n(4), n(8), n(12)], chords: [ch(0, 'C'), ch(8, 'G')] });

  it('counts events and chords at tick >= length', () => {
    expect(countBeyondLength(m, 4)).toBe(4); // events 4, 8, 12 + chord 8
    expect(countBeyondLength(m, 8)).toBe(3); // events 8, 12 + chord 8
    expect(countBeyondLength(m, 12)).toBe(1); // event 12
    expect(countBeyondLength(m, 16)).toBe(0);
  });

  it('is 0 for an empty measure', () => {
    expect(countBeyondLength(measure('e'), 4)).toBe(0);
  });
});

describe('setMeasureLength', () => {
  const base = makeSong([
    { events: [n(0), n(4), n(8), n(12)], chords: [ch(0, 'C'), ch(8, 'G')] },
    { events: [n(0)] },
    {},
  ]);

  it('shortens a measure, dropping events and chords at tick >= length', () => {
    const next = setMeasureLength(base, 0, 4);
    expect(next).not.toBe(base);
    expect(next.measures[0].lengthTicks).toBe(4);
    expect(next.measures[0].events).toEqual([n(0)]);
    expect(next.measures[0].chords).toEqual([ch(0, 'C')]);
    expect(next.measures[0].id).toBe('m0');
    // others shared
    expect(next.measures[1]).toBe(base.measures[1]);
    expect(next.measures[2]).toBe(base.measures[2]);
    // input untouched (frozen)
    expect(base.measures[0].events).toHaveLength(4);
    expect(base.measures[0].lengthTicks).toBeUndefined();
  });

  it('dropped count matches countBeyondLength', () => {
    for (const l of [4, 8, 12]) {
      const before = base.measures[0];
      const after = setMeasureLength(base, 0, l).measures[0];
      const lost = before.events.length + before.chords.length - after.events.length - after.chords.length;
      expect(lost).toBe(countBeyondLength(before, l));
    }
  });

  it('null / full length / longer / invalid values clear lengthTicks', () => {
    const short = setMeasureLength(base, 0, 8);
    for (const v of [null, 16, 20, 0, -4, 2.5, Number.NaN]) {
      const cleared = setMeasureLength(short, 0, v);
      expect(cleared.measures[0].lengthTicks).toBeUndefined();
      expect('lengthTicks' in cleared.measures[0]).toBe(false);
      // events already inside the short length are kept
      expect(cleared.measures[0].events).toEqual([n(0), n(4)]);
    }
  });

  it('lengthening keeps the remaining events (nothing comes back)', () => {
    const short = setMeasureLength(base, 0, 4);
    const longer = setMeasureLength(short, 0, 12);
    expect(longer.measures[0].lengthTicks).toBe(12);
    expect(longer.measures[0].events).toEqual([n(0)]);
  });

  it('returns the same object when nothing changes', () => {
    expect(setMeasureLength(base, 0, null)).toBe(base);
    expect(setMeasureLength(base, 0, 16)).toBe(base);
    expect(setMeasureLength(base, 99, 4)).toBe(base);
    expect(setMeasureLength(base, -1, 4)).toBe(base);
    const short = setMeasureLength(base, 1, 4);
    expect(setMeasureLength(short, 1, 4)).toBe(short);
  });

  it('respects the time signature (3/4 full = 12, 6/8 eighth pickup)', () => {
    const s34 = makeSong([{ division: 3 }, { division: 3 }], { timeSig: '3/4', defaultDivision: 3 });
    expect(setMeasureLength(s34, 0, 12)).toBe(s34);
    expect(setMeasureLength(s34, 0, 8).measures[0].lengthTicks).toBe(8);
    const s68 = makeSong([{ division: 6, events: [n(0), n(2)] }, { division: 6 }], { timeSig: '6/8', defaultDivision: 6 });
    const p = setMeasureLength(s68, 0, 2);
    expect(p.measures[0].lengthTicks).toBe(2);
    expect(p.measures[0].events).toEqual([n(0)]);
    expect(setMeasureLength(p, 0, 12).measures[0].lengthTicks).toBeUndefined();
  });

  it('keeps tempo / section on the measure', () => {
    const s = makeSong([{ bpm: 90, section: 'Intro', events: [n(0), n(8)] }, {}]);
    const next = setMeasureLength(s, 0, 4);
    expect(next.measures[0]).toMatchObject({ bpm: 90, section: 'Intro', lengthTicks: 4 });
  });
});

// ---------- changeTimeSig with short measures ----------

describe('changeTimeSig with short measures', () => {
  it('4/4 one-beat pickup -> 3/4 keeps the pickup', () => {
    const s = makeSong([{ lengthTicks: 4, events: [n(0)] }, { events: [n(0), n(4), n(8)] }]);
    const { song, dropped } = changeTimeSig(s, '3/4');
    expect(dropped).toBe(0);
    expect(song.measures[0].lengthTicks).toBe(4);
    expect(song.measures[0].division).toBe(3);
    expect(song.measures[0].events).toEqual([n(0)]);
    expect(song.measures[1].lengthTicks).toBeUndefined();
  });

  it('4/4 three-beat bar -> 3/4 becomes a normal full bar (not shorter than the new bar)', () => {
    const s = makeSong([{ lengthTicks: 12, events: [n(0), n(4), n(8)] }, {}]);
    const { song, dropped } = changeTimeSig(s, '3/4');
    expect(dropped).toBe(0);
    expect('lengthTicks' in song.measures[0]).toBe(false);
    expect(song.measures[0].events).toEqual([n(0), n(4), n(8)]);
  });

  it('4/4 two-beat bar -> 6/8 keeps length 8', () => {
    const s = makeSong([{}, { lengthTicks: 8, events: [n(0), n(4)], chords: [ch(4, 'G')] }]);
    const { song, dropped } = changeTimeSig(s, '6/8');
    expect(dropped).toBe(0);
    expect(song.measures[1].lengthTicks).toBe(8);
    expect(song.measures[1].events).toEqual([n(0), n(4)]);
    expect(song.measures[1].chords).toEqual([ch(4, 'G')]);
  });

  it('6/8 eighth pickup -> 4/4: 2 is not a 4/4 option -> full bar', () => {
    const s = makeSong([{ division: 6, lengthTicks: 2, events: [n(0)] }, { division: 6 }], {
      timeSig: '6/8',
      defaultDivision: 6,
    });
    const { song, dropped } = changeTimeSig(s, '4/4');
    expect(dropped).toBe(0);
    expect('lengthTicks' in song.measures[0]).toBe(false);
    expect(song.measures[0].events).toEqual([n(0)]);
  });

  it('6/8 length 10 -> 3/4 is cleared; 6/8 length 4 -> 3/4 is kept', () => {
    const s = makeSong([{ division: 6, lengthTicks: 10 }, { division: 6, lengthTicks: 4 }, { division: 6 }], {
      timeSig: '6/8',
      defaultDivision: 6,
    });
    const { song } = changeTimeSig(s, '3/4');
    expect(song.measures[0].lengthTicks).toBeUndefined();
    expect(song.measures[1].lengthTicks).toBe(4);
    expect(song.measures[2].lengthTicks).toBeUndefined();
  });

  it('3/4 two-beat bar -> 4/4 keeps 8', () => {
    const s = makeSong([{ division: 3, lengthTicks: 8 }, { division: 3 }], { timeSig: '3/4', defaultDivision: 3 });
    expect(changeTimeSig(s, '4/4').song.measures[0].lengthTicks).toBe(8);
  });

  it('kept short length drops events beyond it (counted in dropped)', () => {
    // in-memory inconsistent measure: event at 8 in a length-4 bar is dropped by the conversion
    const s = makeSong([{ lengthTicks: 4, events: [n(0), n(8)], chords: [ch(0, 'C'), ch(8, 'G')] }, {}]);
    const { song, dropped } = changeTimeSig(s, '3/4');
    expect(song.measures[0].lengthTicks).toBe(4);
    expect(song.measures[0].events).toEqual([n(0)]);
    expect(song.measures[0].chords).toEqual([ch(0, 'C')]);
    expect(dropped).toBe(2);
  });

  it('every resulting lengthTicks is valid for the new signature', () => {
    const s = makeSong([{ lengthTicks: 4 }, { lengthTicks: 8 }, { lengthTicks: 12 }, {}]);
    for (const ts of ['3/4', '6/8'] as TimeSig[]) {
      const out = changeTimeSig(s, ts).song;
      for (const m of out.measures) {
        if (m.lengthTicks !== undefined) {
          expect(lengthOptions(ts)).toContain(m.lengthTicks);
          expect(m.lengthTicks).toBeLessThan(ticksPerBar(ts));
        }
      }
    }
  });
});

// ---------- barDurations / barTickLengths ----------

describe('barDurations / barTickLengths with short measures', () => {
  it('4/4 @120: a one-beat pickup lasts 0.5 s', () => {
    const s = makeSong([{ lengthTicks: 4 }, {}, {}]);
    expect(barDurations(s)).toEqual([0.5, 2, 2]);
    expect(barTickLengths(s)).toEqual([4, 16, 16]);
    expect(barStartTimes(barDurations(s))).toEqual([0, 0.5, 2.5, 4.5]);
  });

  it('tempoFactor scales the pickup too', () => {
    const s = makeSong([{ lengthTicks: 4 }, {}]);
    expect(barDurations(s, 0.5)).toEqual([1, 4]);
  });

  it('a 2-beat bar with its own tempo', () => {
    const s = makeSong([{}, { lengthTicks: 8, bpm: 60 }, {}]);
    // 60 bpm: full bar 4 s, half bar 2 s; the tempo continues after it
    expect(barDurations(s)).toEqual([2, 2, 4]);
  });

  it('3/4 and 6/8 pickups', () => {
    const s34 = makeSong([{ division: 3, lengthTicks: 4 }, { division: 3 }], { timeSig: '3/4', defaultDivision: 3 });
    expect(barDurations(s34)).toEqual([0.5, 1.5]);
    const s68 = makeSong([{ division: 6, lengthTicks: 2 }, { division: 6 }], {
      timeSig: '6/8',
      defaultDivision: 6,
      bpm: 60,
    });
    const d = barDurations(s68);
    expect(d[0]).toBeCloseTo(1 / 3, 12); // one eighth = 1/3 of a dotted quarter
    expect(d[1]).toBe(2);
    expect(barTickLengths(s68)).toEqual([2, 12]);
  });
});

// ---------- ticksBetween ----------

describe('ticksBetween across short measures', () => {
  const s = makeSong([{ lengthTicks: 4 }, {}, { lengthTicks: 8 }, {}]);

  it('counts only the real length of the measures in between', () => {
    expect(ticksBetween(s, 0, 0, 1, 0)).toBe(4);
    expect(ticksBetween(s, 0, 2, 1, 4)).toBe(6);
    expect(ticksBetween(s, 0, 0, 3, 0)).toBe(28);
    expect(ticksBetween(s, 1, 12, 3, 0)).toBe(12);
    expect(ticksBetween(s, 2, 0, 3, 0)).toBe(8);
    expect(ticksBetween(s, 2, 4, 3, 8)).toBe(12);
  });

  it('same measure: plain difference', () => {
    expect(ticksBetween(s, 2, 4, 2, 6)).toBe(2);
    expect(ticksBetween(s, 1, 0, 1, 12)).toBe(12);
  });

  it('3/4 and 6/8', () => {
    const s34 = makeSong([{ division: 3, lengthTicks: 4 }, { division: 3 }, { division: 3 }], {
      timeSig: '3/4',
      defaultDivision: 3,
    });
    expect(ticksBetween(s34, 0, 0, 2, 0)).toBe(16);
    const s68 = makeSong([{ division: 6, lengthTicks: 2 }, { division: 6 }], { timeSig: '6/8', defaultDivision: 6 });
    expect(ticksBetween(s68, 0, 0, 1, 6)).toBe(8);
  });
});

// ---------- deleteMeasures with a pickup ----------

describe('deleteMeasures with a pickup', () => {
  it('a sync point on a deleted pickup moves by the pickup length (0.5 s), not a full bar', () => {
    const s = makeSong([{ lengthTicks: 4 }, {}, {}], { syncPoints: [{ measureId: 'm0', timeSec: 3 }] });
    const next = deleteMeasures(s, 0, 0);
    expect(next.measures.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(next.syncPoints).toEqual([{ measureId: 'm1', timeSec: 3.5 }]);
  });

  it('a tempo mark on the bar right after a deleted first bar becomes the song bpm', () => {
    const s = makeSong([{ lengthTicks: 4 }, { bpm: 60 }, {}]);
    const next = deleteMeasures(s, 0, 0);
    expect(next.bpm).toBe(60);
    expect(next.measures.every((m) => m.bpm === undefined)).toBe(true);
  });
});
