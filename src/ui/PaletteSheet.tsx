import { useState, type ReactNode } from 'react';
import { displayChord } from '../model/chord';
import { chordAt } from '../model/chordTimeline';
import type { Cursor } from '../model/cursor';
import { eventAt, voicingFor } from '../model/ops';
import type { PaletteShape, Song, StringCell } from '../model/types';
import { deleteVoicing, fillAllVoicings, saveVoicing, useEditor } from '../state/editor';
import { addShape, moveShape, removeShape, updateShape, useSettings } from '../state/settings';
import { showToast } from '../state/toast';
import { Segmented, Sheet, shapeText } from './common';

interface Props {
  mode: 'closed' | 'register' | 'manage';
  onClose: () => void;
}

function currentColumn(song: Song, c: Cursor): StringCell[] | null {
  const ev = eventAt(song.measures[c.mi], c.tick);
  return ev?.type === 'notes' ? ev.strings : null;
}

export function PaletteSheet({ mode, onClose }: Props) {
  return (
    <Sheet open={mode !== 'closed'} title={mode === 'register' ? '押さえ方を登録' : '押さえ方の編集'} onClose={onClose}>
      {mode === 'register' && <RegisterForm onDone={onClose} />}
      {mode === 'manage' && <ManageView />}
    </Sheet>
  );
}

function ShapePreview({ strings }: { strings: StringCell[] }) {
  return (
    <div className="shape-preview">
      {strings.map((f, i) => (
        <div key={i}>
          <small>{i + 1}弦</small>
          <b>{f === null ? '－' : f === 'x' ? '×' : f}</b>
        </div>
      ))}
    </div>
  );
}

// ---------- 登録 ----------

function RegisterForm({ onDone }: { onDone: () => void }) {
  const song = useEditor((s) => s.song)!;
  const cursor = useEditor((s) => s.cursor);
  const strings = currentColumn(song, cursor);
  const initial = chordAt(song, cursor.mi, cursor.tick)?.name ?? '';
  const [scope, setScope] = useState<'song' | 'global'>('song');
  const [chordName, setChordName] = useState(initial);
  const [label, setLabel] = useState(initial);

  if (!strings) {
    return (
      <p className="field-hint">
        カーソルのマスに音が入っていません。
        <br />
        先にTABへ押さえ方を入れ、そのマスを選んだ状態で「＋」を押してください。
      </p>
    );
  }

  const existing = chordName.trim() ? voicingFor(song, chordName) : null;

  const submit = () => {
    if (scope === 'song') {
      if (!chordName.trim()) return;
      saveVoicing(chordName, strings);
      showToast(`この曲の ${displayChord(chordName.trim())} の押さえ方を${existing ? '更新' : '登録'}しました`);
    } else {
      addShape({ label: label.trim() || shapeText(strings), chordName: chordName.trim() || undefined, strings });
      showToast('全曲共通のパレットに登録しました');
    }
    onDone();
  };

  return (
    <div>
      <ShapePreview strings={strings} />
      <div className="field">
        <label>登録先</label>
        <Segmented
          value={scope}
          options={[
            { value: 'song', label: 'この曲のコード' },
            { value: 'global', label: '全曲共通のパレット' },
          ]}
          onChange={setScope}
        />
        <p className="field-hint">
          {scope === 'song'
            ? 'この曲でコード名を入れると、TABにもこの押さえ方が自動で入ります。'
            : 'どの曲でもパレットから1タップで置けます。'}
        </p>
      </div>
      <div className="field">
        <label htmlFor="p-chord">{scope === 'song' ? 'コード名' : '置いたときに付けるコード名（空欄なら付けない）'}</label>
        <input
          id="p-chord"
          type="text"
          autoCapitalize="off"
          autoCorrect="off"
          value={chordName}
          onChange={(e) => setChordName(e.target.value)}
          placeholder="例: G"
        />
        {scope === 'song' && existing && (
          <p className="field-hint">
            登録済みの押さえ方（{shapeText(existing)}）を置き換えます。
          </p>
        )}
      </div>
      {scope === 'global' && (
        <div className="field">
          <label htmlFor="p-label">ボタンの表示名</label>
          <input id="p-label" type="text" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例: G（自分）" />
        </div>
      )}
      <button className="btn primary block" disabled={scope === 'song' && !chordName.trim()} onClick={submit}>
        登録
      </button>
    </div>
  );
}

// ---------- 編集 ----------

