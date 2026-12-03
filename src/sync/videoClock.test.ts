import { describe, expect, it } from 'vitest';
import { VideoClock } from './videoClock';

// sample(raw, playing, rate, now): `now` is a performance.now()-style wall clock in ms.

/** A clock that is already running at `raw` from wall time `wall` (rate 1 unless given). */
function runningClock(raw = 10, wall = 0, rate = 1, stallMs?: number): VideoClock {
  const c = stallMs === undefined ? new VideoClock() : new VideoClock(stallMs);
  c.sample(raw, true, rate, wall);
  expect(c.isRunning).toBe(true);
  return c;
}

describe('VideoClock: paused', () => {
  it('now() returns the raw time without interpolation', () => {
    const c = new VideoClock();
    c.sample(5, false, 1, 0);
    expect(c.isRunning).toBe(false);
    expect(c.now(0)).toBe(5);
    expect(c.now(1000)).toBe(5);
    expect(c.now(60_000)).toBe(5);
  });

  it('follows the raw value of each paused sample (e.g. seeking while paused)', () => {
    const c = new VideoClock();
    c.sample(5, false, 1, 0);
    c.sample(42.5, false, 1, 200);
    expect(c.now(5000)).toBe(42.5);
    expect(c.isRunning).toBe(false);
  });

  it('pausing a running clock stops interpolation at the raw time', () => {
    const c = runningClock(10, 0);
    c.sample(10.2, true, 1, 200);
    c.sample(10.3, false, 1, 300);
    expect(c.isRunning).toBe(false);
    expect(c.now(300)).toBe(10.3);
    expect(c.now(2000)).toBe(10.3);
  });
});

describe('VideoClock: playing', () => {
  it('the first playing sample starts running from the raw time', () => {
    const c = new VideoClock();
    c.sample(5, false, 1, 0);
    c.sample(5, true, 1, 500);
    expect(c.isRunning).toBe(true);
    expect(c.now(500)).toBe(5);
    expect(c.now(700)).toBeCloseTo(5.2, 9);
  });

  it('a fresh clock starts running on its first playing sample', () => {
    const c = new VideoClock();
    expect(c.isRunning).toBe(false);
    c.sample(10, true, 1, 1000);
    expect(c.isRunning).toBe(true);
    expect(c.now(1000)).toBe(10);
    expect(c.now(1500)).toBeCloseTo(10.5, 9);
  });

  it('interpolates between samples with elapsed wall time', () => {
    const c = runningClock(10, 0);
    expect(c.now(100)).toBeCloseTo(10.1, 9);
    // the next sample agrees with the estimate → interpolation continues from it
    c.sample(10.2, true, 1, 200);
    expect(c.now(200)).toBeCloseTo(10.2, 9);
    expect(c.now(300)).toBeCloseTo(10.3, 9);
  });

  it('keeps interpolating when a sample repeats the previous raw value (player has not updated yet)', () => {
    const c = runningClock(10, 0);
    c.sample(10, true, 1, 200);
    c.sample(10, true, 1, 400);
    expect(c.isRunning).toBe(true);
    expect(c.now(400)).toBeCloseTo(10.4, 9);
  });

  it('scales interpolation by the playback rate (0.5)', () => {
    const c = runningClock(10, 0, 0.5);
    expect(c.now(1000)).toBeCloseTo(10.5, 9);
    c.sample(10.1, true, 0.5, 200);
    expect(c.now(200)).toBeCloseTo(10.1, 9);
    expect(c.now(400)).toBeCloseTo(10.2, 9);
  });

  it('scales interpolation by the playback rate (2)', () => {
    const c = runningClock(10, 0, 2);
    expect(c.now(1000)).toBeCloseTo(12, 9);
    c.sample(10.4, true, 2, 200);
    expect(c.now(200)).toBeCloseTo(10.4, 9);
    expect(c.now(300)).toBeCloseTo(10.6, 9);
  });

  it('treats a non-positive rate as 1', () => {
    expect(runningClock(10, 0, 0).now(1000)).toBeCloseTo(11, 9);
    expect(runningClock(10, 0, -2).now(1000)).toBeCloseTo(11, 9);
  });
});

describe('VideoClock: correcting the estimate', () => {
  it('small backward error (raw behind the estimate, < 0.3 s) moves back only 15 %', () => {
    const c = runningClock(10, 0);
    // estimate at 200 ms is 10.2; the player says 10.1 → err -0.1
    c.sample(10.1, true, 1, 200);
    expect(c.now(200)).toBeCloseTo(10.2 - 0.1 * 0.15, 9);
    expect(c.now(200)).toBeGreaterThan(10.1); // never jumps back fully
    expect(c.now(300)).toBeCloseTo(10.285, 9);
  });

  it('repeated small backward errors stay bounded, never jump back to raw, and the display keeps advancing', () => {
    const c = runningClock(10, 0);
    let wall = 0;
    let raw = 10;
    let prev = c.now(0);
    for (let i = 0; i < 10; i++) {
      wall += 200;
      raw += 0.18; // player runs 10 % slower than the interpolation assumes
      c.sample(raw, true, 1, wall);
      const shown = c.now(wall);
      expect(shown).toBeGreaterThan(raw);
      expect(shown - raw).toBeLessThan(0.3); // never drifts into "seek" territory
      expect(shown).toBeGreaterThan(prev); // display keeps moving forward
      prev = shown;
    }
  });

  it('forward error (raw ahead of the estimate) snaps forward immediately', () => {
    const c = runningClock(10, 0);
    c.sample(10.3, true, 1, 200); // estimate 10.2, err +0.1
    expect(c.now(200)).toBeCloseTo(10.3, 9);
    expect(c.now(300)).toBeCloseTo(10.4, 9);
  });

  it('large forward error (> 0.3 s) snaps (seek)', () => {
    const c = runningClock(10, 0);
    c.sample(15, true, 1, 200);
    expect(c.isRunning).toBe(true);
    expect(c.now(200)).toBe(15);
    expect(c.now(300)).toBeCloseTo(15.1, 9);
  });

  it('large backward error (> 0.3 s) snaps back (seek)', () => {
    const c = runningClock(10, 0);
    c.sample(9.5, true, 1, 200); // estimate 10.2, err -0.7
    expect(c.isRunning).toBe(true);
    expect(c.now(200)).toBe(9.5);
    expect(c.now(300)).toBeCloseTo(9.6, 9);
  });
});

