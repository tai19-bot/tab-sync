import { useEffect, useRef, useState } from 'react';
import { FutureSchemaError } from '../model/migrate';
import { songDisplayTitle } from '../model/song';
import type { Song } from '../model/types';
import { copyAsMySong, parseSharedSong } from '../model/validate';
import { fetchLive, fetchShare, type LiveState, type ShareKind } from '../share/api';
import { joinLive, POLL_MS, SOCKET_POLL_MS, useLive } from '../share/live';
import { useLiveSocket } from '../share/liveSocket';
import { useVisiblePoll } from '../share/usePoll';
import { rememberImport, useShares } from '../share/shares';
import { openSong, replaceSongFromRemote, useEditor } from '../state/editor';
import { addSong, useLibrary } from '../state/library';
import { showToast } from '../state/toast';
import { cls } from './common';
import { navigate } from './router';
import { SongScaffold } from './SongScaffold';
import { useSongLayout } from './useSongLayout';
import { useSongPlayback } from './useSongPlayback';

type Load =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; song: Song; live: LiveState | null };

const NOT_FOUND = '共有された曲が見つかりません（共有が止められたか、リンクが違います）。';

/** 固定リンク・連動リンクのどちらも、同じ形（曲＋連動の状態）で読み込む */
async function loadShared(kind: ShareKind, shareId: string): Promise<{ song: Song; live: LiveState | null }> {
  if (kind === 'snapshot') return { song: parseSharedSong((await fetchShare(shareId)).song), live: null };
  const live = await fetchLive(shareId);
  if (!live?.song) throw new Error(NOT_FOUND);
  return { song: parseSharedSong(live.song), live };
}

/**
 * 共有リンクで開いた曲。見るだけ（TAB 譜・動画との同期再生・TAB 音・A–B リピート）。
 * - 固定リンク（/s/<id>）: 「自分のアプリに追加」で自分の曲としてコピー（共有元には影響しない）
 * - 連動リンク（/l/<id>）: この画面も数秒〜十数秒ごとに最新になる。「自分のアプリに追加（連動）」で、
 *   オーナーの変更が反映される曲として追加（編集もできる共有なら、自分の変更もみんなに反映）
 */
