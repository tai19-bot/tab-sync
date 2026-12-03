import { describe, expect, it } from 'vitest';
import { barSeconds } from '../model/time';
import type { Measure, Song, SyncPoint, TimeSig } from '../model/types';
import { buildSyncMap, endOfMeasure, positionAt, syncWarnings, timeOfPosition } from './syncMap';
import type { SyncMap, SyncPosition } from './syncMap';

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

/** Tempo-change marks: measure index -> Measure.bpm (the tempo from that bar on, until the next mark). */
type Tempo = Record<number, number>;

/** Song with measures m0..m{n-1} (4/4 @ 120 unless overridden). */
function makeSong(n: number, syncPoints: SyncPoint[], over: Partial<Song> = {}, tempo: Tempo = {}): Song {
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
    measures: Array.from({ length: n }, (_, i) => measure(`m${i}`, tempo[i])),
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
  return deepFreeze(song);
}

/** Sync point on the head of measure `m${mi}`. */
function sp(mi: number, timeSec: number): SyncPoint {
  return { measureId: `m${mi}`, timeSec };
}

function mapOf(n: number, points: SyncPoint[], over: Partial<Song> = {}, tempo: Tempo = {}): SyncMap {
  return buildSyncMap(makeSong(n, points, over, tempo));
}

const bar = (mi: number, tick: number, beat: number): SyncPosition => ({ kind: 'bar', mi, tick, beat });

/** 'bar' position whose tick is not an integer (compared approximately). */
function expectBarNear(pos: SyncPosition, mi: number, tick: number, beat: number) {
  if (pos.kind !== 'bar') throw new Error(`expected a bar position, got ${JSON.stringify(pos)}`);
  expect(pos.mi).toBe(mi);
  expect(pos.tick).toBeCloseTo(tick, 9);
  expect(pos.beat).toBe(beat);
}

// ---------- buildSyncMap ----------

