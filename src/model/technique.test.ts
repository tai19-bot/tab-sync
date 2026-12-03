import { describe, expect, it } from 'vitest';
import { mergeSongs } from './merge';
import { CURRENT_SCHEMA, migrateSong } from './migrate';
import { clearCell, duplicateRange, setColumn, setFret, setTechnique } from './ops';
import { createSong } from './song';
import { cleanTechs, notesEvent, TECHNIQUES, TECHNIQUE_INFO, techAt, wrapFret } from './technique';
import type { NotesEvent, Song } from './types';
import { normalizeSong, parseBackupText, parseSharedSong } from './validate';

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/** 1小節目の tick 0 に 5弦=3, 4弦=5 の音がある曲 */
function songWithNotes(): Song {
  let s = createSong({}, 2);
  s = setFret(s, 0, 0, 4, 3);
  s = setFret(s, 0, 0, 3, 5);
  s = setFret(s, 0, 4, 3, 7);
  return deepFreeze(s);
}

const evAt = (s: Song, mi: number, tick: number) => s.measures[mi].events.find((e) => e.tick === tick) as NotesEvent;

describe('cleanTechs / notesEvent', () => {
  it('数字の入った弦の奏法だけ残し、長さ6にそろえる', () => {
    expect(cleanTechs([3, 'x', null, 5, null, null], ['hammer', 'vibrato', 'pull', 'bendFull'])).toEqual([
      'hammer',
      null,
      null,
      'bendFull',
      null,
      null,
    ]);
  });
  it('知らない値は外し、何も残らなければ undefined', () => {
    expect(cleanTechs([3, null, null, null, null, null], ['tapping'])).toBeUndefined();
    expect(cleanTechs([3, null, null, null, null, null], undefined)).toBeUndefined();
  });
  it('notesEvent は奏法が無ければ techs を付けない', () => {
    expect(notesEvent(0, [1, null, null, null, null, null], [null])).toEqual({
      tick: 0,
      type: 'notes',
      strings: [1, null, null, null, null, null],
    });
  });
  it('すべての奏法に記号と名前がある', () => {
    for (const t of TECHNIQUES) {
      expect(TECHNIQUE_INFO[t].mark).not.toBe('');
      expect(TECHNIQUE_INFO[t].name).not.toBe('');
    }
  });
  it('ハーモニクスとゴーストノートは数字を囲む', () => {
    expect(wrapFret('12', 'harmonic')).toBe('<12>');
    expect(wrapFret('5', 'ghost')).toBe('(5)');
    expect(wrapFret('5', 'hammer')).toBe('5');
  });
});

describe('setTechnique', () => {
  it('音に付ける・外す（同じなら同じ曲を返す）', () => {
    const s = songWithNotes();
    const a = setTechnique(s, 0, 4, 3, 'hammer');
    expect(techAt(a.measures[0], 4, 3)).toBe('hammer');
    expect(evAt(a, 0, 4).techs).toEqual([null, null, null, 'hammer', null, null]);
    expect(setTechnique(a, 0, 4, 3, 'hammer')).toBe(a);
    const b = setTechnique(a, 0, 4, 3, null);
    expect(evAt(b, 0, 4).techs).toBeUndefined();
    // 他の小節はそのまま共有される
    expect(a.measures[1]).toBe(s.measures[1]);
  });
  it('数字の無いマス・× には付けない', () => {
    const s = songWithNotes();
    expect(setTechnique(s, 0, 0, 0, 'vibrato')).toBe(s); // 1弦は空
    expect(setTechnique(s, 0, 8, 3, 'vibrato')).toBe(s); // その列に音が無い
    const x = setFret(s, 0, 0, 0, 'x');
    expect(setTechnique(x, 0, 0, 0, 'vibrato')).toBe(x);
  });
  it('同じ列の別の弦の奏法は別々に持てる', () => {
    let s = setTechnique(songWithNotes(), 0, 0, 4, 'palmMute');
    s = setTechnique(s, 0, 0, 3, 'harmonic');
    expect(evAt(s, 0, 0).techs).toEqual([null, null, null, 'harmonic', 'palmMute', null]);
  });
});