function ManageView() {
  const [tab, setTab] = useState<'song' | 'global'>('song');
  return (
    <div>
      <Segmented
        value={tab}
        options={[
          { value: 'song', label: 'この曲のコード' },
          { value: 'global', label: '全曲共通のパレット' },
        ]}
        onChange={setTab}
      />
      {tab === 'song' ? <SongVoicingList /> : <GlobalList />}
    </div>
  );
}

function SongVoicingList() {
  const song = useEditor((s) => s.song)!;
  const cursor = useEditor((s) => s.cursor);
  const col = currentColumn(song, cursor);
  const voicings = song.voicings ?? [];
  return (
    <div>
      {voicings.length === 0 ? (
        <p className="field-hint">
          まだ登録がありません。TABに押さえ方を入れたマスを選び、パレットの「＋」から「この曲のコード」として登録してください。
        </p>
      ) : (
        <div className="palette-list">
          {voicings.map((v) => (
            <div key={v.chordName} className="palette-item">
              <div className="palette-item-main">
                <b>{displayChord(v.chordName)}</b>
                <small>{shapeText(v.strings)}</small>
              </div>
              {col && (
                <button
                  className="btn small"
                  onClick={() => {
                    saveVoicing(v.chordName, col);
                    showToast(`${displayChord(v.chordName)} をカーソルのマスの押さえ方に置き換えました`);
                  }}
                >
                  置換
                </button>
              )}
              <button
                className="icon-btn danger"
                onClick={() => window.confirm(`${displayChord(v.chordName)} の押さえ方を削除しますか？`) && deleteVoicing(v.chordName)}
                aria-label="削除"
              >
                🗑
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="field">
        <button
          className="btn block"
          disabled={voicings.length === 0}
          onClick={() => {
            const n = fillAllVoicings();
            showToast(n > 0 ? `${n}か所に押さえ方を入れました` : '入れられる場所がありませんでした（空いているマスだけに入れます）');
          }}
        >
          コードの位置にまとめて入れる
        </button>
        <p className="field-hint">
          コード名が付いていて、TABが空いているマスにだけ入れます（入力済みのマスは変えません）。元に戻すで取り消せます。
        </p>
      </div>
    </div>
  );
}

function GlobalList() {
  const palette = useSettings((s) => s.palette);
  const [editing, setEditing] = useState<PaletteShape | null>(null);
  if (editing) return <EditForm shape={editing} onDone={() => setEditing(null)} />;
  if (palette.length === 0) return <p className="field-hint">登録された押さえ方はありません。</p>;
  return (
    <div className="palette-list">
      {palette.map((p, i) => (
        <div key={p.id} className="palette-item">
          <div className="palette-item-main">
            <b>{p.label}</b>
            <small>
              {shapeText(p.strings)}
              {p.chordName ? `・コード名 ${p.chordName}` : ''}
            </small>
          </div>
          <button className="icon-btn" disabled={i === 0} onClick={() => moveShape(p.id, -1)} aria-label="上へ">
            ↑
          </button>
          <button className="icon-btn" disabled={i === palette.length - 1} onClick={() => moveShape(p.id, 1)} aria-label="下へ">
            ↓
          </button>
          <button className="icon-btn" onClick={() => setEditing(p)} aria-label="編集">
            ✎
          </button>
          <button
            className="icon-btn danger"
            onClick={() => window.confirm(`「${p.label}」をパレットから削除しますか？`) && removeShape(p.id)}
            aria-label="削除"
          >
            🗑
          </button>
        </div>
      ))}
    </div>
  );
}

function EditForm({ shape, onDone }: { shape: PaletteShape; onDone: () => void }) {
  const song = useEditor((s) => s.song);
  const cursor = useEditor((s) => s.cursor);
  const [label, setLabel] = useState(shape.label);
  const [chordName, setChordName] = useState(shape.chordName ?? '');
  const [strings, setStrings] = useState(shape.strings);
  const col = song ? currentColumn(song, cursor) : null;
  return (
    <div>
      <ShapePreview strings={strings} />
      <Field label="ボタンの表示名">
        <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field label="置いたときに付けるコード名（空欄なら付けない）">
        <input type="text" autoCapitalize="off" autoCorrect="off" value={chordName} onChange={(e) => setChordName(e.target.value)} />
      </Field>
      {col && (
        <button className="btn block" style={{ marginBottom: 10 }} onClick={() => setStrings(col)}>
          カーソルのマスの押さえ方に置き換える
        </button>
      )}
      <button
        className="btn primary block"
        onClick={() => {
          updateShape(shape.id, { label: label.trim() || shape.label, chordName: chordName.trim() || undefined, strings });
          onDone();
        }}
      >
        保存
      </button>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
    </div>
  );
}
