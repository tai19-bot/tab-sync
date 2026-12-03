/**
 * 「今どこを再生しているか」の共通ストア。合成音と YouTube のどちらからも書き込み、
 * 譜面のハイライト・自動スクロール・今／次のコード表示はここだけを見る。
 */
import { create } from 'zustand';

export type PlayheadSource = 'synth' | 'video';

export interface PlayheadState {
  source: PlayheadSource | null;
  /** 位置が進んでいる（再生中） */
  moving: boolean;
  /** 今の小節（無いときは -1） */
  mi: number;
  beat: number;
  /** 小節内の tick（拍の頭に丸めた値） */
  tick: number;
  /** 同期ポイントの間の待機中（セリフ・間奏）: 次の小節番号 */
  gapNext: number | null;
  /** 待機中・開始前の残り秒 */
  secToNext: number | null;
  before: boolean;
  /** 動画の時刻（0.25秒ごとに更新） */
  videoTime: number;
}

const initial: PlayheadState = {
  source: null,
  moving: false,
  mi: -1,
  beat: -1,
  tick: 0,
  gapNext: null,
  secToNext: null,
  before: false,
  videoTime: 0,
};

export const usePlayhead = create<PlayheadState>(() => initial);

/** 値が変わったときだけ更新する（毎フレーム React を再描画しない） */
export function setPlayhead(patch: Partial<PlayheadState>): void {
  const s = usePlayhead.getState();
  for (const k of Object.keys(patch) as (keyof PlayheadState)[]) {
    if (s[k] !== patch[k]) {
      usePlayhead.setState(patch);
      return;
    }
  }
}

export function clearPlayhead(source: PlayheadSource): void {
  if (usePlayhead.getState().source === source) usePlayhead.setState(initial);
}
