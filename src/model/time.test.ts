import { describe, expect, it } from 'vitest';
import {
  TIME_SIGS,
  barSeconds,
  beatsPerBar,
  chordSlotTicks,
  defaultDivision,
  divisionLabel,
  divisionOptions,
  isOnGrid,
  isValidDivision,
  mapDivision,
  stepTicks,
  tickLabel,
  ticksPerBar,
  ticksPerBeat,
} from './time';
import type { TimeSig } from './types';

describe('ticksPerBar / beatsPerBar / ticksPerBeat', () => {
  it.each([
    ['4/4', 16, 4, 4],
    ['3/4', 12, 3, 4],
    ['6/8', 12, 2, 6],
  ] as const)('%s: bar=%i ticks, %i beats, %i ticks/beat', (ts, bar, beats, tpb) => {
    expect(ticksPerBar(ts)).toBe(bar);
    expect(beatsPerBar(ts)).toBe(beats);
    expect(ticksPerBeat(ts)).toBe(tpb);
    expect(beats * tpb).toBe(bar);
  });

  it('TIME_SIGS lists the three supported signatures', () => {
    expect([...TIME_SIGS]).toEqual(['4/4', '3/4', '6/8']);
  });
});

describe('barSeconds', () => {
  it('4/4 at 120 BPM is 2 seconds', () => {
    expect(barSeconds('4/4', 120)).toBe(2);
  });
  it('3/4 at 120 BPM is 1.5 seconds', () => {
    expect(barSeconds('3/4', 120)).toBe(1.5);
  });
  it('6/8 counts dotted quarters: 2 beats at 120 BPM is 1 second', () => {
    expect(barSeconds('6/8', 120)).toBe(1);
  });
  it('scales inversely with BPM', () => {
    expect(barSeconds('4/4', 60)).toBe(4);
    expect(barSeconds('4/4', 90)).toBeCloseTo(8 / 3, 10);
  });
});

describe('divisionOptions / defaultDivision / isValidDivision / stepTicks', () => {
  it('lists the divisions per time signature', () => {
    expect([...divisionOptions('4/4')]).toEqual([1, 2, 4, 8, 16]);
    expect([...divisionOptions('3/4')]).toEqual([1, 3, 6, 12]);
    expect([...divisionOptions('6/8')]).toEqual([1, 2, 6, 12]);
  });

  it.each(TIME_SIGS.map((ts) => [ts]))('%s: every option yields an integer step and the default is an option', (ts) => {
    for (const d of divisionOptions(ts)) {
      expect(Number.isInteger(stepTicks(ts, d))).toBe(true);
      expect(isValidDivision(ts, d)).toBe(true);
    }
    expect(divisionOptions(ts)).toContain(defaultDivision(ts));
  });

  it('default division is one beat per cell', () => {
    expect(defaultDivision('4/4')).toBe(4);
    expect(defaultDivision('3/4')).toBe(3);
    expect(defaultDivision('6/8')).toBe(2);
  });

  it('rejects divisions not offered for the time signature', () => {
    expect(isValidDivision('4/4', 3)).toBe(false);
    expect(isValidDivision('4/4', 12)).toBe(false);
    expect(isValidDivision('3/4', 4)).toBe(false);
    expect(isValidDivision('6/8', 3)).toBe(false);
    expect(isValidDivision('6/8', 0)).toBe(false);
  });

  it('stepTicks = ticks per cell', () => {
    expect(stepTicks('4/4', 1)).toBe(16);
    expect(stepTicks('4/4', 4)).toBe(4);
    expect(stepTicks('4/4', 16)).toBe(1);
    expect(stepTicks('3/4', 3)).toBe(4);
    expect(stepTicks('6/8', 2)).toBe(6);
    expect(stepTicks('6/8', 6)).toBe(2);
  });
});

describe('isOnGrid', () => {
  it('checks tick against the cell size', () => {
    expect(isOnGrid('4/4', 4, 0)).toBe(true);
    expect(isOnGrid('4/4', 4, 8)).toBe(true);
    expect(isOnGrid('4/4', 4, 2)).toBe(false);
    expect(isOnGrid('4/4', 8, 2)).toBe(true);
    expect(isOnGrid('4/4', 8, 3)).toBe(false);
    expect(isOnGrid('4/4', 16, 15)).toBe(true);
    expect(isOnGrid('4/4', 1, 4)).toBe(false);
    expect(isOnGrid('6/8', 2, 6)).toBe(true);
    expect(isOnGrid('6/8', 2, 4)).toBe(false);
    expect(isOnGrid('3/4', 3, 8)).toBe(true);
    expect(isOnGrid('3/4', 3, 6)).toBe(false);
  });
});