describe('buildSyncMap', () => {
  it('falls back to a single anchor {mi 0, t 0} when there are no sync points', () => {
    const map = mapOf(4, []);
    expect(map.anchors).toEqual([{ mi: 0, timeSec: 0 }]);
    expect(map.barStart).toEqual([0, 2, 4, 6]);
    expect(map.barDur).toEqual([2, 2, 2, 2]);
    expect(map.ticksPerBar).toBe(16);
    expect(map.ticksPerBeat).toBe(4);
    expect(map.measureCount).toBe(4);
  });

  it('ignores points that refer to unknown measure ids (and non-finite times)', () => {
    const onlyBad = mapOf(4, [{ measureId: 'gone', timeSec: 5 }, { measureId: 'm1', timeSec: Number.NaN }]);
    expect(onlyBad.anchors).toEqual([{ mi: 0, timeSec: 0 }]);

    const mixed = mapOf(4, [{ measureId: 'gone', timeSec: 5 }, sp(2, 10)]);
    expect(mixed.anchors).toEqual([{ mi: 2, timeSec: 10 }]);
  });

  it('sorts anchors by measure index and de-duplicates by measure (later entry wins)', () => {
    const map = mapOf(8, [sp(4, 20), sp(0, 3), sp(2, 12), sp(2, 11)]);
    expect(map.anchors.map((a) => a.mi)).toEqual([0, 2, 4]);
    expect(map.anchors).toEqual([
      { mi: 0, timeSec: 3 },
      { mi: 2, timeSec: 11 },
      { mi: 4, timeSec: 20 },
    ]);
  });

  it('a tempo change on a measure changes barDur from that measure on (until the next change)', () => {
    // bars 0-1 @120 (2 s), bars 2-3 @60 (4 s), bars 4-5 back to 120
    const map = mapOf(6, [sp(0, 0), sp(2, 4), sp(4, 12)], {}, { 2: 60, 4: 120 });
    expect(map.barDur).toEqual([2, 2, 4, 4, 2, 2]);
    expect(map.barStart).toEqual([0, 2, 4, 8, 12, 14]);
  });

  it('barStart is cumulative across a tempo change inside one anchor segment', () => {
    // same tempo layout, but a single anchor: no sync point is needed at the change
    const map = mapOf(6, [sp(0, 1)], {}, { 2: 60, 4: 120 });
    expect(map.barDur).toEqual([2, 2, 4, 4, 2, 2]);
    expect(map.barStart).toEqual([1, 3, 5, 9, 13, 15]);
    expect(endOfMeasure(map, 5)).toBe(17);
  });

  it('a tempo mark without a sync point keeps its tempo across later anchors', () => {
    // the mark on bar 2 (60) still applies after the anchor on bar 4
    const map = mapOf(6, [sp(0, 0), sp(2, 4), sp(4, 14)], {}, { 2: 60 });
    expect(map.barDur).toEqual([2, 2, 4, 4, 4, 4]);
    expect(map.barStart).toEqual([0, 2, 4, 8, 14, 18]);
  });

  it('extrapolates bars before the first anchor backwards with their own tempo', () => {
    // anchor bar 2 @ 10 s, 4/4 @ 120 → bar 0 starts at 10 - 2 × 2 = 6
    const map = mapOf(4, [sp(2, 10)]);
    expect(map.barStart).toEqual([6, 8, 10, 12]);
    expect(map.barDur).toEqual([2, 2, 2, 2]);

    // all bars at 60 (mark on bar 0) → 4 s bars, also before the anchor
    const slow = mapOf(4, [sp(2, 10)], {}, { 0: 60 });
    expect(slow.barStart).toEqual([2, 6, 10, 14]);
    expect(slow.barDur).toEqual([4, 4, 4, 4]);

    // the anchored bar's tempo is NOT used for the bars before it: they keep 120
    const changeAtAnchor = mapOf(4, [sp(2, 10)], {}, { 2: 60 });
    expect(changeAtAnchor.barDur).toEqual([2, 2, 4, 4]);
    expect(changeAtAnchor.barStart).toEqual([6, 8, 10, 14]);
  });

  it('backwards extrapolation crosses a tempo change before the first anchor', () => {
    // bar 0 @120 (2 s), bars 1-3 @60 (4 s); anchor bar 3 @ 20 s → 16, 12, then 12 - 2 = 10
    const map = mapOf(5, [sp(3, 20)], {}, { 1: 60 });
    expect(map.barDur).toEqual([2, 4, 4, 4, 4]);
    expect(map.barStart).toEqual([10, 12, 16, 20, 24]);
  });

  it('a mark equal to the tempo already in effect changes nothing', () => {
    const plain = mapOf(5, [sp(1, 3), sp(3, 9)]);
    const redundant = mapOf(5, [sp(1, 3), sp(3, 9)], {}, { 0: 120, 2: 120 });
    expect(redundant).toEqual(plain);
  });

  it('uses the time signature for bar length and tick grid', () => {
    const waltz = mapOf(2, [sp(0, 0)], { timeSig: '3/4', bpm: 120 });
    expect(waltz.barDur).toEqual([1.5, 1.5]);
    expect(waltz.ticksPerBar).toBe(12);
    expect(waltz.ticksPerBeat).toBe(4);

    const sixEight = mapOf(2, [sp(0, 0)], { timeSig: '6/8', bpm: 60 });
    expect(sixEight.barDur).toEqual([2, 2]);
    expect(sixEight.ticksPerBar).toBe(12);
    expect(sixEight.ticksPerBeat).toBe(6);
  });
});

// ---------- positionAt ----------

