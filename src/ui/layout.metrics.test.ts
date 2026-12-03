import { describe, expect, it } from 'vitest';
import { CELL_MIN, MEASURE_MIN } from './layout';
import { DENSE_METRICS, NORMAL_METRICS, tabCssVars, tabMetrics } from './metrics';

/** 以前 global.css に直書きしていた値（.tab-view / .tab-view.is-dense）。見た目が変わっていないことの確認用 */
const OLD_CSS_NORMAL = {
  '--head-h': '30px',
  '--chord-h': '28px',
  '--str-h': '32px',
  '--note-w': '28px',
  '--note-h': '22px',
  '--note-fs': '16px',
  '--chord-fs': '15px',
  '--barno-h': '26px',
  '--barno-fs': '12px',
};
const OLD_CSS_DENSE = {
  '--head-h': '22px',
  '--chord-h': '22px',
  '--str-h': '22px',
  '--note-w': '22px',
  '--note-h': '18px',
  '--note-fs': '14px',
  '--chord-fs': '14px',
  '--barno-h': '18px',
  '--barno-fs': '11px',
};

describe('TAB の寸法は metrics.ts の1か所で決める', () => {
  it('CSS 変数（通常）は以前の global.css と同じ値', () => {
    expect(tabCssVars(tabMetrics(false))).toEqual(OLD_CSS_NORMAL);
  });

  it('CSS 変数（詰めた表示）は以前の global.css と同じ値', () => {
    expect(tabCssVars(tabMetrics(true))).toEqual(OLD_CSS_DENSE);
  });

  it('layout.ts の既定値は通常の寸法', () => {
    expect(CELL_MIN).toBe(NORMAL_METRICS.cellMin);
    expect(MEASURE_MIN).toBe(NORMAL_METRICS.measureMin);
    expect([CELL_MIN, MEASURE_MIN]).toEqual([40, 72]);
    expect([DENSE_METRICS.cellMin, DENSE_METRICS.measureMin]).toEqual([28, 64]);
  });

  it('休符の位置（以前の 13 / 11）は数字の箱の高さから求まる', () => {
    expect((NORMAL_METRICS.noteH + 4) / 2).toBe(13);
    expect((DENSE_METRICS.noteH + 4) / 2).toBe(11);
  });
});
