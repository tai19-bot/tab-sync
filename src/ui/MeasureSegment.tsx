import { memo, useRef, type MouseEvent, type PointerEvent } from 'react';
import { displayChord } from '../model/chord';
import type { Cursor } from '../model/cursor';
import { chordSlotTicks, lengthLabel, measureStepTicks, ticksPerBeat } from '../model/time';
import type { Measure, TimeSig } from '../model/types';
import { cls, fretText } from './common';
import type { Segment } from './layout';
import { tabMetrics } from './metrics';

/** memo を効かせるため、Segment はオブジェクトではなく値で受け取る */
interface Props extends Segment {
  measure: Measure;
  ts: TimeSig;
  rowStart: boolean;
  /** この小節にカーソルがあるときだけ渡す（他の小節を再描画しないため） */
  cursor: Cursor | null;
  chordTargetTick: number | null;
  selected: boolean;
  chordFine: boolean;
  /** 再生中、この小節が鳴っているときだけ「今の拍」（0始まり） */
  playBeat: number | null;
  /** 詰めた表示（再生を見る用） */
  dense: boolean;
  onCellTap: (mi: number, tick: number, string: number) => void;
  onChordTap: (mi: number, tick: number) => void;
  /** 小節のメニュー（無ければ ⋯ を出さない＝共有リンクで見ているとき） */
  onMenu?: (mi: number) => void;
  onBarTap: (mi: number) => void;
}

