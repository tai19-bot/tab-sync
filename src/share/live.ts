/**
 * 連動共有: 1つの曲をサーバー（/api/live）と同期し、オーナーや編集者の変更をお互いの端末に反映する。
 *
 * - 端末ごとの曲は今まで通り IndexedDB にある。どの曲がどの連動共有とつながっているか（LiveLink）と、
 *   最後にサーバーとそろえた内容（base）を別に保存する。曲データそのもの（JSON 書き出し）には入れない。
 * - 曲を開いている間は、サーバーから変更の知らせ（WebSocket、liveSocket.ts）が届いたらすぐ取り込む。
 *   知らせが届かない環境でも、十数秒ごと・アプリに戻ったとき・電波が戻ったときに最新を取り込む。
 * - この端末で編集すると（editSeq が増える）少し待ってから送る。
 * - サーバーも変わっていたら、base・自分・サーバーの3つから小節ごとにまとめてから送る（mergeSongs）。
 *   同じ小節を同時に直したときは自分の内容を優先し、上書きされた内容はサーバーの「以前の版」に残る。
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { mergeSongs, sameSongContent as sameContent } from '../model/merge';
import type { Song } from '../model/types';
import { copyAsMySong, parseSharedSong } from '../model/validate';
import { replaceSongFromRemote, setReadOnly, useEditor } from '../state/editor';
import { addSong, upsertInMemory, useLibrary } from '../state/library';
import { showToast } from '../state/toast';
import { getKV, putSong, setKV } from '../storage/db';
import * as api from './api';
import { useLiveSocket } from './liveSocket';
import { useVisiblePoll } from './usePoll';

export type Role = 'owner' | 'member';
export type SyncStatus = 'synced' | 'syncing' | 'pending' | 'offline' | 'error';

export interface LiveLink {
  shareId: string;
  /** owner = 共有を作った端末（権限の変更・停止・以前の版に戻すができる）。member = リンクから追加した端末 */
  role: Role;
  ownerToken?: string;
  url: string;
  /** リンクを知っている人の権限（最後に分かったもの） */
  access: api.Access;
  /** 最後にサーバーとそろえた版 */
  version: number;
  /** この端末の変更で、まだ送っていないものがある */
  pending: boolean;
  syncedAt: number;
}

interface LiveStore {
  loaded: boolean;
  /** 曲ID → 連動共有 */
  links: Record<string, LiveLink>;
  status: Record<string, SyncStatus>;
}

export const useLive = create<LiveStore>(() => ({ loaded: false, links: {}, status: {} }));

const LINKS_KEY = 'live-links';
const baseKey = (songId: string) => `live-base:${songId}`;
/** 曲を開いている間に最新を確かめる間隔 */
export const POLL_MS = 10_000;
/** 即時反映（WebSocket）がつながっている間の確認の間隔（念のため） */
export const SOCKET_POLL_MS = 60_000;
/**
 * 編集してから送るまで待つ時間（続けて入力しているときにまとめて送る）。
 * サーバーの書き込みの回数制限（1分に60回）を超えないよう、1秒より短くしない
 */
const PUSH_DELAY_MS = 1000;

export const canEdit = (l: LiveLink): boolean => l.role === 'owner' || l.access === 'edit';

export function liveUrl(shareId: string): string {
  return `${location.origin}/l/${shareId}`;
}


// ---------------------------------------------------------------- 記録の読み書き

export async function loadLive(): Promise<void> {
  const links = await getKV<Record<string, LiveLink>>(LINKS_KEY).catch(() => undefined);
  useLive.setState({ loaded: true, links: links ?? {} });
}

function saveLinks(links: Record<string, LiveLink>): void {
  useLive.setState({ links });
  setKV(LINKS_KEY, links).catch(() => showToast('連動共有の記録を保存できませんでした'));
}

function patchLink(songId: string, patch: Partial<LiveLink>): void {
  const cur = useLive.getState().links[songId];
  if (cur) saveLinks({ ...useLive.getState().links, [songId]: { ...cur, ...patch } });
}

