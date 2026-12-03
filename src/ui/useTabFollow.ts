/**
 * 譜面のスクロールの追従:
 * - 入力カーソル（コード入力中はコード位置）が画面の外に出たら、その小節が見える位置へ一度で動かす
 * - 再生中は今の位置を追いかける（縦: 中央付近、横に流す: 左から 30%）
 * - 手で譜面を動かした直後（2.5秒）と、入力した直後（4秒）は追いかけない（再生しながら入力できるように）
 */
import { useEffect, useRef } from 'react';
import type { Cursor } from '../model/cursor';
import { usePlayhead } from '../playback/playhead';
import type { ChordTarget, PadMode } from '../state/editor';
import { LABEL_W } from './layout';

/**
 * 譜面のスクロール枠の中だけを動かして el を見せる（縦・横の両方）。
 * （scrollIntoView は iOS で画面全体まで動かすことがあるため使わない）
 * - nearest: はみ出している分だけ動かす
 * - center: 縦の中央に置く（折り返し表示の再生中）
 * - lead: 横の左から 30% の位置に置く（横に流す表示の再生中。先の小節が見えるように）
 */
export function revealInTab(el: Element | null | undefined, mode: 'center' | 'nearest' | 'lead', smooth: boolean): void {
  if (!el) return;
  const sc = el.closest('.tab-scroll');
  if (!(sc instanceof HTMLElement)) return;
  const er = el.getBoundingClientRect();
  const sr = sc.getBoundingClientRect();
  let dy = 0;
  if (mode === 'center') dy = er.top + er.height / 2 - (sr.top + sr.height / 2);
  else if (er.top < sr.top) dy = er.top - sr.top - 8;
  else if (er.bottom > sr.bottom) dy = er.bottom - sr.bottom + 8;
  let dx = 0;
  if (sc.scrollWidth > sc.clientWidth + 1) {
    const leftEdge = sr.left + LABEL_W + 4; // 弦番号の列（左に固定）の分
    if (mode === 'lead') dx = er.left - (sr.left + sr.width * 0.3);
    else if (er.left < leftEdge) dx = er.left - leftEdge - 8;
    else if (er.right > sr.right) dx = Math.min(er.right - sr.right + 8, er.left - leftEdge - 8);
  }
  if (Math.abs(dy) > 2 || Math.abs(dx) > 2) {
    sc.scrollTo({ top: sc.scrollTop + dy, left: sc.scrollLeft + dx, behavior: smooth ? 'smooth' : 'auto' });
  }
}

interface FollowInput {
  cursor: Cursor;
  chordTarget: ChordTarget | null;
  padMode: PadMode;
  horizontal: boolean;
}

/** 譜面のスクロール枠に付けるハンドラ（手で動かしたことを記録する）を返す */
export function useTabFollow({ cursor, chordTarget, padMode, horizontal }: FollowInput) {
  const moving = usePlayhead((s) => s.moving);
  const playMi = usePlayhead((s) => s.mi);
  const playTick = usePlayhead((s) => s.tick);
  const lastEdit = useRef(0);
  const lastUserScroll = useRef(0);

  // 入力中は譜面をアニメーションさせない（動いている最中のタップが別のマスに当たるため）。
  // マス1つではなく、その小節（行）がまるごと見えるように一度で動かす
  useEffect(() => {
    lastEdit.current = Date.now();
    const target = document.querySelector(padMode === 'chord' ? '.chord-slot-cursor' : '[data-cursor="1"]');
    revealInTab(target?.closest('.seg') ?? target, 'nearest', false);
  }, [cursor, chordTarget, padMode]);

  useEffect(() => {
    if (!moving || playMi < 0) return;
    const now = Date.now();
    if (now - lastUserScroll.current < 2500 || now - lastEdit.current < 4000) return;
    if (horizontal) {
      // 横に流す: 今の拍が左から 30% の位置に来るよう、拍ごとになめらかに送る
      revealInTab(document.querySelector('.play-beat') ?? document.querySelector(`.seg[data-mi="${playMi}"]`), 'lead', true);
      return;
    }
    const segs = [...document.querySelectorAll<HTMLElement>(`.seg[data-mi="${playMi}"]`)];
    const seg = segs.find((s) => Number(s.dataset.from) <= playTick && playTick < Number(s.dataset.to)) ?? segs[0];
    revealInTab(seg, 'center', true);
  }, [moving, playMi, playTick, horizontal]);

  // 再生を始めたら、直前の操作による「追いかけない時間」を解除する（すぐ流れ始めるように）
  useEffect(() => {
    if (moving) {
      lastEdit.current = 0;
      lastUserScroll.current = 0;
    }
  }, [moving]);

  // 表示（折り返し ⇔ 横に流す）を切り替えたら、カーソルか再生位置の小節を見せる
  useEffect(() => {
    const el =
      document.querySelector('.play-beat') ??
      document.querySelector('[data-cursor="1"]')?.closest('.seg') ??
      document.querySelector('.seg');
    revealInTab(el, horizontal ? 'lead' : 'nearest', false);
  }, [horizontal]);

  const markUserScroll = () => {
    lastUserScroll.current = Date.now();
  };
  return { onTouchStart: markUserScroll, onWheel: markUserScroll };
}
