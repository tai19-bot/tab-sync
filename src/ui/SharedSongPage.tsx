import { useEffect, useState } from 'react';
import { FutureSchemaError } from '../model/migrate';
import { songDisplayTitle } from '../model/song';
import { hasTempoChanges } from '../model/tempo';
import type { Song } from '../model/types';
import { copyAsMySong, parseSharedSong } from '../model/validate';
import { useTransport } from '../playback/transport';
import { fetchShare } from '../share/api';
import { rememberImport, useShares } from '../share/shares';
import { openSong, useEditor } from '../state/editor';
import { addSong, useLibrary } from '../state/library';
import { updateSettings } from '../state/settings';
import { showToast } from '../state/toast';
import { cls } from './common';
import { navigate } from './router';
import { TabView } from './TabView';
import { LoopBar, TransportBar } from './TransportBar';
import { useSongLayout } from './useSongLayout';
import { useSongPlayback } from './useSongPlayback';
import { useTabFollow } from './useTabFollow';
import { VideoPanel } from './VideoPanel';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; song: Song };

/**
 * 共有リンク（/s/<id>）で開いた曲。見るだけ（TAB 譜・動画との同期再生・TAB 音・A–B リピート）。
 * 「自分のアプリに追加」で自分の曲としてコピーし、そこからは自由に編集できる（共有元には影響しない）。
 */
export function SharedSongPage({ shareId }: { shareId: string }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [adding, setAdding] = useState(false);
  const opened = useEditor((s) => (s.readOnly ? s.song : null));
  // 前に見た共有の曲がエディタに残っていても使わない（読み込みが終わった曲だけを表示する）
  const song = load.state === 'ready' && opened?.id === load.song.id ? opened : null;
  const cursor = useEditor((s) => s.cursor);
  const chordTarget = useEditor((s) => s.chordTarget);
  const loopOpen = useTransport((s) => s.loopOpen);
  const importedId = useShares((s) => s.imported[shareId]);
  const importedSong = useLibrary((s) => (importedId ? s.songs[importedId] : undefined));
  const { landscape, horizontal, focus, dense } = useSongLayout(!!song?.youtube, 'hidden', null);
  const follow = useTabFollow({ cursor, chordTarget, padMode: 'hidden', horizontal });

  useEffect(() => {
    let alive = true;
    fetchShare(shareId)
      .then((r) => {
        const shared = parseSharedSong(r.song);
        if (!alive) return;
        openSong(shared, { readOnly: true });
        setLoad({ state: 'ready', song: shared });
      })
      .catch((e: unknown) => {
        if (!alive) return;
        const message =
          e instanceof FutureSchemaError
            ? 'この曲は新しい版のアプリで作られています。アプリを更新してから開いてください（画面を閉じて開き直すと更新されます）。'
            : e instanceof Error
              ? e.message
              : String(e);
        setLoad({ state: 'error', message });
      });
    return () => {
      alive = false;
    };
  }, [shareId]);

  useSongPlayback(song);

  const addToMyApp = async () => {
    if (load.state !== 'ready') return;
    setAdding(true);
    try {
      const mine = copyAsMySong(load.song);
      await addSong(mine);
      rememberImport(shareId, mine.id);
      showToast('自分のアプリに追加しました。ここからは自由に編集できます', 4000);
      navigate({ name: 'song', id: mine.id }, { replace: true });
    } catch (e) {
      showToast(`追加できませんでした: ${e instanceof Error ? e.message : String(e)}`, 6000);
      setAdding(false);
    }
  };

  const backButton = (
    <button className="icon-btn" onClick={() => navigate({ name: 'list' })} aria-label="TAB Sync の曲一覧へ">
      ←
    </button>
  );

  const sharedBar = !focus && (
    <div className="shared-bar">
      <p>
        {importedSong
          ? `この曲は追加済みです（「${songDisplayTitle(importedSong)}」）。`
          : '見るだけの画面です。自分で編集するには、自分のアプリに追加してください。'}
      </p>
      <div className="btn-row">
        {importedSong && (
          <button className="btn" onClick={() => navigate({ name: 'song', id: importedSong.id }, { replace: true })}>
            追加済みの曲を開く
          </button>
        )}
        <button className={cls('btn', !importedSong && 'primary')} disabled={adding} onClick={() => void addToMyApp()}>
          {adding ? '追加中…' : importedSong ? 'もう一度追加' : '自分のアプリに追加'}
        </button>
      </div>
    </div>
  );

  if (load.state !== 'ready' || !song) {
    return (
      <div className="page">
        <header className="app-header">
          {backButton}
          <h1 className="app-title">共有された曲</h1>
        </header>
        <div className="splash" role={load.state === 'error' ? 'alert' : undefined}>
          {load.state === 'error' ? load.message : '読み込み中…'}
        </div>
      </div>
    );
  }

  return (
    <div className={cls('page song-page is-shared', landscape && 'is-landscape pad-closed', focus && 'is-focus')}>
      <header className="app-header">
        {backButton}
        <div className="header-title">
          <span className="header-title-main">{songDisplayTitle(song)}</span>
          <span className="header-title-sub">
            {song.artist ? `${song.artist}・` : ''}
            {song.timeSig}・BPM {song.bpm}
            {hasTempoChanges(song) ? '〜（変化あり）' : ''}
          </span>
        </div>
        {!focus && (
          <button
            className="flow-toggle"
            onClick={() => updateSettings({ tabFlow: horizontal ? 'wrap' : 'horizontal' })}
            aria-label={horizontal ? 'TAB譜を折り返して縦にスクロールする' : 'TAB譜を1行にして横に流す'}
          >
            {horizontal ? '⇅ 縦に並べる' : '⇆ 横に流す'}
          </button>
        )}
      </header>

      <div className={cls('top-block', landscape && 'is-mini')}>
        {song.youtube && <VideoPanel videoId={song.youtube.videoId} url={song.youtube.url} />}
        <TransportBar mini={landscape} focus={focus} />
        {landscape && loopOpen && !focus && <LoopBar measureCount={song.measures.length} />}
        {landscape && sharedBar}
      </div>
      {!landscape && loopOpen && !focus && <LoopBar measureCount={song.measures.length} />}

      <main
        className={cls('tab-scroll', horizontal && 'is-horizontal')}
        onTouchStart={follow.onTouchStart}
        onWheel={follow.onWheel}
      >
        <TabView horizontal={horizontal} dense={dense} />
      </main>

      {!landscape && sharedBar}
    </div>
  );
}