function removeLink(songId: string): void {
  const links = { ...useLive.getState().links };
  delete links[songId];
  saveLinks(links);
  setKV(baseKey(songId), null).catch(() => {});
}

function setStatus(songId: string, st: SyncStatus): void {
  if (useLive.getState().status[songId] !== st) useLive.setState((s) => ({ status: { ...s.status, [songId]: st } }));
}

const getBase = (songId: string) => getKV<Song | null>(baseKey(songId)).catch(() => null);
const setBase = (songId: string, song: Song) => setKV(baseKey(songId), song);

// ---------------------------------------------------------------- 曲の中身の比較・反映

/** 開いていればエディタの曲、なければ一覧の曲（この端末の最新） */
function currentLocal(songId: string): Song | undefined {
  const ed = useEditor.getState().song;
  if (ed && ed.id === songId) return ed;
  return useLibrary.getState().songs[songId];
}

/** サーバーの中身を、この端末の曲（id・作成日時はそのまま）にする */
function asLocal(content: Song, local: Song): Song {
  return { ...content, id: local.id, createdAt: local.createdAt, updatedAt: Date.now() };
}

/** この端末の曲を置き換える（開いていればエディタも）。先に画面へ反映してから保存する */
async function applyLocal(song: Song): Promise<void> {
  upsertInMemory(song);
  replaceSongFromRemote(song);
  await putSong(song).catch((e: unknown) =>
    showToast(`保存に失敗しました: ${e instanceof Error ? e.message : String(e)}`, 5000),
  );
}

function syncReadOnly(songId: string): void {
  const l = useLive.getState().links[songId];
  if (useEditor.getState().song?.id === songId) setReadOnly(!!l && !canEdit(l));
}

// ---------------------------------------------------------------- 同期

const queue = new Map<string, Promise<void>>();

/** 1曲を同期する（同じ曲の同期は順番に1つずつ） */
export function syncSong(songId: string): Promise<void> {
  const next = (queue.get(songId) ?? Promise.resolve())
    .then(() => doSync(songId))
    .catch(() => setStatus(songId, navigator.onLine ? 'error' : 'offline'));
  queue.set(songId, next);
  return next;
}

