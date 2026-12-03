/**
 * 曲の画面の「どう並べるか」の判定をまとめたもの。
 * 画面の向き・幅、設定、再生中か、入力パッドの状態から決める。
 */
import { usePlayingNow } from '../playback/usePlayingNow';
import type { PadMode, Selection } from '../state/editor';
import { useSettings } from '../state/settings';
import { useVideo } from '../youtube/video';
import { useMediaQuery } from './useMediaQuery';

export interface SongLayout {
  /** スマホを横向きにしている（高さが低い横長の画面）: 左に動画と操作、真ん中に TAB、右に入力パッド */
  landscape: boolean;
  /** TAB 譜を1行で横に流すか（自動のときは横向きのときだけ） */
  horizontal: boolean;
  /** 再生しながら入力する画面（スマホ縦・動画あり・入力パッドを開いている）: 動画 200×200 の右に操作 */
  mini: boolean;
  /** 入力パッドを少し小さくする */
  compactPad: boolean;
  /** 再生中は再生に要らないボタンを隠す（設定でオフにできる） */
  focus: boolean;
  /** 再生中・入力パッドを閉じているときは、TAB 譜を詰めて多くの小節を見せる（設定でオフにできる） */
  dense: boolean;
}

export function useSongLayout(hasVideo: boolean, padMode: PadMode, selection: Selection | null): SongLayout {
  const tabFlow = useSettings((s) => s.settings.tabFlow);
  const hideControls = useSettings((s) => s.settings.playbackHideControls);
  const denseSetting = useSettings((s) => s.settings.playbackDense);
  const playingNow = usePlayingNow();
  const narrow = useMediaQuery('(max-width: 599px)');
  const landscape = useMediaQuery('(orientation: landscape) and (max-height: 520px)');
  const videoShown = useVideo((s) => s.size !== 'hidden');

  const padVisible = padMode !== 'hidden' || selection !== null;
  // 動画を隠しているときは、動画の右に操作を並べる配置にしない（いつもの1行の再生バーで足りる）
  const mini = !landscape && narrow && hasVideo && videoShown && padVisible;
  return {
    landscape,
    horizontal: tabFlow === 'horizontal' || (tabFlow === 'auto' && landscape),
    mini,
    compactPad: mini || landscape,
    focus: hideControls && playingNow,
    dense: denseSetting && playingNow && !padVisible,
  };
}