function MeasureSegmentImpl({
  measure,
  mi,
  fromTick,
  toTick,
  width,
  first,
  last,
  ts,
  rowStart,
  cursor,
  chordTargetTick,
  selected,
  chordFine,
  playBeat,
  dense,
  onCellTap,
  onChordTap,
  onMenu,
  onBarTap,
}: Props) {
  const { str: STRING_H, noteW: NOTE_W, noteH: NOTE_H, cellMin: CELL_MIN } = tabMetrics(dense);
  const span = toTick - fromTick;
  // 弱起など短い小節では、1マスが小節の長さを超えない
  const st = measureStepTicks(ts, measure);
  const tpBeat = ticksPerBeat(ts);
  const colW = (Math.min(st, span) / span) * width;
  const xOf = (tick: number) => ((tick - fromTick) / span) * width;
  /** 数字の箱は列の左側（音の始まりの位置）に置く */
  const noteLeft = (tick: number) => xOf(tick) + (Math.min(colW, CELL_MIN) - NOTE_W) / 2;
  const inRange = (tick: number) => tick >= fromTick && tick < toTick;
  /** 偶数拍と奇数拍で背景を塗り分ける（マスの区切りを分かりやすく） */
  const isBand = (tick: number) => Math.floor(tick / tpBeat) % 2 === 1;

  const cellAtPoint = (el: HTMLElement, clientX: number, clientY: number) => {
    const rect = el.getBoundingClientRect();
    // 横位置 → tick → そのマスの頭（最後のマスが短い小節にも対応）
    const steps = Math.ceil(span / st);
    const tickAtX = ((clientX - rect.left) / rect.width) * span;
    const k = Math.min(steps - 1, Math.max(0, Math.floor(tickAtX / st)));
    const string = Math.min(5, Math.max(0, Math.floor((clientY - rect.top) / STRING_H)));
    return { tick: fromTick + k * st, string };
  };

  /**
   * 指が触れた瞬間（pointerdown）にマスを決めておき、離したとき（click）にそれを使う。
   * タップの途中で譜面が動いても、触れた位置のマスが選ばれる。
   */
  const down = useRef<{ x: number; y: number; tick: number; string: number } | null>(null);
  const onStringsDown = (e: PointerEvent<HTMLDivElement>) => {
    down.current = { x: e.clientX, y: e.clientY, ...cellAtPoint(e.currentTarget, e.clientX, e.clientY) };
  };
  const onStrings = (e: MouseEvent<HTMLDivElement>) => {
    const d = down.current;
    down.current = null;
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 14) {
      onCellTap(mi, d.tick, d.string);
      return;
    }
    const c = cellAtPoint(e.currentTarget, e.clientX, e.clientY);
    onCellTap(mi, c.tick, c.string);
  };

  const slotUnit = chordFine ? 2 : tpBeat;
  const slots = chordSlotTicks(ts, chordFine).filter(inRange);
  const slotW = (slotUnit / span) * width;
  /** コード欄は1つの当たり判定にして、押した横位置から枠を決める（コード名の文字ははみ出しても判定しない） */
  const onChords = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const tickAtX = fromTick + ((e.clientX - rect.left) / rect.width) * span;
    let target = slots[0] ?? fromTick;
    for (const t of slots) if (t <= tickAtX) target = t;
    // 枠の途中（裏拍など）に置かれたコードがあれば、それを選ぶ
    const inSlot = measure.chords.filter((c) => c.tick >= target && c.tick <= tickAtX);
    if (inSlot.length) target = inSlot[inSlot.length - 1].tick;
    onChordTap(mi, target);
  };

  // マスの区切り線（拍の頭は濃く）と、拍ごとの背景
  const gridLines: { x: number; beat: boolean }[] = [];
  for (let t = fromTick + st; t < toTick; t += st) gridLines.push({ x: xOf(t), beat: t % tpBeat === 0 });
  const bands: number[] = [];
  for (let t = Math.ceil(fromTick / tpBeat) * tpBeat; t < toTick; t += tpBeat) if (isBand(t)) bands.push(t);

  const playX = playBeat !== null ? playBeat * tpBeat : null;

  return (
    <div className={cls('seg', selected && 'is-selected', playBeat !== null && 'is-playing')} style={{ width }} data-mi={mi} data-from={fromTick} data-to={toTick}>
      <div className="seg-head">
        {first && (
          <>
            {measure.section && <span className="section-pill">{measure.section}</span>}
            <button className="bar-no" onClick={() => onBarTap(mi)} aria-label={`${mi + 1}小節目へ`}>
              {mi + 1}
            </button>
            {measure.bpm !== undefined && <span className="tempo-mark">♩={measure.bpm}</span>}
            {measure.lengthTicks !== undefined && <span className="len-mark">{lengthLabel(ts, measure.lengthTicks)}</span>}
            {onMenu && (
              <button className="bar-menu" onClick={() => onMenu(mi)} aria-label={`${mi + 1}小節目のメニュー`}>
                ⋯
              </button>
            )}
          </>
        )}
      </div>
      <div className="seg-chords" onClick={onChords}>
        {slots.map((t) => (
          <div key={t} className="chord-slot" style={{ left: xOf(t) + 1, width: Math.max(slotW - 3, 8) }} />
        ))}
        {chordTargetTick !== null && inRange(chordTargetTick) && (
          <div className="chord-slot-cursor" style={{ left: xOf(chordTargetTick), width: Math.max(slotW, 36) }} />
        )}
        {measure.chords.filter((c) => inRange(c.tick)).map((c) => (
          <span key={c.tick} className="chord-label" style={{ left: xOf(c.tick) + 1 }}>
            {displayChord(c.name)}
          </span>
        ))}
      </div>
      <div
        className={cls('seg-strings', rowStart && first && 'bl', last && 'br', !first && rowStart && 'cont')}
        onPointerDown={onStringsDown}
        onClick={onStrings}
      >
        {bands.map((t) => (
          <div key={`band-${t}`} className="beat-band" style={{ left: xOf(t), width: (tpBeat / span) * width }} />
        ))}
        {playX !== null && inRange(playX) && (
          <div className="play-beat" style={{ left: xOf(playX), width: (tpBeat / span) * width }} />
        )}
        {gridLines.map((g) => (
          <div key={g.x} className={cls('grid-line', g.beat && 'beat')} style={{ left: g.x }} />
        ))}
        {cursor && inRange(cursor.tick) && (
          <>
            <div className="cursor-col" style={{ left: xOf(cursor.tick), width: (Math.min(st, toTick - cursor.tick) / span) * width }} />
            <div
              className="cursor-cell"
              style={{ left: noteLeft(cursor.tick) - 2, top: cursor.string * STRING_H, width: NOTE_W + 4 }}
              data-cursor="1"
            />
          </>
        )}
        {measure.events.filter((e) => inRange(e.tick)).map((ev) =>
          ev.type === 'rest' ? (
            <span
              key={ev.tick}
              className={cls('rest-mark', isBand(ev.tick) && 'on-band')}
              /* 休符の箱（高さ = 数字の箱 + 4px）の中心を 3弦と4弦の間に置く */
              style={{ left: noteLeft(ev.tick), top: STRING_H * 3 - (NOTE_H + 4) / 2 }}
            >
              休
            </span>
          ) : (
            ev.strings.map((f, s) =>
              f === null ? null : (
                <span
                  key={`${ev.tick}-${s}`}
                  className={cls('fret', f === 'x' && 'is-mute', isBand(ev.tick) && 'on-band')}
                  style={{ left: noteLeft(ev.tick), top: s * STRING_H }}
                >
                  {fretText(f)}
                </span>
              ),
            )
          ),
        )}
      </div>
    </div>
  );
}

export const MeasureSegment = memo(MeasureSegmentImpl);
