import { useState } from 'react';
import {
  CHORD_QUALITIES,
  CHORD_ROOTS,
  buildChord,
  displayChord,
  parseChord,
  qualityLabel,
  type Accidental,
  type ChordParts,
} from '../model/chord';
import { eventAt, usedChordNames, voicingFor } from '../model/ops';
import { isOnGrid, tickLabel } from '../model/time';
import { useSettings } from '../state/settings';
import {
  closeChordPad,
  commitChord,
  deleteChord,
  redo,
  setChordFine,
  setPadMode,
  undo,
  useEditor,
  type ChordTarget,
} from '../state/editor';
import { cls, PadCloseHandle, shapeText } from './common';

/** 前回組み立てたコード（空の位置を開いたときの初期値） */
let lastParts: ChordParts = { root: 'C', acc: '', quality: '' };

export function ChordPad({ compact = false }: { compact?: boolean }) {
  const target = useEditor((s) => s.chordTarget);
  if (!target) return null;
  // 位置が変わったら入力状態を作り直す
  return <ChordPadInner key={`${target.mi}-${target.tick}`} target={target} compact={compact} />;
}

function ChordPadInner({ target, compact }: { target: ChordTarget; compact: boolean }) {
  const song = useEditor((s) => s.song)!;
  const chordFine = useEditor((s) => s.chordFine);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const autoVoicing = useSettings((s) => s.settings.autoVoicing);
  const measure = song.measures[target.mi];
  const existing = measure?.chords.find((c) => c.tick === target.tick)?.name ?? '';
  const parsedExisting = existing ? parseChord(existing) : null;

  // 空の位置では前回のコードを初期値にする（分数のベース音は引き継がない）
  const [parts, setParts] = useState<ChordParts>(
    parsedExisting ?? { root: lastParts.root, acc: lastParts.acc, quality: lastParts.quality },
  );
  const [bassMode, setBassMode] = useState(false);
  const [freeMode, setFreeMode] = useState(existing !== '' && parsedExisting === null);
  const [freeText, setFreeText] = useState(existing && !parsedExisting ? existing : '');

  const recent = usedChordNames(song).slice(0, 12);
  const name = freeMode ? freeText.trim() : buildChord(parts);
  // この曲の押さえ方が登録済みで、そのマスが空いていれば TAB にも入る
  const voicing = autoVoicing && name ? voicingFor(song, name) : null;
  const willFill =
    voicing !== null && measure !== undefined && !eventAt(measure, target.tick) && isOnGrid(song.timeSig, measure.division, target.tick);

  // ルートを選び直したら分数（ベース音）は外す。分数にしたいときはこの後に「／分数」で選ぶ
  const onRoot = (r: string) =>
    setParts((p) => (bassMode ? { ...p, bassRoot: r, bassAcc: '' } : { root: r, acc: '', quality: p.quality }));
  const onAcc = (a: Accidental) =>
    setParts((p) => (bassMode ? (p.bassRoot ? { ...p, bassAcc: a } : p) : { ...p, acc: a }));
  const onQuality = (q: string) => setParts((p) => ({ ...p, quality: q }));

  const submit = (n: string) => {
    if (!n) return;
    const parsed = parseChord(n);
    if (parsed) lastParts = parsed;
    commitChord(n);
  };

  const curAcc = bassMode ? (parts.bassAcc ?? '') : parts.acc;
  const curRoot = bassMode ? parts.bassRoot : parts.root;

  return (
    <div className={cls('pad chord-pad noselect', compact && 'is-compact')}>
      <PadCloseHandle onClose={() => setPadMode('hidden')} />
      <div className="chord-pad-head">
        <span className="chord-pad-title">
          {target.mi + 1}小節目・{tickLabel(song.timeSig, target.tick)}
        </span>
        <button className={cls('chip-toggle', chordFine && 'is-on')} onClick={() => setChordFine(!chordFine)}>
          裏拍にも置く
        </button>
        <button className="icon-btn" onClick={undo} disabled={!canUndo} aria-label="元に戻す">
          ↶
        </button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} aria-label="やり直し">
          ↷
        </button>
        <button className="tool-btn" onClick={closeChordPad} aria-label="コード入力を終えてTAB入力に戻る">
          完了
        </button>
      </div>

      {recent.length > 0 && (
        <div className="palette-scroll recent-chords">
          {recent.map((c) => (
            <button key={c} className="chip" onClick={() => submit(c)}>
              <b>{displayChord(c)}</b>
            </button>
          ))}
        </div>
      )}

      <div className="chord-preview-row">
        <div className="chord-preview">
          {name ? displayChord(name) : '—'}
          {willFill && voicing && <small className="voicing-hint">＋TAB {shapeText(voicing)}</small>}
        </div>
        {existing && (
          <button className="pad-btn danger-text" onClick={deleteChord}>
            削除
          </button>
        )}
        <button className="pad-btn primary-btn" disabled={!name} onClick={() => submit(name)}>
          決定 ▶
        </button>
      </div>

      {freeMode ? (
        <div className="free-row">
          <input
            type="text"
            autoCapitalize="off"
            autoCorrect="off"
            value={freeText}
            onChange={(e) => setFreeText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit(freeText.trim())}
            placeholder="例: E7(♭9), N.C."
            autoFocus
          />
          <button className="pad-btn" onClick={() => setFreeMode(false)}>
            ボタン入力
          </button>
        </div>
      ) : (
        <>
          <div className="root-row">
            {CHORD_ROOTS.map((r) => (
              <button key={r} className={cls('pad-btn root-btn', curRoot === r && 'is-on')} onClick={() => onRoot(r)}>
                {r}
              </button>
            ))}
          </div>
          <div className="acc-row">
            {(['', '#', 'b'] as const).map((a) => (
              <button key={a} className={cls('pad-btn', curAcc === a && 'is-on')} onClick={() => onAcc(a)}>
                {a === '' ? '♮' : a === '#' ? '♯' : '♭'}
              </button>
            ))}
            <button className={cls('pad-btn', bassMode && 'is-on')} onClick={() => setBassMode(!bassMode)}>
              {bassMode ? 'ベース音' : '／分数'}
            </button>
            {parts.bassRoot && (
              <button
                className="pad-btn"
                onClick={() => {
                  setParts((p) => ({ root: p.root, acc: p.acc, quality: p.quality }));
                  setBassMode(false);
                }}
              >
                解除
              </button>
            )}
          </div>
          <div className="q-grid">
            {CHORD_QUALITIES.map((q) => (
              <button key={q} className={cls('pad-btn q-btn', parts.quality === q && 'is-on')} onClick={() => onQuality(q)}>
                {qualityLabel(q)}
              </button>
            ))}
            <button className="pad-btn q-btn" onClick={() => setFreeMode(true)}>
              自由
            </button>
          </div>
        </>
      )}
    </div>
  );
}