async function doSync(songId: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    let link = useLive.getState().links[songId];
    const local = currentLocal(songId);
    if (!link || !local) return;
    // 定期的な確認のたびに表示が変わらないよう、「同期中」は送る変更があるときだけ
    if (link.pending) setStatus(songId, 'syncing');

    let state: api.LiveState | null;
    try {
      state = await api.fetchLive(link.shareId, link.version);
    } catch {
      setStatus(songId, navigator.onLine ? 'error' : 'offline');
      return;
    }
    if (!state) return onGone(songId, link);
    if (state.access !== link.access) {
      patchLink(songId, { access: state.access });
      syncReadOnly(songId);
      link = useLive.getState().links[songId]!;
    }

    let working = local;
    if (state.song) {
      // サーバーが変わっていた
      const remote = parseSharedSong(state.song);
      let merged: Song;
      let conflicts = 0;
      if (link.pending) {
        const base = (await getBase(songId)) ?? remote;
        const r = mergeSongs(base, local, remote);
        merged = r.song;
        conflicts = r.conflicts;
      } else {
        merged = sameContent(remote, local) ? local : asLocal(remote, local);
      }
      // 待っている間にこの端末で編集されたら、最初からやり直す
      if (currentLocal(songId) !== local) continue;
      if (merged !== local) await applyLocal(merged);
      await setBase(songId, remote);
      patchLink(songId, { version: state.version, syncedAt: Date.now() });
      if (!link.pending) {
        if (merged !== local && useEditor.getState().song?.id === songId) showToast('ほかの人の変更を取り込みました', 2000);
        setStatus(songId, 'synced');
        return;
      }
      if (conflicts > 0) {
        showToast(`同じところを同時に直していたため、${conflicts}か所はあなたの内容にしました（以前の版から戻せます）`, 5000);
      }
      working = merged;
      if (sameContent(merged, remote)) {
        patchLink(songId, { pending: false });
        setStatus(songId, 'synced');
        return;
      }
      link = useLive.getState().links[songId]!;
    } else if (link.pending) {
      // 送る前に、実は base と同じ（元に戻した等）なら送らない
      const base = await getBase(songId);
      if (base && sameContent(base, working)) {
        patchLink(songId, { pending: false, syncedAt: Date.now() });
        setStatus(songId, 'synced');
        return;
      }
    }

    if (!link.pending) {
      patchLink(songId, { syncedAt: Date.now() });
      setStatus(songId, 'synced');
      return;
    }
    if (!canEdit(link)) {
      await keepUnsentAsCopy(songId, working);
      continue;
    }

    let res: api.PushResult;
    try {
      res = await api.pushLive(link.shareId, working, link.version, link.ownerToken);
    } catch {
      setStatus(songId, navigator.onLine ? 'error' : 'offline');
      return;
    }
    if (res.ok) {
      await setBase(songId, working);
      const unchanged = currentLocal(songId) === working;
      patchLink(songId, { version: res.state.version, access: res.state.access, pending: !unchanged, syncedAt: Date.now() });
      if (!unchanged) continue; // 送っている間に編集された → もう一度
      setStatus(songId, 'synced');
      return;
    }
    if (res.reason === 'conflict') continue; // 先に更新された → 取り込んでまとめ直す
    if (res.reason === 'gone') return onGone(songId, link);
    // 閲覧のみに変わっていた
    patchLink(songId, { access: 'view' });
    syncReadOnly(songId);
  }
  setStatus(songId, 'pending');
}

/** 共有が止められた: この端末の曲は残し、ふつうの曲にする */
async function onGone(songId: string, link: LiveLink): Promise<void> {
  removeLink(songId);
  syncReadOnly(songId);
  showToast(
    link.role === 'owner'
      ? '連動共有はすでに止まっていました。この曲はこの端末だけの曲になりました'
      : '共有が止められたため、この曲はあなたの端末だけの曲として残りました',
    5000,
  );
}

/** 閲覧のみに変わったときに送れなかった変更は、別の曲として残してから共有の内容に戻す */
async function keepUnsentAsCopy(songId: string, working: Song): Promise<void> {
  const copy = copyAsMySong(working);
  await addSong({ ...copy, title: `${working.title || '無題'}（自分の変更）` });
  const base = await getBase(songId);
  if (base) await applyLocal(asLocal(base, working));
  patchLink(songId, { pending: false });
  showToast('閲覧のみに変わったため、送れなかった変更は「（自分の変更）」という別の曲に残しました', 6000);
}

// 編集されたら少し待って送る
const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
useEditor.subscribe((s, prev) => {
  if (s.editSeq === prev.editSeq || !s.song) return;
  const songId = s.song.id;
  const link = useLive.getState().links[songId];
  if (!link || !canEdit(link)) return;
  if (!link.pending) patchLink(songId, { pending: true });
  setStatus(songId, 'pending');
  clearTimeout(pushTimers.get(songId));
  pushTimers.set(
    songId,
    setTimeout(() => void syncSong(songId), PUSH_DELAY_MS),
  );
});

/**
 * 曲を開いている間、変更の知らせが届いたとき・定期的・アプリに戻ったとき・電波が戻ったときに同期する。
 * 権限も画面に反映する
 */
