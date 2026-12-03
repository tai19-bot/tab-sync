import { useState } from 'react';
import { displayChord } from '../model/chord';
import { cellAt, eventAt } from '../model/ops';
import { canHaveTech, TECHNIQUES, TECHNIQUE_INFO, techAt } from '../model/technique';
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
  toggleTechnique,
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
  /** 数字の代わりに奏法のボタンを出している */
  const [techOpen, setTechOpen] = useState(false);

  const m = song.measures[cursor.mi];
  const current = m ? cellAt(m, cursor.tick, cursor.string) : null;
  const isRest = m ? eventAt(m, cursor.tick)?.type === 'rest' : false;
  const currentTech = m ? techAt(m, cursor.tick, cursor.string) : null;
  const techTarget = canHaveTech(current);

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
        <button
          className={cls('pad-btn mode-btn', techOpen && 'is-on')}
          onClick={() => setTechOpen(!techOpen)}
          aria-label={techOpen ? '数字の入力に戻る' : '奏法（ハンマリング・スライドなど）を付ける'}
          aria-pressed={techOpen}
        >
          奏法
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

      {techOpen ? (
        <div className="tech-panel">
          <p className="tech-hint">
            {techTarget
              ? `${cursor.string + 1}弦の「${current}」に付けます（もう一度押すと外れます）`
              : '数字の入ったマスを選んでください'}
          </p>
          <div className="tech-grid">
            {TECHNIQUES.map((t) => (
              <button
                key={t}
                className={cls('pad-btn tech-btn', currentTech === t && 'is-current')}
                disabled={!techTarget}
                aria-label={TECHNIQUE_INFO[t].name}
                onClick={() => {
                  // 付けたら数字の入力に戻る（続けて数字を打てるように）
                  if (toggleTechnique(t)) setTechOpen(false);
                }}
              >
                <b>{TECHNIQUE_INFO[t].mark}</b>
                <small>{TECHNIQUE_INFO[t].short}</small>
              </button>
            ))}
            <button
              className="pad-btn tech-btn"
              disabled={!currentTech}
              aria-label="奏法を外す"
              onClick={() => {
                if (toggleTechnique(null)) setTechOpen(false);
              }}
            >
              <b>－</b>
              <small>外す</small>
            </button>
          </div>
        </div>
      ) : (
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
      )}

      <PaletteSheet mode={paletteSheet} onClose={() => setPaletteSheet('closed')} />
    </div>
  );
}
