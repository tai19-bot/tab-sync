/** computeRows with short measures (pickup, short bars, splitting a short bar). */
import { describe, expect, it } from 'vitest';
import { measureTicks } from '../model/time';
import type { Measure, TimeSig } from '../model/types';
import { CELL_MIN, MEASURE_MIN, computeRows, type Row } from './layout';

const IPHONE = 342;

const m = (i: number, partial: Partial<Measure> = {}): Measure => ({ id: `m${i}`, division: 4, chords: [], events: [], ...partial });
const list = (parts: Partial<Measure>[]): Measure[] => parts.map((p, i) => m(i, p));

const rowWidth = (r: Row) => r.segments.reduce((a, s) => a + s.width, 0);
const rowMis = (rows: Row[]) => rows.map((r) => r.segments.map((s) => s.mi));

/** general sanity: every segment inside its measure, positive width, segments of a measure cover it exactly */
function expectSane(rows: Row[], ms: Measure[], ts: TimeSig) {
  const covered = new Map<number, number>();
  for (const r of rows) {
    for (const s of r.segments) {
      expect(s.width).toBeGreaterThan(0);
      expect(s.fromTick).toBeGreaterThanOrEqual(0);
      expect(s.toTick).toBeGreaterThan(s.fromTick);
      expect(s.toTick).toBeLessThanOrEqual(measureTicks(ts, ms[s.mi]));
      expect(s.fromTick).toBe(covered.get(s.mi) ?? 0);
      covered.set(s.mi, s.toTick);
    }
  }
  ms.forEach((x, i) => expect(covered.get(i)).toBe(measureTicks(ts, x)));
}

describe('computeRows with a one-beat pickup (4/4)', () => {
  it('iPhone: the pickup shares the first row with bar 1; toTick = 4', () => {
    const ms = list([{ lengthTicks: 4 }, {}, {}, {}]);
    const rows = computeRows(ms, '4/4', IPHONE);
    expect(rowMis(rows)).toEqual([
      [0, 1],
      [2, 3],
    ]);
    const [pick, bar1] = rows[0].segments;
    expect(pick).toMatchObject({ mi: 0, fromTick: 0, toTick: 4, first: true, last: true });
    expect(bar1).toMatchObject({ mi: 1, fromTick: 0, toTick: 16 });
    // min widths 72 (1 cell, at least MEASURE_MIN) and 160 (4 cells), scaled to fill the row
    const pickMin = Math.max(1 * CELL_MIN, MEASURE_MIN);
    const fullMin = 4 * CELL_MIN;
    expect(pick.width).toBeCloseTo((pickMin * IPHONE) / (pickMin + fullMin), 6);
    expect(bar1.width).toBeCloseTo((fullMin * IPHONE) / (pickMin + fullMin), 6);
    expect(pick.width).toBeLessThan(bar1.width);
    expect(rowWidth(rows[0])).toBeCloseTo(IPHONE, 6);
    expectSane(rows, ms, '4/4');
  });

  it('wide screen: pickup + 4 bars on one row', () => {
    const ms = list([{ lengthTicks: 4 }, {}, {}, {}, {}]);
    const rows = computeRows(ms, '4/4', 860);
    expect(rowMis(rows)).toEqual([[0, 1, 2, 3, 4]]);
    expect(rows[0].segments[0].toTick).toBe(4);
    expect(rows[0].segments[0].width / rows[0].segments[1].width).toBeCloseTo(72 / 160, 9);
    expect(rowWidth(rows[0])).toBeCloseTo(860, 6);
    expectSane(rows, ms, '4/4');
  });

  it('division 16 pickup: 4 cells wide; toTick = 4', () => {
    const ms = list([{ division: 16, lengthTicks: 4 }, { division: 4 }, { division: 4 }]);
    const rows = computeRows(ms, '4/4', 860);
    expect(rowMis(rows)).toEqual([[0, 1, 2]]);
    expect(rows[0].segments[0].toTick).toBe(4);
    // 4 cells of CELL_MIN = 160, the same as a full bar at division 4
    expect(rows[0].segments[0].width).toBeCloseTo(rows[0].segments[1].width, 9);
    expectSane(rows, ms, '4/4');
  });

  it('division 16 pickup before a bar that must be split (iPhone)', () => {
    const ms = list([{ division: 16, lengthTicks: 4 }, { division: 16 }]);
    const rows = computeRows(ms, '4/4', IPHONE);
    expect(rowMis(rows)).toEqual([[0], [1], [1]]);
    expect(rows[0].segments[0].toTick).toBe(4);
    expect(rows.slice(1).map((r) => [r.segments[0].fromTick, r.segments[0].toTick])).toEqual([
      [0, 8],
      [8, 16],
    ]);
    expectSane(rows, ms, '4/4');
  });
});

