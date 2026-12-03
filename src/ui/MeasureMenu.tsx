import { useRef, useState } from 'react';
import { countBeyondLength, countOffGrid } from '../model/ops';
import { TapTempo } from '../model/tapTempo';
import { roundBpm, tempoAt } from '../model/tempo';
import { divisionLabel, divisionOptions, lengthLabel, lengthOptions, measureTicks, ticksPerBar } from '../model/time';
import {
  copyMeasures,
  deleteMeasureRange,
  duplicateMeasureRange,
  insertMeasuresAt,
  pasteMeasures,
  setMeasureDivision,
  setMeasureLengthAt,
  setMeasureSection,
  setMeasureTempoAt,
  startSelection,
  useEditor,
} from '../state/editor';
import { showToast } from '../state/toast';
import { cls, Sheet } from './common';

const SECTION_PRESETS = ['イントロ', 'Aメロ', 'Bメロ', 'サビ', '間奏', 'Cメロ', '大サビ', 'ソロ', 'アウトロ'];

interface Props {
  mi: number | null;
  onClose: () => void;
}

export function MeasureMenu({ mi, onClose }: Props) {
  return (
    <Sheet open={mi !== null} title={mi !== null ? `${mi + 1}小節目` : ''} onClose={onClose}>
      {mi !== null && <MeasureMenuBody key={mi} mi={mi} onClose={onClose} />}
    </Sheet>
  );
}

/**
 * テンポ（BPM）。1小節目は曲の最初の BPM、それ以外は「この小節から BPM を変える」。
 * 数値入力・±1・タップで決めて「設定」。変更を取り消すと直前のテンポに戻る。
 */
function TempoField({ mi }: { mi: number }) {
  const song = useEditor((s) => s.song)!;
  const measure = song.measures[mi];
  const current = tempoAt(song, mi);
  const before = tempoAt(song, mi - 1);
  const hasMark = mi > 0 && measure.bpm !== undefined && measure.bpm !== before;
  const [text, setText] = useState(String(current));
  const [tapCount, setTapCount] = useState(0);
  const tapper = useRef(new TapTempo());
  const value = Number(text);
  const ok = Number.isFinite(value) && value >= 20 && value <= 400;
  const step = (d: number) => setText(String(roundBpm(Math.min(400, Math.max(20, (ok ? value : current) + d)))));

  return (
    <div className="field">
      <label>
        {mi === 0 ? '曲の最初のBPM' : 'この小節からBPMを変える'}
        {mi > 0 && (hasMark ? `（${before} → ${current}）` : `（今は ${current}）`)}
      </label>
      <div className="bpm-row">
        <button className="btn" onClick={() => step(-1)}>
          −
        </button>
        <input
          type="text"
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value.replace(/[^0-9.]/g, ''))}
          className={ok ? '' : 'is-invalid'}
          aria-label="BPM"
        />
        <button className="btn" onClick={() => step(1)}>
          ＋
        </button>
        <button
          className="btn tap-btn"
          onClick={() => {
            const v = tapper.current.tap(performance.now());
            setTapCount(tapper.current.count);
            if (v !== null) setText(String(v));
          }}
        >
          タップ{tapCount > 0 ? `（${tapCount}）` : ''}
        </button>
      </div>
      <div className="btn-row" style={{ marginTop: 8 }}>
        <button
          className="btn primary"
          disabled={!ok || value === current}
          onClick={() => {
            setMeasureTempoAt(mi, value);
            showToast(mi === 0 ? `曲の最初のBPMを ${value} にしました` : `${mi + 1}小節目から BPM ${value} にしました`);
          }}
        >
          設定
        </button>
        {hasMark && (
          <button
            className="btn"
            onClick={() => {
              setMeasureTempoAt(mi, null);
              showToast(`${mi + 1}小節目のテンポ変更を取り消しました（BPM ${before}）`);
            }}
          >
            変更を取り消す
          </button>
        )}
      </div>
      <p className="field-hint">
        曲の途中でテンポが変わるときは、変わる小節で設定します。次の変更まで同じテンポが続きます。TAB音・YouTubeの同期・メトロノームに反映されます。
      </p>
    </div>
  );
}

