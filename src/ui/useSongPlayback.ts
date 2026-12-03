/**
 * 曲を表示している間の再生まわりの準備（曲の画面・共有リンクの画面で共通）。
 * - 動画がある曲は再生バーを「動画」に
 * - 同期ポイント・BPM・小節が変わったら、動画の時刻 ⇔ 小節の対応を作り直す
 * - 再生中に編集したら、その内容ですぐ鳴らす
 * - 画面を離れるときは再生を止め、保存を確定させる
 */
import { useEffect } from 'react';
import type { Song } from '../model/types';
import { clampLoop } from '../playback/loop';
import { stopPlayback, updatePlayingSong } from '../playback/player';
import { setTransportSource } from '../playback/transport';
import { closeSong } from '../state/editor';
import { useSettings } from '../state/settings';
import { buildSyncMap } from '../sync/syncMap';
import { setDisplayOffset, setSyncMap } from '../youtube/video';

export function useSongPlayback(song: Song | null): void {
  const offsetMs = useSettings((s) => s.settings.displayOffsetMs);

  // 動画が登録されている曲は、再生バーを「動画」にする（あとから URL を登録したときも）
  const videoId = song?.youtube?.videoId ?? null;
  useEffect(() => {
    setTransportSource(videoId ? 'video' : 'synth');
  }, [videoId]);

  useEffect(() => {
    if (!song) return;
    setSyncMap(buildSyncMap(song));
    clampLoop(song.measures.length);
  }, [song]);

  useEffect(() => setDisplayOffset(offsetMs), [offsetMs]);

  useEffect(
    () => () => {
      stopPlayback();
      void closeSong();
    },
    [],
  );

  useEffect(() => {
    if (song) updatePlayingSong(song);
  }, [song]);
}