export function SharedSongPage({ kind, shareId }: { kind: ShareKind; shareId: string }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [adding, setAdding] = useState(false);
  const opened = useEditor((s) => (s.readOnly ? s.song : null));
  // 前に見た共有の曲がエディタに残っていても使わない（読み込みが終わった曲だけを表示する）
  const song = load.state === 'ready' && opened?.id === load.song.id ? opened : null;
  const snapshotImport = useShares((s) => s.imported[shareId]);
  const liveImport = useLive((s) => Object.keys(s.links).find((id) => s.links[id].shareId === shareId));
  const importedId = kind === 'live' ? liveImport : snapshotImport;
  const importedSong = useLibrary((s) => (importedId ? s.songs[importedId] : undefined));
  const layout = useSongLayout(!!song?.youtube, 'hidden', null);

  useEffect(() => {
    let alive = true;
    loadShared(kind, shareId)
      .then((r) => {
        if (!alive) return;
        openSong(r.song, { readOnly: true });
        setLoad({ state: 'ready', ...r });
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
  }, [kind, shareId]);

  // 連動リンク: 開いている間も最新にする
  const liveVersion = load.state === 'ready' ? load.live?.version : undefined;
  // 古い問い合わせの返事（版が進んだ後・画面を閉じた後に届いたもの）は使わない
  const currentVersion = useRef<number | undefined>(undefined);
  useEffect(() => {
    currentVersion.current = liveVersion;
    return () => {
      currentVersion.current = undefined;
    };
  }, [liveVersion]);
  const pollLive = async (since: number) => {
    try {
      const next = await fetchLive(shareId, since);
      if (currentVersion.current !== since) return;
      if (!next) {
        setLoad({ state: 'error', message: NOT_FOUND });
        return;
      }
      if (!next.song) return;
      const updated = parseSharedSong(next.song);
      replaceSongFromRemote(updated);
      setLoad({ state: 'ready', song: updated, live: next });
    } catch {
      /* 通信できないときは次の機会に */
    }
  };
  // 変更の知らせが届いたらすぐ取り込む（届かない環境では定期的な確認だけ）
  const connected = useLiveSocket(kind === 'live' && liveVersion !== undefined ? shareId : null, (e) => {
    const v = currentVersion.current;
    if (v === undefined || (e?.type === 'changed' && e.version === v)) return;
    void pollLive(v);
  });
  useVisiblePoll(
    liveVersion === undefined ? null : () => void pollLive(liveVersion),
    connected ? SOCKET_POLL_MS : POLL_MS,
    liveVersion,
  );

  useSongPlayback(song);

  const addToMyApp = async (linked: boolean) => {
    if (load.state !== 'ready') return;
    setAdding(true);
    try {
      let mine: Song;
      if (linked && load.live) {
        mine = await joinLive(shareId, { ...load.live, song: load.song });
        showToast(
          load.live.access === 'edit'
            ? '連動する曲として追加しました。あなたが直した内容も、みんなの曲に反映されます'
            : '連動する曲として追加しました。オーナーが直すと自動で反映されます',
          4500,
        );
      } else {
        mine = copyAsMySong(load.song);
        await addSong(mine);
        if (kind === 'snapshot') rememberImport(shareId, mine.id);
        showToast('自分のアプリに追加しました。ここからは自由に編集できます', 4000);
      }
      navigate({ name: 'song', id: mine.id }, { replace: true });
    } catch (e) {
      showToast(`追加できませんでした: ${e instanceof Error ? e.message : String(e)}`, 6000);
      setAdding(false);
    }
  };

  const backLabel = 'TAB Sync の曲一覧へ';

  const live = load.state === 'ready' ? load.live : null;
  const message = importedSong
    ? `この曲は追加済みです（「${songDisplayTitle(importedSong)}」${kind === 'live' ? '・連動中' : ''}）。`
    : !live
      ? '完成版として固定された共有です（見るだけ）。自分のアプリに追加すると、自由に編集できます。'
      : live.access === 'edit'
        ? '編集もできる連動共有です。追加すると、あなたが直した内容もみんなの曲に反映されます。'
        : '閲覧のみの連動共有です。追加すると、オーナーが直した内容が自動で反映されます。';

  const sharedBar = !layout.focus && (
    <div className="shared-bar">
      <p>{message}</p>
      <div className="btn-row">
        {importedSong && (
          <button className="btn primary" onClick={() => navigate({ name: 'song', id: importedSong.id }, { replace: true })}>
            追加済みの曲を開く
          </button>
        )}
        {live && !importedSong && (
          <button className="btn primary" disabled={adding} onClick={() => void addToMyApp(true)}>
            {adding ? '追加中…' : '自分のアプリに追加（連動）'}
          </button>
        )}
        <button className={cls('btn', !live && !importedSong && 'primary')} disabled={adding} onClick={() => void addToMyApp(false)}>
          {adding && !live ? '追加中…' : live ? '連動しないコピーを追加' : importedSong ? 'もう一度追加' : '自分のアプリに追加'}
        </button>
      </div>
    </div>
  );

  if (load.state !== 'ready' || !song) {
    return (
      <div className="page">
        <header className="app-header">
          <button className="icon-btn" onClick={() => navigate({ name: 'list' })} aria-label={backLabel}>
            ←
          </button>
          <h1 className="app-title">共有された曲</h1>
        </header>
        <div className="splash" role={load.state === 'error' ? 'alert' : undefined}>
          {load.state === 'error' ? load.message : '読み込み中…'}
        </div>
      </div>
    );
  }

  return (
    <SongScaffold
      song={song}
      layout={layout}
      className={cls('is-shared', layout.landscape && 'pad-closed')}
      backLabel={backLabel}
      status={song.artist ? `${song.artist}・` : ''}
      bottomBar={sharedBar}
    />
  );
}
