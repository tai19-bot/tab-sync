import { useState } from 'react';
import { displayChord } from '../model/chord';
import { cellAt, eventAt } from '../model/ops';
import { MAX_FRET } from '../model/types';
import {
  inputClear,
  inputFret,
  inputRest,
  inputShape,
  moveStep,
  moveString,
  redo,
  setPadMode,
  undo,
  useEditor,
} from '../state/editor';
import { updateSettings, useSettings } from '../state/settings';
import { cls, PadCloseHandle, shapeText } from './common';
import { PaletteSheet } from './PaletteSheet';

const COLS = 7;
/** 右下に固定するボタン（×・休符・消去）の数 */
const SPECIAL_COUNT = 3;

export function FretPad({ compact = false }: { compact?: boolean }) {
  const song = useEditor((s) => s.song)!;
  const cursor = useEditor((s) => s.cursor);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const advanceMode = useSettings((s) => s.settings.advanceMode);
  const palette = useSettings((s) => s.palette);
  const maxFret = Math.min(MAX_FRET, useSettings((s) => s.settings.maxFret) ?? MAX_FRET);
  const frets = Array.from({ length: maxFret + 1 }, (_, i) => i);
  // ×・休符・消去が常に右下に来るよう、余ったマスを空けておく
  const blanks = (COLS - ((frets.length + SPECIAL_COUNT) % COLS)) % COLS;
  const [paletteSheet, setPaletteSheet] = useState<'closed' | 'register' | 'manage'>('closed');

  const m = song.measures[cursor.mi];
  const current = m ? cellAt(m, cursor.tick, cursor.string) : null;
  const isRest = m ? eventAt(m, cursor.tick)?.type === 'rest' : false;

  return (
    <div className={cls('pad noselect', compact && 'is-compact')}>
      <PadCloseHandle onClose={() => setPadMode('hidden')} />
      <div className="pad-controls">
        <button className="pad-btn" onClick={() => moveString(-1)} aria-label="1弦側へ">
          ↑
        </button>
        <button className="pad-btn" onClick={() => moveString(1)} aria-label="6弦側へ">
          ↓
        </button>
        <button className="pad-btn" onClick={() => moveStep(-1)} aria-label="前のマス">
          ◀
        </button>
        <button className="pad-btn" onClick={() => moveStep(1)} aria-label="次のマス">
          ▶
        </button>
        <button
          className="pad-btn mode-btn"
          onClick={() => updateSettings({ advanceMode: advanceMode === 'string' ? 'step' : 'string' })}
          aria-label="入力後の移動を切り替え"
        >
          {advanceMode === 'string' ? '和音' : '単音'}
        </button>
        <button className="pad-btn" onClick={undo} disabled={!canUndo} aria-label="元に戻す">
          ↶
        </button>
        <button className="pad-btn" onClick={redo} disabled={!canRedo} aria-label="やり直し">
          ↷
        </button>
      </div>

      <div className="palette">
        <div className="palette-scroll">
          {(song.voicings ?? []).map((v) => (
            <button
              key={`song-${v.chordName}`}
              className="chip chip-song"
              onClick={() => inputShape({ id: `song-${v.chordName}`, label: v.chordName, chordName: v.chordName, strings: v.strings })}
            >
              <b>{displayChord(v.chordName)}</b>
              <small>{shapeText(v.strings)}</small>
            </button>
          ))}
          {(song.voicings?.length ?? 0) > 0 && palette.length > 0 && <span className="chip-divider" />}
          {palette.map((p) => (
            <button key={p.id} className="chip" onClick={() => inputShape(p)}>
              <b>{p.label}</b>
              <small>{shapeText(p.strings)}</small>
            </button>
          ))}
        </div>
        <button className="chip chip-action" onClick={() => setPaletteSheet('register')} aria-label="このマスをパレットに登録">
          <b>＋</b>
          <small>登録</small>
        </button>
        <button className="chip chip-action" onClick={() => setPaletteSheet('manage')} aria-label="パレットを編集">
          <b>✎</b>
          <small>編集</small>
        </button>
      </div>

      <div className="fret-grid">
        {frets.map((n) => (
          <button key={n} className={cls('pad-btn fret-btn', current === n && 'is-current')} onClick={() => inputFret(n)}>
            {n}
          </button>
        ))}
        {Array.from({ length: blanks }, (_, i) => (
          <span key={`blank-${i}`} />
        ))}
        <button className={cls('pad-btn fret-btn', current === 'x' && 'is-current')} onClick={() => inputFret('x')}>
          ×
        </button>
        <button className={cls('pad-btn fret-btn small-text', isRest && 'is-current')} onClick={inputRest}>
          休符
        </button>
        <button className="pad-btn fret-btn small-text" onClick={inputClear}>
          消去
        </button>
      </div>

      <PaletteSheet mode={paletteSheet} onClose={() => setPaletteSheet('closed')} />
    </div>
  );
}
