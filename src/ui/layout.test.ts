import { describe, expect, it } from 'vitest';
import { ticksPerBar } from '../model/time';
import type { Measure, TimeSig } from '../model/types';
import { CELL_MIN, MEASURE_MIN, computeRows, maxBarsPerRow, type Row } from './layout';

const IPHONE = 342;
const minWidth = (division: number) => Math.max(division * CELL_MIN, MEASURE_MIN);

const measures = (divisions: number[]): Measure[] =>
  divisions.map((division, i) => ({ id: `m${i}`, division, chords: [], events: [] }));
const repeat = (division: number, count: number) => measures(Array.from({ length: count }, () => division));

const rowWidth = (r: Row) => r.segments.reduce((a, s) => a + s.width, 0);
const rowMis = (rows: Row[]) => rows.map((r) => r.segments.map((s) => s.mi));

describe('maxBarsPerRow', () => {
  it.each([
    [320, 2],
    [342, 2],
    [519, 2],
    [520, 4],
    [768, 4],
    [859, 4],
    [860, 6],
    [1200, 6],
  ])('avail %i -> %i', (avail, expected) => {
    expect(maxBarsPerRow(avail)).toBe(expected);
  });
});

describe('computeRows', () => {
  it('returns no rows for no measures', () => {
    expect(computeRows([], '4/4', IPHONE)).toEqual([]);
  });

  it('iPhone portrait: eight 4/4 measures at division 4 -> 2 per row, each half the width', () => {
    const rows = computeRows(repeat(4, 8), '4/4', IPHONE);
    expect(rowMis(rows)).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
      [6, 7],
    ]);
    for (const r of rows) {
      expect(rowWidth(r)).toBeCloseTo(IPHONE, 6);
      for (const s of r.segments) {
        expect(s).toMatchObject({ fromTick: 0, toTick: 16, first: true, last: true });
        expect(s.width).toBeCloseTo(171, 6);
      }
    }
  });

  it('iPhone portrait: division 16 splits each measure into 2 rows of 8 ticks', () => {
    const rows = computeRows(repeat(16, 2), '4/4', IPHONE);
    expect(rows).toHaveLength(4);
    const segs = rows.map((r) => {
      expect(r.segments).toHaveLength(1);
      return r.segments[0];
    });
    expect(segs.map((s) => [s.mi, s.fromTick, s.toTick, s.first, s.last])).toEqual([
      [0, 0, 8, true, false],
      [0, 8, 16, false, true],
      [1, 0, 8, true, false],
      [1, 8, 16, false, true],
    ]);
    for (const s of segs) {
      expect(s.width).toBeCloseTo(IPHONE, 6);
      // 8 cells per row, each at least CELL_MIN
      expect(s.width / 8).toBeGreaterThanOrEqual(CELL_MIN);
    }
  });

  it('iPhone portrait: 3/4 division 12 splits by beats (2 beats + 1 beat)', () => {
    const rows = computeRows(repeat(12, 1), '3/4', IPHONE);
    expect(rows.map((r) => r.segments[0])).toEqual([
      { mi: 0, fromTick: 0, toTick: 8, width: IPHONE, first: true, last: false },
      { mi: 0, fromTick: 8, toTick: 12, width: IPHONE / 2, first: false, last: true },
    ]);
  });

  it('iPhone portrait: 6/8 division 12 splits into one dotted-quarter beat per row', () => {
    const rows = computeRows(repeat(12, 1), '6/8', IPHONE);
    expect(rows.map((r) => [r.segments[0].fromTick, r.segments[0].toTick, r.segments[0].first, r.segments[0].last])).toEqual([
      [0, 6, true, false],
      [6, 12, false, true],
    ]);
    for (const r of rows) expect(r.segments[0].width).toBeCloseTo(IPHONE, 6);
  });

  it('a measure that just fits uses its own row (4/4 division 8 at 342)', () => {
    const rows = computeRows(repeat(8, 2), '4/4', IPHONE);
    expect(rowMis(rows)).toEqual([[0], [1]]);
    for (const r of rows) expect(r.segments[0]).toMatchObject({ fromTick: 0, toTick: 16, width: IPHONE, first: true, last: true });
  });

  it('splits 4/4 division 8 on a narrower screen into 3 beats + 1 beat', () => {
    const rows = computeRows(repeat(8, 1), '4/4', 300);
    expect(rows.map((r) => r.segments[0])).toEqual([
      { mi: 0, fromTick: 0, toTick: 12, width: 300, first: true, last: false },
      { mi: 0, fromTick: 12, toTick: 16, width: 100, first: false, last: true },
    ]);
  });

  it('flushes the pending row before a split measure and keeps order', () => {
    const rows = computeRows(measures([4, 16, 4]), '4/4', IPHONE);
    expect(rows.map((r) => r.segments.map((s) => [s.mi, s.fromTick, s.toTick]))).toEqual([
      [[0, 0, 16]],
      [[1, 0, 8]],
      [[1, 8, 16]],
      [[2, 0, 16]],
    ]);
    expect(rows[0].segments[0].width).toBeCloseTo(IPHONE, 6);
    expect(rows[3].segments[0].width).toBeCloseTo(IPHONE, 6);
  });

  it('caps a partial last row at the scale of the previous full row (no extreme stretching)', () => {
    const rows = computeRows(repeat(4, 3), '4/4', IPHONE);
    expect(rowMis(rows)).toEqual([[0, 1], [2]]);
    // same width as each measure of the full row above, not the whole screen
    expect(rows[1].segments[0].width).toBeCloseTo(171, 6);
  });

  it('caps a partial row right before a split measure the same way', () => {
    const rows = computeRows(measures([4, 4, 4, 16]), '4/4', IPHONE);
    expect(rows.map((r) => r.segments.map((s) => [s.mi, s.fromTick, s.toTick]))).toEqual([
      [
        [0, 0, 16],
        [1, 0, 16],
      ],
      [[2, 0, 16]],
      [[3, 0, 8]],
      [[3, 8, 16]],
    ]);
    expect(rowWidth(rows[0])).toBeCloseTo(IPHONE, 6);
    expect(rows[1].segments[0].width).toBeCloseTo(171, 6);
  });

  it('a partial row with no full row before it still fills the width', () => {
    expect(computeRows(repeat(4, 1), '4/4', IPHONE)[0].segments[0].width).toBeCloseTo(IPHONE, 6);
    const rows = computeRows(measures([1, 1, 16]), '4/4', IPHONE);
    expect(rowMis(rows)[0]).toEqual([0, 1]);
    expect(rowWidth(rows[0])).toBeCloseTo(IPHONE, 6);
  });

  it('distributes width in proportion to the minimum widths', () => {
    // division 1 -> MEASURE_MIN 72, division 2 -> 80
    const rows = computeRows(measures([1, 2]), '4/4', IPHONE);
    expect(rows).toHaveLength(1);
    const [a, b] = rows[0].segments;
    expect(a.width).toBeCloseTo((72 * IPHONE) / 152, 6);
    expect(b.width).toBeCloseTo((80 * IPHONE) / 152, 6);
    expect(a.width + b.width).toBeCloseTo(IPHONE, 6);

    const wide = computeRows(measures([4, 8]), '4/4', 900);
    expect(wide[0].segments.map((s) => s.width)).toEqual([300, 600]);
  });

  it('avail=900 allows up to 6 measures per row', () => {
    const rows = computeRows(repeat(2, 13), '4/4', 900);
    expect(rowMis(rows)).toEqual([[0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11], [12]]);
    for (const s of rows[0].segments) expect(s.width).toBeCloseTo(150, 6);
    // lone last measure keeps the same width as the full rows
    expect(rows[2].segments[0].width).toBeCloseTo(150, 6);
  });

  it('avail=900 is also limited by width (division 4 -> 5 per row, division 16 -> 1 per row, unsplit)', () => {
    expect(rowMis(computeRows(repeat(4, 10), '4/4', 900))).toEqual([
      [0, 1, 2, 3, 4],
      [5, 6, 7, 8, 9],
    ]);
    const rows16 = computeRows(repeat(16, 2), '4/4', 900);
    expect(rowMis(rows16)).toEqual([[0], [1]]);
    expect(rows16[0].segments[0]).toMatchObject({ fromTick: 0, toTick: 16, width: 900, first: true, last: true });
  });

  it('avail=600 (tablet portrait): max 4 per row, otherwise width-limited', () => {
    expect(rowMis(computeRows(repeat(2, 5), '4/4', 600))).toEqual([[0, 1, 2, 3], [4]]);
    const rows = computeRows(repeat(4, 6), '4/4', 600);
    expect(rowMis(rows)).toEqual([
      [0, 1, 2],
      [3, 4, 5],
    ]);
    for (const s of rows[0].segments) expect(s.width).toBeCloseTo(200, 6);
  });

  it('on an extremely narrow screen a measure whose beats cannot be split takes the full width', () => {
    // 4/4 division 1: min 72 > 60 and 1/4 cell per beat is not an integer
    expect(computeRows(repeat(1, 1), '4/4', 60)).toEqual([
      { segments: [{ mi: 0, fromTick: 0, toTick: 16, width: 60, first: true, last: true }] },
    ]);
  });

  describe('invariants', () => {
    const cases: [TimeSig, number[], number][] = [
      ['4/4', [4, 16, 8, 2, 1, 16, 4, 4], 342],
      ['4/4', [4, 16, 8, 2, 1, 16, 4, 4], 300],
      ['4/4', [4, 16, 8, 2, 1, 16, 4, 4], 600],
      ['4/4', [4, 16, 8, 2, 1, 16, 4, 4], 1024],
      ['3/4', [3, 12, 6, 1, 12, 3], 342],
      ['3/4', [3, 12, 6, 1, 12, 3], 700],
      ['6/8', [2, 12, 6, 1, 12, 2], 342],
      ['6/8', [2, 12, 6, 1, 12, 2], 200],
      ['6/8', [2, 12, 6, 1, 12, 2], 900],
    ];

    it.each(cases)('%s %j at %i: covers every measure contiguously, rows never exceed avail', (ts, divs, avail) => {
      const rows = computeRows(measures(divs), ts, avail);
      const bar = ticksPerBar(ts);
      const segs = rows.flatMap((r) => r.segments);

      // segments appear in measure order and each measure's segments tile [0, bar)
      expect(segs.map((s) => s.mi)).toEqual([...segs.map((s) => s.mi)].sort((a, b) => a - b));
      divs.forEach((_, mi) => {
        const mine = segs.filter((s) => s.mi === mi);
        expect(mine.length).toBeGreaterThan(0);
        expect(mine[0].fromTick).toBe(0);
        expect(mine[mine.length - 1].toTick).toBe(bar);
        mine.forEach((s, k) => {
          expect(s.first).toBe(k === 0);
          expect(s.last).toBe(k === mine.length - 1);
          if (k > 0) expect(s.fromTick).toBe(mine[k - 1].toTick);
        });
      });

      for (const r of rows) {
        expect(r.segments.length).toBeGreaterThan(0);
        expect(r.segments.length).toBeLessThanOrEqual(maxBarsPerRow(avail));
        expect(rowWidth(r)).toBeLessThanOrEqual(avail + 1e-6);
        // a multi-segment row is a "normal" row: widths are proportional to the minimum widths
        // (one shared scale factor, never shrinking below the minimum)
        if (r.segments.length > 1) {
          const scales = r.segments.map((s) => s.width / minWidth(divs[s.mi]));
          for (const k of scales) {
            expect(k).toBeCloseTo(scales[0], 9);
            expect(k).toBeGreaterThanOrEqual(1 - 1e-9);
          }
        }
      }
    });
  });
});