describe('positionAt: before the first bar', () => {
  it('reports "before" with the seconds until bar 0', () => {
    const map = mapOf(4, [sp(0, 5)]);
    expect(positionAt(map, 3)).toEqual({ kind: 'before', secToNext: 2 });
    expect(positionAt(map, 4.5)).toEqual({ kind: 'before', secToNext: 0.5 });
    expect(positionAt(map, 5)).toEqual(bar(0, 0, 0));
  });

  it('counts back from a first anchor that is not on bar 0', () => {
    // anchor bar 2 @ 10 s → bar 0 = 6 s, bar 1 = 8 s
    const map = mapOf(4, [sp(2, 10)]);
    expect(positionAt(map, -1)).toEqual({ kind: 'before', secToNext: 7 });
    expect(positionAt(map, 5)).toEqual({ kind: 'before', secToNext: 1 });
    expect(positionAt(map, 6)).toEqual(bar(0, 0, 0));
    expect(positionAt(map, 9)).toEqual(bar(1, 8, 2));
    expect(positionAt(map, 10)).toEqual(bar(2, 0, 0));
  });

  it('extrapolated bars before the first anchor use their own tempo', () => {
    // all bars @ 60 BPM (mark on bar 0), anchor bar 2 @ 10 s → bar 0 = 2 s, bar 1 = 6 s (4 s bars)
    const map = mapOf(4, [sp(2, 10)], {}, { 0: 60 });
    expect(positionAt(map, 1)).toEqual({ kind: 'before', secToNext: 1 });
    expect(positionAt(map, 2)).toEqual(bar(0, 0, 0));
    expect(positionAt(map, 7)).toEqual(bar(1, 4, 1));
  });

  it('extrapolated bars across a tempo change before the first anchor', () => {
    // bar 0 @120 (2 s) from 10 s, bars 1-2 @60 (4 s) from 12 s / 16 s, anchor bar 3 @ 20 s
    const map = mapOf(5, [sp(3, 20)], {}, { 1: 60 });
    expect(positionAt(map, 9)).toEqual({ kind: 'before', secToNext: 1 });
    expect(positionAt(map, 10)).toEqual(bar(0, 0, 0));
    expect(positionAt(map, 11)).toEqual(bar(0, 8, 2));
    expect(positionAt(map, 12)).toEqual(bar(1, 0, 0));
    expect(positionAt(map, 14)).toEqual(bar(1, 8, 2));
    expect(positionAt(map, 19)).toEqual(bar(2, 12, 3));
    expectBarNear(positionAt(map, 19.999), 2, 15.996, 3);
    expect(positionAt(map, 20)).toEqual(bar(3, 0, 0));
  });
});

describe('positionAt: inside a bar', () => {
  const map = mapOf(8, [sp(0, 0)]); // 4/4 @ 120: 2 s per bar, 1 tick = 0.125 s

  it('returns bar / tick / beat', () => {
    expect(positionAt(map, 0)).toEqual(bar(0, 0, 0));
    expect(positionAt(map, 2.75)).toEqual(bar(1, 6, 1));
    expect(positionAt(map, 3.875)).toEqual(bar(1, 15, 3));
    expect(positionAt(map, 5)).toEqual(bar(2, 8, 2));
  });

  it('keeps fractional ticks between grid points', () => {
    expectBarNear(positionAt(map, 0.1), 0, 0.8, 0);
    expectBarNear(positionAt(map, 1.99), 0, 15.92, 3);
    expectBarNear(positionAt(map, 4.55), 2, 4.4, 1);
  });

  it('works from an offset anchor with a tempo mark', () => {
    const m = mapOf(8, [sp(0, 1.25)], {}, { 0: 60 }); // 4 s per bar, 1 tick = 0.25 s
    expect(positionAt(m, 1.25)).toEqual(bar(0, 0, 0));
    expect(positionAt(m, 5.25 + 0.25 * 9)).toEqual(bar(1, 9, 2));
  });
});

describe('positionAt: tempo change inside an anchor segment', () => {
  // one anchor at 1 s; bars 0-1 @120 (2 s), bars 2-3 @60 (4 s), bars 4-5 @120 → starts 1, 3, 5, 9, 13, 15; end 17
  const map = mapOf(6, [sp(0, 1)], {}, { 2: 60, 4: 120 });

  it('bar heads on both sides of the change belong to the new bar', () => {
    expect(positionAt(map, 5)).toEqual(bar(2, 0, 0));
    expect(positionAt(map, 9)).toEqual(bar(3, 0, 0));
    expect(positionAt(map, 13)).toEqual(bar(4, 0, 0));
    expectBarNear(positionAt(map, 4.999), 1, 15.992, 3);
    expectBarNear(positionAt(map, 12.999), 3, 15.996, 3);
  });

  it('ticks and beats inside the slower bars use the slower tick length', () => {
    expect(positionAt(map, 6)).toEqual(bar(2, 4, 1)); // 1 s into a 4 s bar
    expect(positionAt(map, 8.5)).toEqual(bar(2, 14, 3));
    expect(positionAt(map, 11)).toEqual(bar(3, 8, 2));
    expect(positionAt(map, 13.5)).toEqual(bar(4, 4, 1)); // back to 2 s bars
    expect(positionAt(map, 16.75)).toEqual(bar(5, 14, 3));
  });

  it('the song ends at the sum of the actual bar lengths', () => {
    expectBarNear(positionAt(map, 16.999), 5, 15.992, 3);
    expect(positionAt(map, 17)).toEqual({ kind: 'after' });
  });

  it('timeOfPosition / positionAt round-trip through the change', () => {
    for (let mi = 0; mi < 6; mi++) {
      for (let tick = 0; tick < 16; tick++) {
        expect(positionAt(map, timeOfPosition(map, mi, tick)), `bar ${mi} tick ${tick}`).toEqual(
          bar(mi, tick, Math.floor(tick / 4)),
        );
      }
    }
  });
});