describe('VideoClock: stall (ads, buffering)', () => {
  it('raw unchanged for more than stallMs (default 1000) → stops and freezes at raw', () => {
    const c = runningClock(10, 0);
    c.sample(10, true, 1, 1000); // exactly 1000 ms: not yet a stall
    expect(c.isRunning).toBe(true);
    expect(c.now(1000)).toBeCloseTo(11, 9);

    c.sample(10, true, 1, 1001);
    expect(c.isRunning).toBe(false);
    expect(c.now(1001)).toBe(10);
    expect(c.now(5000)).toBe(10);

    c.sample(10, true, 1, 3000); // still stuck
    expect(c.isRunning).toBe(false);
    expect(c.now(9000)).toBe(10);
  });

  it('resumes from raw as soon as raw changes again', () => {
    const c = runningClock(10, 0);
    c.sample(10, true, 1, 1200);
    expect(c.isRunning).toBe(false);

    c.sample(10.05, true, 1, 1500);
    expect(c.isRunning).toBe(true);
    expect(c.now(1500)).toBe(10.05);
    expect(c.now(1700)).toBeCloseTo(10.25, 9);
  });

  it('measures the stall from the last change of raw, not from the start', () => {
    const c = runningClock(10, 0);
    c.sample(10.8, true, 1, 800); // changed at 800
    c.sample(10.8, true, 1, 1700); // 900 ms since the change → still running
    expect(c.isRunning).toBe(true);
    c.sample(10.8, true, 1, 1801); // 1001 ms since the change → stall
    expect(c.isRunning).toBe(false);
    expect(c.now(1801)).toBe(10.8);
  });

  it('honours a custom stallMs', () => {
    const c = runningClock(10, 0, 1, 500);
    c.sample(10, true, 1, 500);
    expect(c.isRunning).toBe(true);
    c.sample(10, true, 1, 501);
    expect(c.isRunning).toBe(false);
    expect(c.now(800)).toBe(10);
  });

  it('after a long pause, starts running once the player time moves', () => {
    const c = new VideoClock();
    c.sample(30, false, 1, 0);
    c.sample(30, false, 1, 5000);
    c.sample(30.1, true, 1, 5200);
    expect(c.isRunning).toBe(true);
    expect(c.now(5300)).toBeCloseTo(30.2, 9);
  });
});

describe('VideoClock: reset', () => {
  it('forces the position of a running clock and keeps interpolating from there', () => {
    const c = runningClock(10, 0);
    c.reset(30, 1000);
    expect(c.isRunning).toBe(true);
    expect(c.now(1000)).toBe(30);
    expect(c.now(1500)).toBeCloseTo(30.5, 9);
  });

  it('forces the position of a paused clock', () => {
    const c = new VideoClock();
    c.sample(5, false, 1, 0);
    c.reset(30, 100);
    expect(c.isRunning).toBe(false);
    expect(c.now(100)).toBe(30);
    expect(c.now(5000)).toBe(30);
  });

  it('the next sample after reset counts as a fresh value (even if raw equals the old one)', () => {
    const c = runningClock(10, 0);
    c.reset(10, 2000);
    // raw 10 is the same number as before reset, but reset forgets lastRaw → not a stall
    c.sample(10, true, 1, 2100);
    expect(c.isRunning).toBe(true);
    // estimate 10.1, raw 10 → small backward error → only 15 % back
    expect(c.now(2100)).toBeCloseTo(10.1 - 0.1 * 0.15, 9);
  });
});

describe('VideoClock: 速度の変更と一時停止からの再開', () => {
  it('速度が変わったら、それまでの経過は古い速度で数える', () => {
    const c = new VideoClock();
    c.sample(10, true, 1, 0);
    // 値はまだ更新されていないが速度だけ 2 倍に
    c.sample(10, true, 2, 150);
    expect(c.now(150)).toBeCloseTo(10.15, 9);
    expect(c.now(250)).toBeCloseTo(10.35, 9);
  });

  it('長い一時停止のあと、再開直後の同じ値を「止まっている」と判定しない', () => {
    const c = new VideoClock();
    c.sample(5, false, 1, 0);
    c.sample(5, true, 1, 5000);
    expect(c.isRunning).toBe(true);
    c.sample(5, true, 1, 5200);
    expect(c.isRunning).toBe(true);
    expect(c.now(5200)).toBeCloseTo(5.2, 9);
  });
});
