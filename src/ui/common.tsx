import { useEffect, type ReactNode } from 'react';
import { useToast } from '../state/toast';

export function cls(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

interface SheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** 画面下からせり上がるシート */
export function Sheet({ open, title, onClose, children }: SheetProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface SegmentedProps<T extends string | number> {
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
}

export function Segmented<T extends string | number>({ value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className="seg-control">
      {options.map((o) => (
        <button key={String(o.value)} className={cls(o.value === value && 'is-on')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 入力パッドのすぐ上に置く「閉じる」（パッドのボタンと間違えないよう、行を分けて間を空ける） */
export function PadCloseHandle({ onClose }: { onClose: () => void }) {
  return (
    <div className="pad-handle">
      <button onClick={onClose}>▼ 入力パッドを閉じる</button>
    </div>
  );
}

export function Toast() {
  const { message, seq } = useToast();
  if (!message) return null;
  return (
    <div className="toast" key={seq} role="status">
      {message}
    </div>
  );
}

export function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** フレット表示（'x' は ×） */
export function fretText(f: number | 'x'): string {
  return f === 'x' ? '×' : String(f);
}

/** 押さえ方の短い表示（6弦→1弦の順、弾かない弦は -） */
export function shapeText(strings: (number | 'x' | null)[]): string {
  return [...strings]
    .reverse()
    .map((f) => (f === null ? '-' : f === 'x' ? 'x' : f > 9 ? `(${f})` : String(f)))
    .join('');
}