describe('positionAt: exact bar starts at awkward tempos (no floating-point fall-back)', () => {
  it('90 BPM: the head of bar 7 is bar 7 tick 0, not the end of bar 6', () => {
    const map = mapOf(16, [sp(0, 0)], { bpm: 90 });
    expect(map.barStart[7]).toBeCloseTo(18.666667, 6);
    expect(positionAt(map, map.barStart[7])).toEqual(bar(7, 0, 0));
    expect(positionAt(map, (7 * 240) / 90)).toEqual(bar(7, 0, 0));
    expect(positionAt(map, 7 * (240 / 90))).toEqual(bar(7, 0, 0));
    expect(positionAt(map, timeOfPosition(map, 7))).toEqual(bar(7, 0, 0));
  });

  it('61 BPM with an offset anchor: every bar start maps to tick 0 of that bar', () => {
    const map = mapOf(64, [sp(0, 1.237)], { bpm: 61 });
    for (let mi = 0; mi < 64; mi++) {
      expect(positionAt(map, map.barStart[mi]), `bar ${mi}`).toEqual(bar(mi, 0, 0));
    }
  });

  it('bar starts before an offset first anchor (extrapolated) also map to tick 0', () => {
    const map = mapOf(16, [sp(9, 31.337)], { bpm: 61 });
    for (let mi = 0; mi < 16; mi++) {
      expect(positionAt(map, map.barStart[mi]), `bar ${mi}`).toEqual(bar(mi, 0, 0));
    }
  });

  const cases: [TimeSig, number, number][] = [
    ['4/4', 61, 73],
    ['4/4', 90, 137],
    ['4/4', 97.3, 59],
    ['3/4', 61, 90],
    ['3/4', 133, 47],
    ['6/8', 61, 90],
    ['6/8', 41, 113],
  ];

  it.each(cases)('%s @ %d → %d BPM: every tick of every bar round-trips through timeOfPosition', (ts, bpm1, bpm2) => {
    // bars 0-19 @ bpm1 from 1.237 s, then a 3.3 s gap, then bars 20-47 @ bpm2 (tempo mark + sync point on bar 20)
    const anchor2 = 1.237 + 20 * barSeconds(ts, bpm1) + 3.3;
    const map = mapOf(48, [sp(0, 1.237), sp(20, anchor2)], { timeSig: ts, bpm: bpm1 }, { 20: bpm2 });
    expect(map.barDur[19]).toBeCloseTo(barSeconds(ts, bpm1), 12);
    expect(map.barDur[20]).toBeCloseTo(barSeconds(ts, bpm2), 12);
    for (let mi = 0; mi < 48; mi++) {
      for (let tick = 0; tick < map.ticksPerBar; tick++) {
        const t = timeOfPosition(map, mi, tick);
        expect(positionAt(map, t), `bar ${mi} tick ${tick} (t=${t})`).toEqual(
          bar(mi, tick, Math.floor(tick / map.ticksPerBeat)),
        );
      }
    }
  });

  it.each(cases)(
    '%s @ %d with changes to %d / 97.3 BPM inside segments and before the first anchor: every tick round-trips',
    (ts, bpm1, bpm2) => {
      // marks on bars 4 (before the first anchor), 15 (inside the first segment) and 30 (inside the second)
      // anchors on bar 9 and bar 25; 100 s after the first anchor is always past the end of bar 24 (a gap)
      const map = mapOf(40, [sp(9, 31.337), sp(25, 131.337)], { timeSig: ts, bpm: bpm1 }, { 4: bpm2, 15: 97.3, 30: bpm1 });
      for (let mi = 0; mi < 40; mi++) {
        for (let tick = 0; tick < map.ticksPerBar; tick++) {
          const t = timeOfPosition(map, mi, tick);
          expect(positionAt(map, t), `bar ${mi} tick ${tick} (t=${t})`).toEqual(
            bar(mi, tick, Math.floor(tick / map.ticksPerBeat)),
          );
        }
      }
    },
  );
});

