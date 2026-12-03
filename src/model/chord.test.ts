import { describe, expect, it } from 'vitest';
import {
  CHORD_QUALITIES,
  CHORD_ROOTS,
  buildChord,
  displayChord,
  parseChord,
  qualityLabel,
  type Accidental,
  type ChordParts,
} from './chord';

const ACCS: Accidental[] = ['', '#', 'b'];

describe('buildChord', () => {
  it('concatenates root, accidental and quality', () => {
    expect(buildChord({ root: 'C', acc: '', quality: '' })).toBe('C');
    expect(buildChord({ root: 'F', acc: '#', quality: 'm7b5' })).toBe('F#m7b5');
    expect(buildChord({ root: 'B', acc: 'b', quality: 'M7' })).toBe('BbM7');
  });

  it('adds a slash bass', () => {
    expect(buildChord({ root: 'C', acc: '', quality: '', bassRoot: 'G', bassAcc: '' })).toBe('C/G');
    expect(buildChord({ root: 'C', acc: '#', quality: '', bassRoot: 'G', bassAcc: '#' })).toBe('C#/G#');
    expect(buildChord({ root: 'A', acc: '', quality: 'm7', bassRoot: 'G' })).toBe('Am7/G');
  });
});

describe('parseChord', () => {
  it('parses plain chords', () => {
    expect(parseChord('C')).toEqual({ root: 'C', acc: '', quality: '' });
    expect(parseChord('Am')).toEqual({ root: 'A', acc: '', quality: 'm' });
    expect(parseChord('Bb')).toEqual({ root: 'B', acc: 'b', quality: '' });
    expect(parseChord('F#m7b5')).toEqual({ root: 'F', acc: '#', quality: 'm7b5' });
    expect(parseChord('Ebm')).toEqual({ root: 'E', acc: 'b', quality: 'm' });
    expect(parseChord('G7sus4')).toEqual({ root: 'G', acc: '', quality: '7sus4' });
  });

  it('parses slash chords', () => {
    expect(parseChord('C/G')).toEqual({ root: 'C', acc: '', quality: '', bassRoot: 'G', bassAcc: '' });
    expect(parseChord('C#/G#')).toEqual({ root: 'C', acc: '#', quality: '', bassRoot: 'G', bassAcc: '#' });
    expect(parseChord('Am7/Gb')).toEqual({ root: 'A', acc: '', quality: 'm7', bassRoot: 'G', bassAcc: 'b' });
  });

  it('omits bass fields for non-slash chords', () => {
    const p = parseChord('D7');
    expect(p).not.toBeNull();
    expect('bassRoot' in (p as ChordParts)).toBe(false);
  });

  it('trims surrounding whitespace', () => {
    expect(parseChord('  Dm  ')).toEqual({ root: 'D', acc: '', quality: 'm' });
  });

  it.each(['', '   ', 'N.C.', 'Cmaj7', 'C6/9', 'Am/', 'E/b', 'c', 'H7', 'Bbb', 'C#m#5', 'Csus', '(C)', 'C/H'])(
    'returns null for free text %j',
    (name) => {
      expect(parseChord(name)).toBeNull();
    },
  );

  it('round-trips every root × accidental × quality (with and without bass)', () => {
    for (const root of CHORD_ROOTS) {
      for (const acc of ACCS) {
        for (const quality of CHORD_QUALITIES) {
          const plain: ChordParts = { root, acc, quality };
          expect(parseChord(buildChord(plain))).toEqual(plain);
          for (const bassAcc of ACCS) {
            const slash: ChordParts = { root, acc, quality, bassRoot: 'E', bassAcc };
            expect(parseChord(buildChord(slash))).toEqual(slash);
          }
        }
      }
    }
  });
});

describe('displayChord', () => {
  it.each([
    ['Bb', 'B♭'],
    ['F#m7b5', 'F♯m7♭5'],
    ['C#/G#', 'C♯/G♯'],
    ['Ebm', 'E♭m'],
    ['Am7/Gb', 'Am7/G♭'],
    ['Db7b9', 'D♭7♭9'],
    ['C7#9', 'C7♯9'],
    ['C7#11', 'C7♯11'],
    ['G7b13', 'G7♭13'],
    ['Abadd9', 'A♭add9'],
  ])('%s -> %s', (input, expected) => {
    expect(displayChord(input)).toBe(expected);
  });

  it('leaves chords without accidentals unchanged', () => {
    for (const s of ['C', 'Am', 'Gsus4', 'Dm7', 'Edim7', 'Fadd9', 'N.C.']) expect(displayChord(s)).toBe(s);
  });
});

describe('qualityLabel', () => {
  it('shows なし for major and pretty-prints accidentals', () => {
    expect(qualityLabel('')).toBe('なし');
    expect(qualityLabel('m7b5')).toBe('m7♭5');
    expect(qualityLabel('M7')).toBe('M7');
  });
});
