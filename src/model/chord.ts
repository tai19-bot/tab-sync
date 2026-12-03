export const CHORD_ROOTS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
export type Accidental = '' | '#' | 'b';

/** ボタンに並べるコードの種類（'' = なし＝メジャー） */
export const CHORD_QUALITIES = [
  '',
  'm',
  '7',
  'M7',
  'm7',
  'sus4',
  '7sus4',
  'dim',
  'm7b5',
  'aug',
  'add9',
  '6',
  'm6',
  'sus2',
  '9',
  'dim7',
] as const;

export interface ChordParts {
  root: string;
  acc: Accidental;
  quality: string;
  bassRoot?: string;
  bassAcc?: Accidental;
}

/** 保存用のコード名（臨時記号は ASCII の # と b で保存する） */
export function buildChord(p: ChordParts): string {
  let s = p.root + p.acc + p.quality;
  if (p.bassRoot) s += `/${p.bassRoot}${p.bassAcc ?? ''}`;
  return s;
}

/** ボタンで組み立てられる形なら分解する。自由入力のコード名なら null */
export function parseChord(name: string): ChordParts | null {
  const m = /^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/.exec(name.trim());
  if (!m) return null;
  const quality = m[3];
  if (!(CHORD_QUALITIES as readonly string[]).includes(quality)) return null;
  const parts: ChordParts = { root: m[1], acc: m[2] as Accidental, quality };
  if (m[4]) {
    parts.bassRoot = m[4];
    parts.bassAcc = (m[5] ?? '') as Accidental;
  }
  return parts;
}

/** 表示用: # → ♯、b → ♭ */
export function displayChord(name: string): string {
  return name
    .replace(/([A-G])#/g, '$1♯')
    .replace(/([A-G])b/g, '$1♭')
    .replace(/b(5|9|13)/g, '♭$1')
    .replace(/#(5|9|11)/g, '♯$1');
}

export function qualityLabel(q: string): string {
  return q === '' ? 'なし' : displayChord(q);
}