describe("positionAt: gap when an anchor's bars run out before the next anchor (MV interlude)", () => {
  // bars 0-3 at 120 BPM cover 0-8 s; bar 4 is anchored at 10 s
  const map = mapOf(8, [sp(0, 0), sp(4, 10)]);

  it('t = 8.5 → gap, waiting for bar 4 in 1.5 s', () => {
    expect(positionAt(map, 8.5)).toEqual({ kind: 'gap', nextMi: 4, secToNext: 1.5 });
  });

  it('the gap starts exactly where bar 3 ends', () => {
    expectBarNear(positionAt(map, 7.9), 3, 15.2, 3);
    expect(positionAt(map, 8)).toEqual({ kind: 'gap', nextMi: 4, secToNext: 2 });
    const justBefore = positionAt(map, 9.99);
    expect(justBefore.kind).toBe('gap');
    if (justBefore.kind === 'gap') expect(justBefore.secToNext).toBeCloseTo(0.01, 9);
  });

  it("the next anchor's bar starts at the anchor time", () => {
    expect(map.barStart[3]).toBe(6);
    expect(map.barStart[4]).toBe(10);
    expect(positionAt(map, 10)).toEqual(bar(4, 0, 0));
    expect(positionAt(map, 11)).toEqual(bar(4, 8, 2));
    expect(positionAt(map, 12)).toEqual(bar(5, 0, 0));
  });
});

describe('positionAt: gap detection when the segment contains a tempo change', () => {
  // bars 0-1 @120 (2 s) from 0, bars 2-3 @60 (4 s) from 4 s / 8 s → bar 3 ends at 12; bar 4 anchored at 14
  const map = mapOf(8, [sp(0, 0), sp(4, 14)], {}, { 2: 60 });

  it('the slower bars are not mistaken for a gap (with the song bpm they would end at 8 s)', () => {
    expect(map.barStart.slice(0, 5)).toEqual([0, 2, 4, 8, 14]);
    expect(positionAt(map, 8.5)).toEqual(bar(3, 2, 0));
    expect(positionAt(map, 9)).toEqual(bar(3, 4, 1));
    expectBarNear(positionAt(map, 11.9), 3, 15.6, 3);
  });

  it('the gap starts where the slow bar 3 actually ends', () => {
    expect(positionAt(map, 12)).toEqual({ kind: 'gap', nextMi: 4, secToNext: 2 });
    expect(positionAt(map, 13)).toEqual({ kind: 'gap', nextMi: 4, secToNext: 1 });
    expect(endOfMeasure(map, 3)).toBe(12);
  });

  it('after the gap the next anchor bar keeps the tempo in effect (60)', () => {
    expect(positionAt(map, 14)).toEqual(bar(4, 0, 0));
    expect(positionAt(map, 16)).toEqual(bar(4, 8, 2));
    expect(positionAt(map, 18)).toEqual(bar(5, 0, 0));
  });

  it('a tempo change back to a faster tempo inside the segment opens a gap earlier', () => {
    // bars 2-3 @60 but bar 3 back to 120: bar 3 = 8-10 s, then gap until 14 s
    const m = mapOf(8, [sp(0, 0), sp(4, 14)], {}, { 2: 60, 3: 120 });
    expectBarNear(positionAt(m, 9.99), 3, 15.92, 3);
    expect(positionAt(m, 10)).toEqual({ kind: 'gap', nextMi: 4, secToNext: 4 });
  });

  it('overlap: the next anchor cuts a slow bar short', () => {
    // bar 3 @60 would run 8-12 s, but bar 4 is anchored at 10 s
    const m = mapOf(8, [sp(0, 0), sp(4, 10)], {}, { 2: 60 });
    expect(positionAt(m, 9.5)).toEqual(bar(3, 6, 1));
    expect(positionAt(m, 10)).toEqual(bar(4, 0, 0));
    expect(endOfMeasure(m, 3)).toBe(12);
  });
});

