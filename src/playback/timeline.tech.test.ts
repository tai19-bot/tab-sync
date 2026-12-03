import { describe, expect, it } from 'vitest';
import { setFret, setTechnique } from '../model/ops';
import { createSong } from '../model/song';
import type { Song } from '../model/types';
import { OPEN_STRING_MIDI, buildTimeline, harmonicMidi } from './timeline';

/** 1小節目: tick0 に 3弦=5、tick4 に 3弦=7（奏法は各テストで付ける） */
function base(): Song {
  let s = createSong({}, 2);
  s = setFret(s, 0, 0, 2, 5);
  s = setFret(s, 0, 4, 2, 7);
  return s;
}
const noteAt = (s: Song, i: number) => buildTimeline(s).events[i].notes[0];

describe('奏法の時間割り', () => {
  it('奏法が無ければ tech も fromMidi も付かない', () => {
    const n = noteAt(base(), 1);
    expect(n).toEqual({ string: 2, midi: OPEN_STRING_MIDI[2] + 7 });
  });
  it('スライドは同じ弦の直前の音から動く', () => {
    const n = noteAt(setTechnique(base(), 0, 4, 2, 'slideUp'), 1);
    expect(n.tech).toBe('slideUp');
    expect(n.fromMidi).toBe(OPEN_STRING_MIDI[2] + 5);
    expect(n.midi).toBe(OPEN_STRING_MIDI[2] + 7);
  });
  it('前の音が無いスライドは2半音離れたところから滑り込む', () => {
    const s = setTechnique(base(), 0, 0, 2, 'slideDown');
    expect(noteAt(s, 0).fromMidi).toBe(OPEN_STRING_MIDI[2] + 7);
  });
  it('× を挟むと直前の音は忘れる', () => {
    let s = setFret(base(), 0, 2, 2, 'x');
    s = setTechnique(s, 0, 4, 2, 'slideUp');
    expect(buildTimeline(s).events[2].notes[0].fromMidi).toBe(OPEN_STRING_MIDI[2] + 5);
  });
  it('ハンマリング・プリングは音程を動かさない（弾き直さないだけ）', () => {
    const n = noteAt(setTechnique(base(), 0, 4, 2, 'hammer'), 1);
    expect(n.tech).toBe('hammer');
    expect(n.fromMidi).toBeUndefined();
  });
  it('ベンドを戻すは、直前が半音ベンドなら半音上から、それ以外は全音上から', () => {
    let s = setTechnique(base(), 0, 0, 2, 'bendHalf');
    s = setFret(s, 0, 4, 2, 5);
    s = setTechnique(s, 0, 4, 2, 'release');
    expect(noteAt(s, 1).fromMidi).toBe(OPEN_STRING_MIDI[2] + 6);
    const t = setTechnique(base(), 0, 4, 2, 'release');
    expect(noteAt(t, 1).fromMidi).toBe(OPEN_STRING_MIDI[2] + 9);
  });
  it('ハーモニクスは実際に鳴る高さ（自然ハーモニクス・それ以外は1オクターブ上）', () => {
    expect(harmonicMidi(40, 12)).toBe(52);
    expect(harmonicMidi(40, 7)).toBe(59);
    expect(harmonicMidi(40, 5)).toBe(64);
    expect(harmonicMidi(40, 3)).toBe(55);
    const s = setTechnique(base(), 0, 4, 2, 'harmonic');
    expect(noteAt(s, 1).midi).toBe(OPEN_STRING_MIDI[2] + 19);
  });
});