describe('divisionLabel', () => {
  it.each([
    ['4/4', 1, '1小節'],
    ['4/4', 2, '2分'],
    ['4/4', 4, '4分'],
    ['4/4', 8, '8分'],
    ['4/4', 16, '16分'],
    ['3/4', 1, '1小節'],
    ['3/4', 3, '4分'],
    ['3/4', 6, '8分'],
    ['3/4', 12, '16分'],
    ['6/8', 1, '1小節'],
    ['6/8', 2, '付点4分'],
    ['6/8', 6, '8分'],
    ['6/8', 12, '16分'],
  ] as const)('%s division %i -> %s', (ts, d, label) => {
    expect(divisionLabel(ts, d)).toBe(label);
  });

  it('falls back to "N分割" for a cell size without a note name', () => {
    expect(divisionLabel('4/4', 3)).toBe('3分割');
  });
});

describe('mapDivision', () => {
  it.each([
    // 4/4 -> 3/4
    ['4/4', '3/4', 1, 1],
    ['4/4', '3/4', 2, 3],
    ['4/4', '3/4', 4, 3],
    ['4/4', '3/4', 8, 6],
    ['4/4', '3/4', 16, 12],
    // 4/4 -> 6/8
    ['4/4', '6/8', 2, 6],
    ['4/4', '6/8', 4, 6],
    ['4/4', '6/8', 8, 6],
    ['4/4', '6/8', 16, 12],
    // 3/4 -> 4/4
    ['3/4', '4/4', 3, 4],
    ['3/4', '4/4', 6, 8],
    ['3/4', '4/4', 12, 16],
    // 3/4 -> 6/8
    ['3/4', '6/8', 1, 1],
    ['3/4', '6/8', 3, 6],
    ['3/4', '6/8', 6, 6],
    ['3/4', '6/8', 12, 12],
    // 6/8 -> 4/4
    ['6/8', '4/4', 2, 8],
    ['6/8', '4/4', 6, 8],
    ['6/8', '4/4', 12, 16],
    // 6/8 -> 3/4
    ['6/8', '3/4', 2, 6],
    ['6/8', '3/4', 6, 6],
    ['6/8', '3/4', 12, 12],
  ] as const)('%s -> %s: division %i maps to %i', (from, to, d, expected) => {
    expect(mapDivision(from, to, d)).toBe(expected);
  });

  it('is the identity when the signature does not change', () => {
    for (const ts of TIME_SIGS) {
      for (const d of divisionOptions(ts)) expect(mapDivision(ts, ts, d)).toBe(d);
    }
  });

  it('always yields a valid division whose grid contains every old grid point', () => {
    for (const from of TIME_SIGS) {
      for (const to of TIME_SIGS) {
        for (const d of divisionOptions(from)) {
          const out = mapDivision(from, to, d);
          expect(isValidDivision(to, out)).toBe(true);
          if (d !== 1) expect(stepTicks(from, d) % stepTicks(to, out)).toBe(0);
        }
      }
    }
  });

  it('falls back to the finest grid when nothing divides the old cell', () => {
    // 4/4 division 3 is not a real option (16/3 ticks per cell)
    expect(mapDivision('4/4', '3/4', 3)).toBe(12);
  });
});

describe('chordSlotTicks', () => {
  it('coarse = one slot per beat', () => {
    expect(chordSlotTicks('4/4', false)).toEqual([0, 4, 8, 12]);
    expect(chordSlotTicks('3/4', false)).toEqual([0, 4, 8]);
    expect(chordSlotTicks('6/8', false)).toEqual([0, 6]);
  });
  it('fine = every 8th note', () => {
    expect(chordSlotTicks('4/4', true)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(chordSlotTicks('3/4', true)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(chordSlotTicks('6/8', true)).toEqual([0, 2, 4, 6, 8, 10]);
  });
});

describe('tickLabel', () => {
  it.each([
    ['4/4', 0, '1拍目'],
    ['4/4', 4, '2拍目'],
    ['4/4', 6, '2拍目の裏'],
    ['4/4', 5, '2拍目の16分2つ目'],
    ['4/4', 7, '2拍目の16分4つ目'],
    ['4/4', 12, '4拍目'],
    ['4/4', 15, '4拍目の16分4つ目'],
    ['3/4', 8, '3拍目'],
    ['3/4', 10, '3拍目の裏'],
    ['3/4', 1, '1拍目の16分2つ目'],
    ['6/8', 0, '1拍目'],
    ['6/8', 2, '1拍目の2つ目の8分'],
    ['6/8', 4, '1拍目の3つ目の8分'],
    ['6/8', 6, '2拍目'],
    ['6/8', 10, '2拍目の3つ目の8分'],
  ] as const)('%s tick %i -> %s', (ts: TimeSig, tick: number, label: string) => {
    expect(tickLabel(ts, tick)).toBe(label);
  });

  // 6/8 has a 16th-note grid (division 12), but odd ticks produce "1.5つ目" style labels.
  it('6/8 odd (16th-note) ticks get a label without a fractional ordinal', () => {
    expect(tickLabel('6/8', 1)).not.toMatch(/\d\.\d/);
  });
});