describe('positionAt: next anchor earlier than computed (overlap → bars truncated)', () => {
  it("the last bar before the next anchor is cut short; the anchor time belongs to the anchor's bar", () => {
    // bar 3 would run 6-8 s, but bar 4 is anchored at 7 s
    const map = mapOf(8, [sp(0, 0), sp(4, 7)]);
    expect(map.barStart).toEqual([0, 2, 4, 6, 7, 9, 11, 13]);
    expect(positionAt(map, 6.5)).toEqual(bar(3, 4, 1));
    expectBarNear(positionAt(map, 6.999), 3, 7.992, 1);
    expect(positionAt(map, 7)).toEqual(bar(4, 0, 0));
    expect(positionAt(map, 8)).toEqual(bar(4, 8, 2));
  });

  it('bars that never get their turn are skipped entirely', () => {
    // bar 4 anchored at 3 s: bar 1 is cut at 3 s, bars 2-3 are never shown
    const map = mapOf(8, [sp(0, 0), sp(4, 3)]);
    expect(positionAt(map, 2.5)).toEqual(bar(1, 4, 1));
    expect(positionAt(map, 3)).toEqual(bar(4, 0, 0));
    expect(positionAt(map, 4.5)).toEqual(bar(4, 12, 3));
    expect(positionAt(map, 5)).toEqual(bar(5, 0, 0));
  });
});

describe('positionAt: after the last bar', () => {
  it('reports "after" from the end of the last bar on', () => {
    const map = mapOf(4, [sp(0, 0)]); // ends at 8 s
    expectBarNear(positionAt(map, 7.999), 3, 15.992, 3);
    expect(positionAt(map, 8)).toEqual({ kind: 'after' });
    expect(positionAt(map, 1000)).toEqual({ kind: 'after' });
  });

  it('uses the tempo of the last bars for the end', () => {
    // bars 2-3 at 60 BPM (4 s each) from 4 s → end at 12 s
    const map = mapOf(4, [sp(0, 0), sp(2, 4)], {}, { 2: 60 });
    expectBarNear(positionAt(map, 11.9), 3, 15.6, 3);
    expect(positionAt(map, 12)).toEqual({ kind: 'after' });

    // same without a sync point at the change
    const single = mapOf(4, [sp(0, 0)], {}, { 2: 60 });
    expectBarNear(positionAt(single, 11.9), 3, 15.6, 3);
    expect(positionAt(single, 12)).toEqual({ kind: 'after' });
  });

  it('a song without measures is always "after"', () => {
    const map = mapOf(0, []);
    expect(positionAt(map, 0)).toEqual({ kind: 'after' });
    expect(positionAt(map, -5)).toEqual({ kind: 'after' });
  });
});

describe('positionAt: beats in 3/4 and 6/8', () => {
  it('3/4 @ 120: 1.5 s bars, 4 ticks (quarter) per beat', () => {
    const map = mapOf(4, [sp(0, 0)], { timeSig: '3/4', bpm: 120 });
    expect(positionAt(map, 1.5)).toEqual(bar(1, 0, 0));
    expect(positionAt(map, 2)).toEqual(bar(1, 4, 1));
    expect(positionAt(map, 2.5)).toEqual(bar(1, 8, 2));
    expect(positionAt(map, 2.875)).toEqual(bar(1, 11, 2));
    expect(positionAt(map, 3)).toEqual(bar(2, 0, 0));
    expect(positionAt(map, 6)).toEqual({ kind: 'after' });
  });

  it('6/8 @ 60: 2 s bars, 6 ticks (dotted quarter) per beat', () => {
    const map = mapOf(4, [sp(0, 0)], { timeSig: '6/8', bpm: 60 });
    expect(positionAt(map, 2)).toEqual(bar(1, 0, 0));
    expect(positionAt(map, 2.5)).toEqual(bar(1, 3, 0));
    expect(positionAt(map, 2 + 5 / 6)).toEqual(bar(1, 5, 0));
    expect(positionAt(map, 3)).toEqual(bar(1, 6, 1));
    expectBarNear(positionAt(map, 3.9), 1, 11.4, 1);
    expect(positionAt(map, 4)).toEqual(bar(2, 0, 0));
    expect(positionAt(map, 8)).toEqual({ kind: 'after' });
  });
});