export function useLiveSync(songId: string | null): void {
  const linked = useLive((s) => !!songId && !!s.links[songId]);
  const shareId = useLive((s) => (songId ? (s.links[songId]?.shareId ?? null) : null));
  const readOnly = useLive((s) => {
    const l = songId ? s.links[songId] : undefined;
    return !!l && !canEdit(l);
  });
  const editorSongId = useEditor((s) => s.song?.id);

  useEffect(() => {
    if (songId && editorSongId === songId) setReadOnly(readOnly);
  }, [songId, editorSongId, readOnly]);

  const connected = useLiveSocket(shareId, (e) => {
    if (!songId) return;
    const l = useLive.getState().links[songId];
    // 自分が送った更新の知らせなど、もう取り込んである版なら何もしない
    if (e?.type === 'changed' && l && e.version === l.version && e.access === l.access) return;
    void syncSong(songId);
  });

  useVisiblePoll(songId && linked ? () => void syncSong(songId) : null, connected ? SOCKET_POLL_MS : POLL_MS, songId, true);
}

let lastSyncAll = 0;
/** 曲一覧を開いたとき: 連動している曲をまとめて最新にする（30秒に1回まで） */
export async function syncAll(): Promise<void> {
  if (Date.now() - lastSyncAll < 30_000) return;
  lastSyncAll = Date.now();
  for (const songId of Object.keys(useLive.getState().links)) await syncSong(songId);
}

// ---------------------------------------------------------------- 共有の開始・設定・停止

export async function startLive(song: Song, access: api.Access): Promise<void> {
  const r = await api.createLive(song, access);
  await setBase(song.id, song);
  saveLinks({
    ...useLive.getState().links,
    [song.id]: {
      shareId: r.id,
      role: 'owner',
      ownerToken: r.ownerToken,
      url: r.url || liveUrl(r.id),
      access: r.access,
      version: r.version,
      pending: false,
      syncedAt: Date.now(),
    },
  });
  setStatus(song.id, 'synced');
}

export async function changeAccess(songId: string, access: api.Access): Promise<void> {
  const l = useLive.getState().links[songId];
  if (!l?.ownerToken) return;
  const r = await api.setLiveAccess(l.shareId, l.ownerToken, access);
  patchLink(songId, { access: r.access });
}

/** オーナー: 連動共有をやめる（相手の端末の曲は、連動しない曲として残る） */
export async function stopLive(songId: string): Promise<void> {
  const l = useLive.getState().links[songId];
  if (!l) return;
  if (l.role === 'owner' && l.ownerToken) await api.deleteLive(l.shareId, l.ownerToken);
  removeLink(songId);
  syncReadOnly(songId);
}

/** 追加した側: 連動をやめて、自分だけの曲にする（共有元には影響しない） */
export function leaveLive(songId: string): void {
  removeLink(songId);
  syncReadOnly(songId);
}

/** 連動リンクから、自分のアプリに連動する曲として追加する */
export async function joinLive(shareId: string, state: api.LiveState): Promise<Song> {
  if (!state.song) throw new Error('共有された曲を読み込めませんでした');
  const remote = parseSharedSong(state.song);
  const mine = copyAsMySong(remote);
  await addSong(mine);
  await setBase(mine.id, remote);
  saveLinks({
    ...useLive.getState().links,
    [mine.id]: {
      shareId,
      role: 'member',
      url: liveUrl(shareId),
      access: state.access,
      version: state.version,
      pending: false,
      syncedAt: Date.now(),
    },
  });
  return mine;
}

export async function listHistory(songId: string): Promise<api.HistoryItem[]> {
  const l = useLive.getState().links[songId];
  if (!l?.ownerToken) return [];
  return api.fetchHistory(l.shareId, l.ownerToken);
}

/** オーナー: 以前の版に戻す（今の内容は、戻した時点で「以前の版」に残る） */
export async function restoreVersion(songId: string, version: number): Promise<void> {
  const l = useLive.getState().links[songId];
  const local = currentLocal(songId);
  if (!l?.ownerToken || !local) return;
  const old = parseSharedSong(await api.fetchHistorySong(l.shareId, l.ownerToken, version));
  await applyLocal(asLocal(old, local));
  patchLink(songId, { pending: true });
  await syncSong(songId);
}