function MeasureMenuBody({ mi, onClose }: { mi: number; onClose: () => void }) {
  const song = useEditor((s) => s.song)!;
  const clipboard = useEditor((s) => s.clipboard);
  const measure = song.measures[mi];
  const [sectionText, setSectionText] = useState(measure?.section ?? '');
  if (!measure) return null;

  const changeDivision = (d: number) => {
    const lost = countOffGrid(measure, song.timeSig, d);
    if (lost > 0 && !window.confirm(`マス目から外れる音が ${lost} 個あります。削除して変更しますか？\n（元に戻すで取り消せます）`)) {
      return;
    }
    setMeasureDivision(mi, d);
  };

  const changeLength = (t: number | null) => {
    const target = t ?? ticksPerBar(song.timeSig);
    const lost = countBeyondLength(measure, target);
    if (
      lost > 0 &&
      !window.confirm(`短くすると、はみ出す音・コードが ${lost} 個削除されます。変更しますか？\n（元に戻すで取り消せます）`)
    ) {
      return;
    }
    setMeasureLengthAt(mi, t);
  };

  const run = (fn: () => void) => {
    fn();
    onClose();
  };

  return (
    <div>
      <div className="field">
        <label>分割数（1小節のマスの数）</label>
        <div className="seg-control">
          {divisionOptions(song.timeSig).map((d) => (
            <button key={d} className={cls(measure.division === d && 'is-on')} onClick={() => changeDivision(d)}>
              <span className="div-opt">
                <b>{d}</b>
                <small>{divisionLabel(song.timeSig, d)}</small>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label>小節の長さ{mi === 0 ? '（弱起: 曲が1拍目以外から始まるとき）' : ''}</label>
        <div className="seg-control">
          {lengthOptions(song.timeSig).map((t) => {
            const full = t === ticksPerBar(song.timeSig);
            const on = measureTicks(song.timeSig, measure) === t;
            return (
              <button key={t} className={cls(on && 'is-on')} onClick={() => changeLength(full ? null : t)}>
                <span className="div-opt">
                  <b>{lengthLabel(song.timeSig, t)}</b>
                  <small>{full ? '通常' : '短い'}</small>
                </span>
              </button>
            );
          })}
        </div>
        <p className="field-hint">
          曲が弱起（例: 1拍だけ前から始まる）なら、1小節目を短くします。途中の短い小節（2拍だけの小節など）にも使えます。
        </p>
      </div>

      <TempoField key={`${mi}-${measure.bpm ?? ''}-${song.bpm}`} mi={mi} />

      <div className="field">
        <label>セクション名（この小節から）</label>
        <div className="chip-wrap">
          {SECTION_PRESETS.map((s) => (
            <button
              key={s}
              className={cls('chip-toggle', measure.section === s && 'is-on')}
              onClick={() => {
                setMeasureSection(mi, measure.section === s ? null : s);
                setSectionText(measure.section === s ? '' : s);
              }}
            >
              {s}
            </button>
          ))}
        </div>
        <div className="inline-form">
          <input type="text" value={sectionText} onChange={(e) => setSectionText(e.target.value)} placeholder="自由入力" />
          <button className="btn" onClick={() => setMeasureSection(mi, sectionText)}>
            設定
          </button>
          {measure.section && (
            <button
              className="btn"
              onClick={() => {
                setMeasureSection(mi, null);
                setSectionText('');
              }}
            >
              解除
            </button>
          )}
        </div>
      </div>

      <div className="menu-list">
        <button onClick={() => run(() => copyMeasures(mi, mi))}>この小節をコピー</button>
        <button disabled={!clipboard} onClick={() => run(() => pasteMeasures(mi, 'overwrite'))}>
          ここに貼り付け（上書き）{clipboard ? `・${clipboard.measures.length}小節` : ''}
        </button>
        <button disabled={!clipboard} onClick={() => run(() => pasteMeasures(mi + 1, 'insert'))}>
          後ろに挿入して貼り付け
        </button>
        <button onClick={() => run(() => duplicateMeasureRange(mi, mi))}>複製して後ろに追加</button>
        <button onClick={() => run(() => insertMeasuresAt(mi, 1))}>前に空の小節を挿入</button>
        <button onClick={() => run(() => insertMeasuresAt(mi + 1, 1))}>後ろに空の小節を挿入</button>
        <button onClick={() => run(() => startSelection(mi))}>ここから範囲を選択…</button>
        <button className="danger" onClick={() => run(() => deleteMeasureRange(mi, mi))}>
          この小節を削除
        </button>
      </div>
    </div>
  );
}