describe('ほかの編集と奏法', () => {
  const marked = () => deepFreeze(setTechnique(songWithNotes(), 0, 0, 3, 'slideUp'));

  it('数字を変えても奏法は残る', () => {
    const s = setFret(marked(), 0, 0, 3, 9);
    expect(techAt(s.measures[0], 0, 3)).toBe('slideUp');
  });
  it('× にすると奏法は消える', () => {
    const s = setFret(marked(), 0, 0, 3, 'x');
    expect(evAt(s, 0, 0).techs).toBeUndefined();
  });
  it('同じ列の別の弦を変えても奏法は残る', () => {
    const s = setFret(marked(), 0, 0, 0, 1);
    expect(techAt(s.measures[0], 0, 3)).toBe('slideUp');
  });
  it('その弦を消すと奏法も消える・別の弦を消しても残る', () => {
    expect(evAt(clearCell(marked(), 0, 0, 3), 0, 0).techs).toBeUndefined();
    expect(techAt(clearCell(marked(), 0, 0, 4).measures[0], 0, 3)).toBe('slideUp');
  });
  it('押さえ方で列を置き換えても、数字が残る弦の奏法は残る', () => {
    const s = setColumn(marked(), 0, 0, [0, 1, 0, 2, 3, null]);
    expect(evAt(s, 0, 0).techs).toEqual([null, null, null, 'slideUp', null, null]);
    const t = setColumn(marked(), 0, 0, [0, 1, 0, null, 3, null]);
    expect(evAt(t, 0, 0).techs).toBeUndefined();
  });
  it('小節の複製でも奏法はそのまま', () => {
    const s = duplicateRange(marked(), 0, 0);
    expect(techAt(s.measures[1], 0, 3)).toBe('slideUp');
  });
});

describe('保存形式 v3', () => {
  it('今の版は 3', () => {
    expect(CURRENT_SCHEMA).toBe(3);
  });
  it('v2 の曲は中身を変えずに v3 になる', () => {
    const v2 = deepFreeze({ ...songWithNotes(), schemaVersion: 2 });
    const out = migrateSong(v2);
    expect(out.schemaVersion).toBe(3);
    expect(out.measures).toBe(v2.measures);
  });
  it('バックアップ・共有の読み込みで奏法が残る', () => {
    const s = setTechnique(songWithNotes(), 0, 4, 3, 'bendHalf');
    const back = parseBackupText(JSON.stringify(s)).songs[0];
    expect(techAt(back.measures[0], 4, 3)).toBe('bendHalf');
    const shared = parseSharedSong(JSON.parse(JSON.stringify(s)));
    expect(techAt(shared.measures[0], 4, 3)).toBe('bendHalf');
  });
  it('知らない奏法・数字の無い弦の奏法は、曲を断らずに外す', () => {
    const s = structuredClone(songWithNotes()) as Song;
    const ev = evAt(s, 0, 0);
    ev.techs = ['vibrato', null, null, 'tapping' as never, 'ghost', null];
    const out = parseBackupText(JSON.stringify(s)).songs[0];
    expect(evAt(out, 0, 0).techs).toEqual([null, null, null, null, 'ghost', null]);
  });
  it('長さ6でない techs は形式エラー', () => {
    const s = structuredClone(songWithNotes()) as Song;
    evAt(s, 0, 0).techs = ['ghost'];
    expect(() => parseBackupText(JSON.stringify(s))).toThrow();
  });
  it('normalizeSong は奏法の無い列に techs を付けない', () => {
    const out = normalizeSong(songWithNotes());
    expect(out.measures[0].events.every((e) => !('techs' in e))).toBe(true);
  });
});

describe('連動共有のマージ', () => {
  it('相手が付けた奏法は、自分が触っていない小節ならそのまま入る', () => {
    const base = songWithNotes();
    const remote = setTechnique(base, 0, 4, 3, 'pull');
    const local = setFret(base, 1, 0, 0, 2);
    const r = mergeSongs(base, local, remote);
    expect(techAt(r.song.measures[0], 4, 3)).toBe('pull');
    expect(r.song.measures[1].events.length).toBe(1);
  });
  it('同じ音の奏法を両方が変えたら、この端末のほうを残す', () => {
    const base = songWithNotes();
    const remote = setTechnique(base, 0, 4, 3, 'pull');
    const local = setTechnique(base, 0, 4, 3, 'hammer');
    expect(techAt(mergeSongs(base, local, remote).song.measures[0], 4, 3)).toBe('hammer');
  });
});