describe('computeRows with other short bars', () => {
  it('2-beat bar mid-song and a half-note grid in a 3-beat bar', () => {
    const ms = list([{}, { lengthTicks: 8 }, { division: 2, lengthTicks: 12 }, {}]);
    const rows = computeRows(ms, '4/4', 860);
    const segs = rows.flatMap((r) => r.segments);
    expect(segs.map((s) => s.toTick)).toEqual([16, 8, 12, 16]);
    // widths follow the min widths 160, 80 (2 cells), 80 (2 half-note cells), 160
    expect(segs[1].width / segs[0].width).toBeCloseTo(0.5, 9);
    expect(segs[2].width / segs[0].width).toBeCloseTo(0.5, 9);
    expectSane(rows, ms, '4/4');
  });

  it('a 3-beat 16th bar that must be split: the last segment ends at the measure length', () => {
    const ms = list([{ division: 16, lengthTicks: 12 }]);
    const rows = computeRows(ms, '4/4', IPHONE);
    expect(rows).toHaveLength(2);
    const [a, b] = rows.map((r) => r.segments[0]);
    expect(a).toMatchObject({ mi: 0, fromTick: 0, toTick: 8, first: true, last: false });
    expect(b).toMatchObject({ mi: 0, fromTick: 8, toTick: 12, first: false, last: true });
    // the cell width is the same in both rows (the last row is only half used)
    expect(a.width).toBeCloseTo(IPHONE, 6);
    expect(b.width).toBeCloseTo(IPHONE / 2, 6);
    expectSane(rows, ms, '4/4');
  });

  it('6/8 one-eighth pickup', () => {
    const ms = list([
      { division: 6, lengthTicks: 2 },
      { division: 6 },
      { division: 6 },
    ]);
    const rows = computeRows(ms, '6/8', IPHONE);
    expect(rowMis(rows)[0]).toEqual([0, 1]);
    expect(rows[0].segments[0]).toMatchObject({ toTick: 2, first: true, last: true });
    expect(rows[0].segments[0].width).toBeLessThan(rows[0].segments[1].width);
    expectSane(rows, ms, '6/8');
  });

  it('6/8 dotted-quarter grid in a 2-eighth bar: one cell, toTick 4', () => {
    const ms = list([{ division: 2, lengthTicks: 4 }, { division: 2 }]);
    const rows = computeRows(ms, '6/8', 860);
    expect(rows[0].segments[0].toTick).toBe(4);
    // min widths: 72 (1 cell -> MEASURE_MIN) vs 80 (2 dotted-quarter cells)
    expect(rows[0].segments[0].width / rows[0].segments[1].width).toBeCloseTo(MEASURE_MIN / (2 * CELL_MIN), 9);
    expectSane(rows, ms, '6/8');
  });

  it('6/8 16th grid, 5 eighths long, split on iPhone: second segment ends at 10', () => {
    const ms = list([{ division: 12, lengthTicks: 10 }]);
    const rows = computeRows(ms, '6/8', IPHONE);
    expect(rows.map((r) => [r.segments[0].fromTick, r.segments[0].toTick])).toEqual([
      [0, 6],
      [6, 10],
    ]);
    expect(rows[1].segments[0].width).toBeCloseTo((IPHONE / 6) * 4, 6);
    expectSane(rows, ms, '6/8');
  });

  it('mixed song stays sane at several widths', () => {
    const ms = list([
      { division: 16, lengthTicks: 4 },
      { division: 8 },
      { division: 16, lengthTicks: 8 },
      { division: 16 },
      { division: 1, lengthTicks: 4 },
      { division: 4, lengthTicks: 12 },
      {},
    ]);
    for (const avail of [320, IPHONE, 520, 768, 1200]) {
      const rows = computeRows(ms, '4/4', avail);
      expectSane(rows, ms, '4/4');
      for (const r of rows) expect(rowWidth(r)).toBeLessThanOrEqual(avail + 1e-6);
    }
  });
});
