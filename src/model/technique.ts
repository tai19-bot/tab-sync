/**
 * 奏法（ハンマリング・プリング・スライド・ベンド・ビブラート・ブリッジミュート・ハーモニクス・ゴーストノート）。
 * 1つの音（マス×弦）に1つまで。フレット番号が入っている弦にだけ付く（×・空の弦には付かない）。
 */
import type { Measure, NotesEvent, StringCell, TechCell, Technique } from './types';

/** 入力パッドに並べる順 */
export const TECHNIQUES: readonly Technique[] = [
  'hammer',
  'pull',
  'slideUp',
  'slideDown',
  'bendHalf',
  'bendFull',
  'release',
  'vibrato',
  'palmMute',
  'harmonic',
  'ghost',
];

export interface TechniqueInfo {
  /** TAB に書く記号 */
  mark: string;
  /** 名前（読み上げ・説明用） */
  name: string;
  /** 入力パッドのボタンに書く短い名前 */
  short: string;
  /**
   * TAB での書き方:
   * before = 数字の左（前の音からつながる）、after = 数字の右上、wrap = 数字を囲む（<12>・(5)）
   */
  place: 'before' | 'after' | 'wrap';
}

export const TECHNIQUE_INFO: Record<Technique, TechniqueInfo> = {
  hammer: { mark: 'h', name: 'ハンマリング', short: 'ハンマリング', place: 'before' },
  pull: { mark: 'p', name: 'プリング', short: 'プリング', place: 'before' },
  // スライドの記号は全角（半角の \ は日本語のフォントで ¥ に見えるため）
  slideUp: { mark: '／', name: 'スライド（上げる）', short: 'スライド上', place: 'before' },
  slideDown: { mark: '＼', name: 'スライド（下げる）', short: 'スライド下', place: 'before' },
  bendHalf: { mark: '↑½', name: 'ベンド（半音）', short: 'ベンド半音', place: 'after' },
  bendFull: { mark: '↑1', name: 'ベンド（全音）', short: 'ベンド全音', place: 'after' },
  release: { mark: '↓', name: 'ベンドを戻す', short: 'ベンド戻し', place: 'after' },
  vibrato: { mark: '~', name: 'ビブラート', short: 'ビブラート', place: 'after' },
  palmMute: { mark: 'PM', name: 'ブリッジミュート', short: 'ミュート', place: 'after' },
  harmonic: { mark: '<>', name: 'ハーモニクス', short: 'ハーモニクス', place: 'wrap' },
  ghost: { mark: '()', name: 'ゴーストノート', short: 'ゴースト', place: 'wrap' },
};

const TECH_SET = new Set<string>(TECHNIQUES);

export function isTechnique(v: unknown): v is Technique {
  return typeof v === 'string' && TECH_SET.has(v);
}

/** 奏法を付けられる音か（フレット番号が入っている） */
export function canHaveTech(cell: StringCell | undefined): cell is number {
  return typeof cell === 'number';
}

/**
 * strings に合わせて奏法を整える: 長さ6、フレット番号の無い弦・知らない値は消す。
 * 1つも残らなければ undefined（項目ごと省く）
 */
export function cleanTechs(strings: StringCell[], techs: readonly unknown[] | undefined): TechCell[] | undefined {
  if (!techs) return undefined;
  const out: TechCell[] = strings.map((cell, i) => (canHaveTech(cell) && isTechnique(techs[i]) ? techs[i] : null));
  return out.some((t) => t !== null) ? out : undefined;
}

/** 音のイベントを作る（奏法が無ければ techs を付けない） */
export function notesEvent(tick: number, strings: StringCell[], techs?: readonly unknown[]): NotesEvent {
  const t = cleanTechs(strings, techs);
  return t ? { tick, type: 'notes', strings, techs: t } : { tick, type: 'notes', strings };
}

export function techAt(m: Measure, tick: number, stringIdx: number): Technique | null {
  const ev = m.events.find((e) => e.tick === tick);
  return ev?.type === 'notes' ? (ev.techs?.[stringIdx] ?? null) : null;
}

/** TAB に書く数字（ハーモニクス <12>、ゴーストノート (5)） */
export function wrapFret(text: string, tech: Technique | null): string {
  if (tech === 'harmonic') return `<${text}>`;
  if (tech === 'ghost') return `(${text})`;
  return text;
}
