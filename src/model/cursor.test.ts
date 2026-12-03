import { describe, expect, it } from 'vitest';
import { afterInput, clampCursor, nextStep, prevStep, stringSequence, type Cursor } from './cursor';
import type { Song, TimeSig } from './types';

/** Song whose measures have the given divisions (ids m0, m1, …). */
function songWith(divisions: number[], timeSig: TimeSig = '4/4'): Song {
  return Object.freeze({
    id: 's',
    schemaVersion: 1,
    title: '',
    artist: '',
    timeSig,
    bpm: 120,
    defaultDivision: divisions[0],
    youtube: null,
    syncPoints: [{ measureId: 'm0', timeSec: 0 }],
    measures: divisions.map((division, i) => ({ id: `m${i}`, division, chords: [], events: [] })),
    createdAt: 0,
    updatedAt: 0,
  }) as Song;
}

const cur = (mi: number, tick: number, string = 0): Cursor => ({ mi, tick, string });

describe('stringSequence', () => {
  it('6to1 goes from the low E (index 5) to the high E (index 0)', () => {
    expect(stringSequence('6to1')).toEqual([5, 4, 3, 2, 1, 0]);
    expect(stringSequence('1to6')).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('nextStep', () => {
  const song = songWith([4, 8, 16]);

  it('moves one cell within the measure and keeps the string', () => {
    expect(nextStep(song, cur(0, 0, 3))).toEqual({ cursor: cur(0, 4, 3), needsAppend: false });
    expect(nextStep(song, cur(1, 6))).toEqual({ cursor: cur(1, 8), needsAppend: false });
    expect(nextStep(song, cur(2, 14))).toEqual({ cursor: cur(2, 15), needsAppend: false });
  });

  it('snaps an off-grid tick to the next grid cell', () => {
    expect(nextStep(song, cur(0, 5)).cursor.tick).toBe(8);
    expect(nextStep(song, cur(0, 1)).cursor.tick).toBe(4);
  });

  it('crosses the measure boundary to tick 0 of the next measure', () => {
    expect(nextStep(song, cur(0, 12, 2))).toEqual({ cursor: cur(1, 0, 2), needsAppend: false });
    expect(nextStep(song, cur(1, 14))).toEqual({ cursor: cur(2, 0), needsAppend: false });
  });

  it('signals needsAppend after the last cell of the last measure', () => {
    expect(nextStep(song, cur(2, 15, 4))).toEqual({ cursor: cur(3, 0, 4), needsAppend: true });
  });

  it('division 1 jumps straight to the next measure', () => {
    const s = songWith([1, 1]);
    expect(nextStep(s, cur(0, 0))).toEqual({ cursor: cur(1, 0), needsAppend: false });
    expect(nextStep(s, cur(1, 0)).needsAppend).toBe(true);
  });

  it('uses the 3/4 and 6/8 bar lengths', () => {
    const s34 = songWith([3, 3], '3/4');
    expect(nextStep(s34, cur(0, 4)).cursor).toEqual(cur(0, 8));
    expect(nextStep(s34, cur(0, 8)).cursor).toEqual(cur(1, 0));
    const s68 = songWith([2], '6/8');
    expect(nextStep(s68, cur(0, 0)).cursor).toEqual(cur(0, 6));
    expect(nextStep(s68, cur(0, 6))).toEqual({ cursor: cur(1, 0), needsAppend: true });
  });

  it('does not mutate the cursor', () => {
    const c = Object.freeze(cur(0, 12));
    nextStep(song, c);
    expect(c).toEqual(cur(0, 12));
  });
});

describe('prevStep', () => {
  it('moves one cell back within the measure', () => {
    const s = songWith([4]);
    expect(prevStep(s, cur(0, 8, 2))).toEqual(cur(0, 4, 2));
    expect(prevStep(s, cur(0, 4))).toEqual(cur(0, 0));
  });

  it('snaps an off-grid tick down to the previous grid cell', () => {
    const s = songWith([4]);
    expect(prevStep(s, cur(0, 5)).tick).toBe(4);
    expect(prevStep(s, cur(0, 6)).tick).toBe(4);
    expect(prevStep(s, cur(0, 3)).tick).toBe(0);
  });

  it('stays at tick 0 of the first measure', () => {
    const s = songWith([4, 4]);
    expect(prevStep(s, cur(0, 0, 3))).toEqual(cur(0, 0, 3));
  });

  it.each([
    [4, 12],
    [8, 14],
    [16, 15],
    [2, 8],
    [1, 0],
  ])('4/4: from tick 0 goes to the last cell of the previous measure (division %i -> tick %i)', (prevDiv, tick) => {
    const s = songWith([prevDiv, 4]);
    expect(prevStep(s, cur(1, 0, 1))).toEqual(cur(0, tick, 1));
  });

  it('uses the previous measure division, not the current one', () => {
    const s = songWith([16, 1]);
    expect(prevStep(s, cur(1, 0))).toEqual(cur(0, 15));
  });

  it('3/4 and 6/8 bars', () => {
    expect(prevStep(songWith([3, 12], '3/4'), cur(1, 0))).toEqual(cur(0, 8));
    expect(prevStep(songWith([6, 3], '3/4'), cur(1, 0))).toEqual(cur(0, 10));
    expect(prevStep(songWith([2, 2], '6/8'), cur(1, 0))).toEqual(cur(0, 6));
    expect(prevStep(songWith([12, 2], '6/8'), cur(1, 0))).toEqual(cur(0, 11));
  });

  it('nextStep followed by prevStep returns to the same cell', () => {
    const s = songWith([4, 8, 16, 2]);
    let c = cur(0, 0);
    const visited: Cursor[] = [];
    for (;;) {
      visited.push(c);
      const move = nextStep(s, c);
      if (move.needsAppend) break;
      c = move.cursor;
    }
    expect(visited).toHaveLength(4 + 8 + 16 + 2);
    for (let i = visited.length - 1; i > 0; i--) expect(prevStep(s, visited[i])).toEqual(visited[i - 1]);
  });
});

describe('afterInput', () => {
  const song = songWith([4, 4]);

  it("'step' mode = nextStep and keeps the string", () => {
    expect(afterInput(song, cur(0, 0, 2), 'step', '6to1')).toEqual({ cursor: cur(0, 4, 2), needsAppend: false });
    expect(afterInput(song, cur(1, 12, 2), 'step', '1to6')).toEqual({ cursor: cur(2, 0, 2), needsAppend: true });
  });

  it("'string' mode with '6to1' moves to the next higher string on the same tick", () => {
    expect(afterInput(song, cur(0, 4, 5), 'string', '6to1')).toEqual({ cursor: cur(0, 4, 4), needsAppend: false });
    expect(afterInput(song, cur(0, 4, 1), 'string', '6to1')).toEqual({ cursor: cur(0, 4, 0), needsAppend: false });
  });

  it("'string' mode with '6to1' wraps from string 1 to string 6 of the next cell", () => {
    expect(afterInput(song, cur(0, 4, 0), 'string', '6to1')).toEqual({ cursor: cur(0, 8, 5), needsAppend: false });
    expect(afterInput(song, cur(0, 12, 0), 'string', '6to1')).toEqual({ cursor: cur(1, 0, 5), needsAppend: false });
  });

  it("'string' mode with '1to6' moves down and wraps from string 6 to string 1 of the next cell", () => {
    expect(afterInput(song, cur(0, 0, 0), 'string', '1to6')).toEqual({ cursor: cur(0, 0, 1), needsAppend: false });
    expect(afterInput(song, cur(0, 0, 4), 'string', '1to6')).toEqual({ cursor: cur(0, 0, 5), needsAppend: false });
    expect(afterInput(song, cur(0, 0, 5), 'string', '1to6')).toEqual({ cursor: cur(0, 4, 0), needsAppend: false });
  });

  it("'string' mode reports needsAppend when wrapping past the last cell", () => {
    expect(afterInput(song, cur(1, 12, 0), 'string', '6to1')).toEqual({ cursor: cur(2, 0, 5), needsAppend: true });
    expect(afterInput(song, cur(1, 12, 5), 'string', '1to6')).toEqual({ cursor: cur(2, 0, 0), needsAppend: true });
  });

  it('six inputs in string mode cover all strings and advance exactly one cell', () => {
    let c = cur(0, 0, 5);
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) {
      seen.push(c.string);
      c = afterInput(song, c, 'string', '6to1').cursor;
    }
    expect(seen).toEqual([5, 4, 3, 2, 1, 0]);
    expect(c).toEqual(cur(0, 4, 5));
  });
});

describe('clampCursor', () => {
  const song = songWith([4, 8, 16]);

  it('leaves a valid cursor unchanged', () => {
    expect(clampCursor(song, cur(1, 6, 3))).toEqual(cur(1, 6, 3));
  });

  it('clamps the measure index', () => {
    expect(clampCursor(song, cur(9, 0)).mi).toBe(2);
    expect(clampCursor(song, cur(-1, 0)).mi).toBe(0);
    // cursor returned by nextStep with needsAppend (mi = length)
    expect(clampCursor(song, cur(3, 0))).toEqual(cur(2, 0));
  });

  it('snaps the tick down to the grid of that measure', () => {
    expect(clampCursor(song, cur(0, 7)).tick).toBe(4);
    expect(clampCursor(song, cur(1, 7)).tick).toBe(6);
    expect(clampCursor(song, cur(2, 7)).tick).toBe(7);
  });

  it('clamps the tick to the last cell of the bar and to 0', () => {
    expect(clampCursor(song, cur(0, 99)).tick).toBe(12);
    expect(clampCursor(song, cur(1, 16)).tick).toBe(14);
    expect(clampCursor(song, cur(2, 16)).tick).toBe(15);
    expect(clampCursor(song, cur(0, -3)).tick).toBe(0);
    expect(clampCursor(songWith([3], '3/4'), cur(0, 12)).tick).toBe(8);
  });

  it('clamps the string to 0..5', () => {
    expect(clampCursor(song, cur(0, 0, 9)).string).toBe(5);
    expect(clampCursor(song, cur(0, 0, -2)).string).toBe(0);
  });
});
