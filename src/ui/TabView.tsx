import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { usePlayhead } from '../playback/playhead';
import { playFrom, usePlayback } from '../playback/player';
import { useTransport } from '../playback/transport';
import { hasPlayer, seekToMeasure } from '../youtube/video';
import { moveCursorToMeasure, selectionRange, tapCell, tapChordSlot, useEditor } from '../state/editor';
import { cls } from './common';
import { computeRows, computeSingleRow, LABEL_W, maxBarsPerRowDense } from './layout';
import { MeasureSegment } from './MeasureSegment';
import { tabCssVars, tabMetrics } from './metrics';

interface Props {
  /** 小節の ⋯ メニュー。無ければ見るだけ（共有リンク）: マスをタップしても入力しない */
  onMeasureMenu?: (mi: number) => void;
  /** true = 全小節を1行に並べて横に流す。false = 画面幅で折り返して縦にスクロール */
  horizontal: boolean;
  /** 横に流すときに行の右端に置くもの（小節の追加ボタンなど） */
  trailing?: ReactNode;
  /** 詰めた表示（再生を見る用）。マス幅・弦の間隔を小さくして多くの小節を表示する */
  dense?: boolean;
}

const STRING_NAMES = ['1', '2', '3', '4', '5', '6'];
const noop = () => {};

/**
 * 小節番号のタップ（memo を壊さないよう固定の関数にする）。
 * - TAB音を再生中 → その小節へ飛ぶ
 * - 動画モード → 動画をその小節の頭へシーク（再生中なら再生が続く）し、入力カーソルもそこへ
 * - それ以外 → 入力カーソルをその小節の頭へ（音は鳴らさない）
 */
function onBarTap(mi: number): void {
  const song = useEditor.getState().song;
  if (!song) return;
  if (usePlayback.getState().playing) {
    playFrom(song, mi);
    return;
  }
  if (song.youtube && useTransport.getState().source === 'video' && hasPlayer()) seekToMeasure(mi);
  moveCursorToMeasure(mi);
}

export function TabView({ onMeasureMenu, horizontal, trailing, dense = false }: Props) {
  const song = useEditor((s) => s.song)!;
  const cursor = useEditor((s) => s.cursor);
  const padMode = useEditor((s) => s.padMode);
  const chordTarget = useEditor((s) => s.chordTarget);
  const selection = useEditor((s) => s.selection);
  const chordFine = useEditor((s) => s.chordFine);
  const playMi = usePlayhead((s) => s.mi);
  const playBeat = usePlayhead((s) => s.beat);

  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
    // 表示（横に流す ⇔ 縦に並べる）を切り替えたら、すぐ幅を測り直す（一瞬崩れて見えないように）
  }, [horizontal]);

  const avail = Math.max(160, Math.floor(width - LABEL_W));
  const metrics = tabMetrics(dense);
  const rows = useMemo(() => {
    const m = tabMetrics(dense);
    const opts = dense
      ? { cellMin: m.cellMin, measureMin: m.measureMin, maxBars: maxBarsPerRowDense }
      : {};
    if (horizontal) return [computeSingleRow(song.measures, song.timeSig, dense ? 1 : 1.15, opts)];
    return width > 0 ? computeRows(song.measures, song.timeSig, avail, opts) : [];
  }, [song.measures, song.timeSig, avail, width, horizontal, dense]);
  const [selStart, selEnd] = selection ? selectionRange(selection) : [-1, -1];
  const showCursor = padMode === 'fret' && !selection;

  return (
    <div
      className={cls('tab-view noselect', horizontal && 'is-horizontal', dense && 'is-dense')}
      style={tabCssVars(metrics) as CSSProperties}
      ref={ref}
    >
      {rows.map((row, ri) => (
        <div className="tab-row" key={horizontal ? 'single' : ri}>
          <div className="row-label" style={{ width: LABEL_W, paddingTop: metrics.head + metrics.chord }}>
            {STRING_NAMES.map((n) => (
              <span key={n} style={{ height: metrics.str, lineHeight: `${metrics.str}px` }}>
                {n}
              </span>
            ))}
          </div>
          {row.segments.map((seg, si) => (
            <MeasureSegment
              key={`${seg.mi}-${seg.fromTick}`}
              {...seg}
              measure={song.measures[seg.mi]}
              ts={song.timeSig}
              rowStart={si === 0}
              cursor={showCursor && cursor.mi === seg.mi ? cursor : null}
              chordTargetTick={padMode === 'chord' && chordTarget?.mi === seg.mi ? chordTarget.tick : null}
              selected={seg.mi >= selStart && seg.mi <= selEnd}
              chordFine={chordFine}
              playBeat={playMi === seg.mi ? playBeat : null}
              dense={dense}
              onCellTap={onMeasureMenu ? tapCell : noop}
              onChordTap={onMeasureMenu ? tapChordSlot : noop}
              onMenu={onMeasureMenu}
              onBarTap={onBarTap}
            />
          ))}
          {horizontal && trailing && <div className="row-trailing">{trailing}</div>}
        </div>
      ))}
    </div>
  );
}
