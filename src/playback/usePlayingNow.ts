import { YT_STATE } from '../youtube/ytApi';
import { useVideo } from '../youtube/video';
import { usePlayback } from './player';

/** 今、TAB音か動画が再生中か（動画の読み込み待ちも再生中に含める。表示がちらつかないように） */
export function usePlayingNow(): boolean {
  const synth = usePlayback((s) => s.playing);
  const video = useVideo((s) => s.state === YT_STATE.PLAYING || s.state === YT_STATE.BUFFERING);
  return synth || video;
}