// ---------- timeOfPosition / endOfMeasure ----------

describe('timeOfPosition', () => {
  const map = mapOf(8, [sp(0, 0)]); // 2 s bars

  it('returns the video time of a bar / tick', () => {
    expect(timeOfPosition(map, 0)).toBe(0);
    expect(timeOfPosition(map, 3)).toBe(6);
    expect(timeOfPosition(map, 3, 8)).toBe(7);
    expect(timeOfPosition(map, 0, 4)).toBe(0.5);
  });

  it('clamps mi to the existing bars', () => {
    expect(timeOfPosition(map, -1)).toBe(0);
    expect(timeOfPosition(map, -1, 8)).toBe(1);
    expect(timeOfPosition(map, 100)).toBe(14);
    expect(timeOfPosition(map, 100, 8)).toBe(15);
  });

  it('follows anchors and tempo changes', () => {
    const m = mapOf(6, [sp(0, 0), sp(2, 4), sp(4, 13)], {}, { 2: 60, 4: 120 });
    expect(timeOfPosition(m, 2, 8)).toBe(6);
    expect(timeOfPosition(m, 3)).toBe(8);
    expect(timeOfPosition(m, 4)).toBe(13);
    expect(timeOfPosition(m, 5, 4)).toBe(15.5);
  });
});

describe('endOfMeasure', () => {
  it('is bar start + bar length', () => {
    const map = mapOf(8, [sp(0, 0)]);
    expect(endOfMeasure(map, 0)).toBe(2);
    expect(endOfMeasure(map, 3)).toBe(8);
  });

  it('clamps mi to the existing bars', () => {
    const map = mapOf(8, [sp(0, 0)]);
    expect(endOfMeasure(map, -5)).toBe(2);
    expect(endOfMeasure(map, 100)).toBe(16);
  });

  it("uses the bar's own length, not the next bar's start (gap / overlap)", () => {
    const gap = mapOf(8, [sp(0, 0), sp(4, 10)]);
    expect(endOfMeasure(gap, 3)).toBe(8);
    expect(timeOfPosition(gap, 4)).toBe(10);

    const overlap = mapOf(8, [sp(0, 0), sp(4, 7)]);
    expect(endOfMeasure(overlap, 3)).toBe(8);
    expect(timeOfPosition(overlap, 4)).toBe(7);
  });

  it('uses the tempo of the bar', () => {
    const map = mapOf(4, [sp(0, 0), sp(2, 4)], {}, { 2: 60 });
    expect(endOfMeasure(map, 1)).toBe(4);
    expect(endOfMeasure(map, 2)).toBe(8);
    expect(endOfMeasure(map, 3)).toBe(12);
  });
});

// ---------- syncWarnings ----------

describe('syncWarnings', () => {
  it('is empty for strictly increasing anchor times', () => {
    expect(syncWarnings(mapOf(16, [sp(0, 0), sp(4, 10), sp(8, 15)]))).toEqual([]);
    expect(syncWarnings(mapOf(4, []))).toEqual([]);
    expect(syncWarnings(mapOf(4, [sp(2, 10)]))).toEqual([]);
  });

  it('reports anchors whose time is not after the previous one, by measure index', () => {
    // listed out of order on purpose: anchors are compared in measure order
    const map = mapOf(16, [sp(12, 20), sp(8, 5), sp(0, 10), sp(4, 5)]);
    expect(syncWarnings(map)).toEqual([4, 8]);
  });

  it('ignores dangling points when comparing', () => {
    const map = mapOf(8, [sp(0, 10), { measureId: 'gone', timeSec: 1 }, sp(4, 20)]);
    expect(syncWarnings(map)).toEqual([]);
  });
});
