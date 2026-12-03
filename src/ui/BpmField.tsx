import { useRef, useState, type ReactNode } from 'react';
import { TapTempo } from '../model/tapTempo';
import { BPM_MAX, BPM_MIN, parseBpm, stepBpm } from '../model/tempo';

interface Props {
  /** 見出し（<label>） */
  label: ReactNode;
  /** 入力欄の id。付けると見出しの <label htmlFor> と結び付く（曲の情報: #f-bpm） */
  id?: string;
  /** 入力欄の読み上げ名。見出しが長いときに短い名前を付ける（小節メニュー: "BPM"） */
  ariaLabel?: string;
  /** 入力中の文字列（値の判定は parseBpm） */
  text: string;
  onTextChange: (text: string) => void;
  /** 入力が不正なときに ± の基準にする BPM（今のテンポ） */
  fallback: number;
  /** 入力欄の下（エラー表示の後）に置くもの: 設定ボタン・説明など */
  children?: ReactNode;
}

/**
 * BPM の入力欄: − / 数値 / ＋ / タップ。範囲は BPM_MIN〜BPM_MAX、丸めは roundBpm（parseBpm / stepBpm）。
 * 曲の情報（曲の最初の BPM）と小節メニュー（この小節からのテンポ）で共通。
 */
export function BpmField({ label, id, ariaLabel, text, onTextChange, fallback, children }: Props) {
  const [tapCount, setTapCount] = useState(0);
  const tapper = useRef(new TapTempo());
  const ok = parseBpm(text) !== null;

  const onTap = () => {
    const v = tapper.current.tap(performance.now());
    setTapCount(tapper.current.count);
    if (v !== null) onTextChange(String(v));
  };

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="bpm-row">
        <button className="btn" onClick={() => onTextChange(String(stepBpm(text, fallback, -1)))}>
          −
        </button>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          value={text}
          onChange={(e) => onTextChange(e.target.value.replace(/[^0-9.]/g, ''))}
          className={ok ? '' : 'is-invalid'}
          aria-label={ariaLabel}
        />
        <button className="btn" onClick={() => onTextChange(String(stepBpm(text, fallback, 1)))}>
          ＋
        </button>
        <button className="btn tap-btn" onClick={onTap}>
          タップ{tapCount > 0 ? `（${tapCount}）` : ''}
        </button>
      </div>
      {!ok && <p className="field-error">{`${BPM_MIN}〜${BPM_MAX} の数値を入れてください`}</p>}
      {children}
    </div>
  );
}
