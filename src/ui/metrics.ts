/**
 * TAB 表示の寸法（px）。global.css の CSS 変数（.tab-view / .tab-view.is-dense）と合わせること。
 *
 * - normal: 入力用。マスをタップしやすい大きさ
 * - dense : 再生を見る用。マス幅・弦の間隔を詰めて多くの小節を表示する（数字は 14px の太字で読める大きさを保つ）
 */
export interface TabMetrics {
  /** 小節番号・セクション名の行（下の余白を含む） */
  head: number;
  /** コード名の行 */
  chord: number;
  /** 弦の間隔 */
  str: number;
  /** フレット数字の箱の幅 */
  noteW: number;
  /** 1マスの最小幅 */
  cellMin: number;
  /** 小節の最小幅 */
  measureMin: number;
}

export const NORMAL_METRICS: TabMetrics = { head: 30, chord: 28, str: 32, noteW: 28, cellMin: 40, measureMin: 72 };
export const DENSE_METRICS: TabMetrics = { head: 22, chord: 22, str: 22, noteW: 22, cellMin: 28, measureMin: 64 };

export function tabMetrics(dense: boolean): TabMetrics {
  return dense ? DENSE_METRICS : NORMAL_METRICS;
}

// 以前の定数名（通常の寸法）
export const HEAD_H = NORMAL_METRICS.head;
export const CHORD_H = NORMAL_METRICS.chord;
export const STRING_H = NORMAL_METRICS.str;
export const NOTE_W = NORMAL_METRICS.noteW;
