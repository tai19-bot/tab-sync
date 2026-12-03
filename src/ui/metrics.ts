/**
 * TAB 表示の寸法（px）。ここが唯一の定義場所。
 * - layout.ts（折り返し計算）はここの cellMin / measureMin を使う
 * - global.css の CSS 変数（--head-h など）は TabView が tabCssVars() で .tab-view にインラインで設定する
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
  /** フレット数字の箱の高さ */
  noteH: number;
  /** フレット数字の文字サイズ */
  noteFs: number;
  /** コード名の文字サイズ */
  chordFs: number;
  /** 小節番号ボタンの高さ */
  barNoH: number;
  /** 小節番号の文字サイズ */
  barNoFs: number;
  /** 1マスの最小幅 */
  cellMin: number;
  /** 小節の最小幅 */
  measureMin: number;
}

export const NORMAL_METRICS: TabMetrics = {
  head: 30,
  chord: 28,
  str: 32,
  noteW: 28,
  noteH: 22,
  noteFs: 16,
  chordFs: 15,
  barNoH: 26,
  barNoFs: 12,
  cellMin: 40,
  measureMin: 72,
};

export const DENSE_METRICS: TabMetrics = {
  head: 22,
  chord: 22,
  str: 22,
  noteW: 22,
  noteH: 18,
  noteFs: 14,
  chordFs: 14,
  barNoH: 18,
  barNoFs: 11,
  cellMin: 28,
  measureMin: 64,
};

export function tabMetrics(dense: boolean): TabMetrics {
  return dense ? DENSE_METRICS : NORMAL_METRICS;
}

/** global.css が var(--…) で参照する CSS 変数（.tab-view の style に入れる） */
export function tabCssVars(m: TabMetrics): Record<`--${string}`, string> {
  return {
    '--head-h': `${m.head}px`,
    '--chord-h': `${m.chord}px`,
    '--str-h': `${m.str}px`,
    '--note-w': `${m.noteW}px`,
    '--note-h': `${m.noteH}px`,
    '--note-fs': `${m.noteFs}px`,
    '--chord-fs': `${m.chordFs}px`,
    '--barno-h': `${m.barNoH}px`,
    '--barno-fs': `${m.barNoFs}px`,
  };
}
