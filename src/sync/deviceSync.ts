/**
 * 自分の端末どうしの同期（ログインなし）。
 *
 * - 「同期グループ」= つなぐリンク（/sync#<id>.<token>）を開いた端末どうし。合言葉（token）はこの端末の中だけに保存する
 * - 同期するのは、曲ごとに「ほかの端末と同期」をオンにした曲だけ。曲の id はどの端末でも同じ
 * - 端末ごとの曲は今まで通り IndexedDB にある。どの曲を同期しているか（版）と、最後にサーバーとそろえた内容（base）を
 *   別に保存する（曲データ・JSON の書き出しには入れない）。連動共有（share/live.ts）とは別々に base を持つ
 * - 送っていない変更があるかは、editSeq ではなく「今の曲と base の中身が違うか」で決める
 *   （連動共有が取り込んだ変更・バックアップの読み込みでも、ほかの端末へ送るため）
 * - 変更の知らせ（WebSocket、アプリを開いている間は1本だけ）が届いたらすぐ目録を確かめる。
 *   届かない環境でも、30秒ごと（つながっている間は2分ごと）・起動時・アプリに戻ったとき・電波が戻ったときに確かめる
 * - ごみ箱へ・同期をやめる・戻すは、電波が無くても失われないよう、操作の列（KV）に入れてから送る
 *
 * 消える・上書きされる心配のある場面の決まりは devicePlan.ts の planIndex にまとめてある。
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { FutureSchemaError } from '../model/migrate';
import { mergeSongs, sameSongContent } from '../model/merge';
import { songDisplayTitle } from '../model/song';
import type { Song } from '../model/types';
import { copyAsMySong, parseSharedSong } from '../model/validate';
import { leaveLive, useLive } from '../share/live';
import { socketUrl, useEventSocket } from '../share/liveSocket';
import type { SyncEvent } from '../share/protocol';
import { useVisiblePoll } from '../share/usePoll';
import { flushSave, replaceSongFromRemote, useEditor } from '../state/editor';
import { addSong, removeSong as removeLocalSong, upsertInMemory, useLibrary } from '../state/library';
import { showToast } from '../state/toast';
import { deleteKV, getKV, putSong, setKV } from '../storage/db';
import { navigate, parseRoute } from '../ui/router';
import * as api from './deviceApi';
import { adoptDecision, planIndex, syncLinkUrl, type PlanAction, type SongSyncState } from './devicePlan';

export type { SongSyncState } from './devicePlan';

/** この端末が入っている同期グループ */
export interface SyncGroup {
  id: string;
  token: string;
  joinedAt: number;
}

/** 1曲の同期の状態（画面に出す） */
export type SongSyncStatus = 'synced' | 'syncing' | 'pending' | 'offline' | 'error';

/** サーバーとのつながり。gone = 同期グループが見つからない（合言葉が違う・無くなった）→ 同期を止めている */
export type Conn = 'idle' | 'ok' | 'offline' | 'error' | 'gone';

/** 送っていない操作（電波が無くても失われないよう KV に保存する。1曲に1つ・新しい操作で置き換える） */
export interface PendingOp {
  kind: 'trash' | 'unlink' | 'restore';
  songId: string;
  title: string;
  at: number;
  /** trash: 削除した時点のこの端末の曲（送っていない変更をサーバーに残すため・同期をやめたときに戻すため） */
  song?: Song;
  /** trash: 送っていない変更があった（song をサーバーに送ってからごみ箱へ入れる） */
  dirty?: boolean;
  /** trash: 最後にそろえた内容と版（送るときにサーバーの変更とまとめるため） */
  base?: Song;
  version?: number;
}

interface DeviceSyncStore {
  loaded: boolean;
  group: SyncGroup | null;
  /** 曲ID → 同期の記録 */
  songs: Record<string, SongSyncState>;
  /** 曲ID → 送っていない操作 */
  ops: Record<string, PendingOp>;
  status: Record<string, SongSyncStatus>;
  conn: Conn;
  /** 最後に目録を確かめた日時 */
  lastCheckedAt: number | null;
  /** 最後に読んだ目録（ごみ箱の一覧に使う）。まだ読んでいなければ null */
  entries: api.SyncEntry[] | null;
  /** 最後に読んだ目録の版（次は ?since= で、変わったときだけ受け取る） */
  spaceVersion: number | null;
}

export const useDeviceSync = create<DeviceSyncStore>(() => ({
  loaded: false,
  group: null,
  songs: {},
  ops: {},
  status: {},
  conn: 'idle',
  lastCheckedAt: null,
  entries: null,
  spaceVersion: null,
}));

const S = useDeviceSync.getState;

const GROUP_KEY = 'sync-group';
const SONGS_KEY = 'sync-songs';
const OPS_KEY = 'sync-ops';
const baseKey = (songId: string) => `sync-base:${songId}`;

/** 即時反映がつながっていないときの確認の間隔 */
export const POLL_MS = 30_000;
/** 即時反映（WebSocket）がつながっている間の確認の間隔（念のため） */
export const SOCKET_POLL_MS = 120_000;
/** 編集してから送るまで待つ時間（続けて入力しているときにまとめて送る。サーバーの回数制限のため短くしない） */
const PUSH_DELAY_MS = 1000;
const MAX_ATTEMPTS = 4;

export const GONE_MESSAGE =
  '同期グループが見つかりません（つなぐリンクが違うか、同期グループが無くなりました）。同期は止めています。曲はすべてこの端末に残っています。';

export function syncLinkOf(group: SyncGroup): string {
  return syncLinkUrl(location.origin, group.id, group.token);
}

// ---------------------------------------------------------------- 記録の読み書き

export async function loadDeviceSync(): Promise<void> {
  const [group, songs, ops] = await Promise.all([
    getKV<SyncGroup | null>(GROUP_KEY).catch(() => undefined),
    getKV<Record<string, SongSyncState>>(SONGS_KEY).catch(() => undefined),
    getKV<Record<string, PendingOp>>(OPS_KEY).catch(() => undefined),
  ]);
  useDeviceSync.setState({ loaded: true, group: group ?? null, songs: songs ?? {}, ops: ops ?? {} });
}

function saveSongs(songs: Record<string, SongSyncState>): Promise<void> {
  useDeviceSync.setState({ songs });
  return setKV(SONGS_KEY, songs).catch(() => showToast('同期の記録を保存できませんでした'));
}

function patchState(songId: string, patch: Partial<SongSyncState>): void {
  const cur = S().songs[songId];
  if (cur) void saveSongs({ ...S().songs, [songId]: { ...cur, ...patch } });
}

/** 操作の列を保存する（失敗したら投げる。保存できないまま曲を消さないため） */
async function saveOps(ops: Record<string, PendingOp>): Promise<void> {
  useDeviceSync.setState({ ops });
  await setKV(OPS_KEY, ops);
}

async function addOp(op: PendingOp): Promise<void> {
  await saveOps({ ...S().ops, [op.songId]: op });
}

/** 操作を列から外す（その間に新しい操作で置き換えられていたら外さない） */
async function removeOp(op: PendingOp): Promise<void> {
  if (S().ops[op.songId] !== op) return;
  const ops = { ...S().ops };
  delete ops[op.songId];
  await saveOps(ops).catch(() => {});
}

function setStatus(songId: string, st: SongSyncStatus): void {
  if (S().status[songId] !== st) useDeviceSync.setState((s) => ({ status: { ...s.status, [songId]: st } }));
}

function setConn(conn: Conn): void {
  if (S().conn !== conn) useDeviceSync.setState({ conn });
}

const failStatus = (): SongSyncStatus => (navigator.onLine ? 'error' : 'offline');

const getBase = (songId: string) => getKV<Song | null>(baseKey(songId)).catch(() => null);
const setBase = (songId: string, song: Song) => setKV(baseKey(songId), song);

/** この端末での同期の記録だけを消す（曲は残す） */
function forgetLocal(songId: string): void {
  const songs = { ...S().songs };
  delete songs[songId];
  void saveSongs(songs);
  deleteKV(baseKey(songId)).catch(() => {});
  remoteVersions.delete(songId);
  clearTimeout(pushTimers.get(songId));
  useDeviceSync.setState((s) => {
    const status = { ...s.status };
    delete status[songId];
    return { status };
  });
}

/** 目録で分かったサーバーの版（曲ID → 版） */
const remoteVersions = new Map<string, number>();

const sameGroup = (g: SyncGroup) => S().group === g;
const libraryReady = () => {
  const lib = useLibrary.getState();
  return lib.loaded && !lib.loadError;
};

// ---------------------------------------------------------------- 曲の中身

/**
 * 開いていればエディタの曲、なければ一覧の曲（この端末の最新）。
 * 一覧に無い曲（削除済み）は、エディタに前の曲が残っていても「無い」とする。
 * 曲の画面を閉じた後のエディタの曲は古いことがある（バックアップの読み込みで一覧だけ変わるなど）ので使わない
 */
function currentLocal(songId: string): Song | undefined {
  const stored = useLibrary.getState().songs[songId];
  if (!stored) return undefined;
  const ed = useEditor.getState().song;
  if (ed && ed.id === songId && !useEditor.getState().readOnly && isOpen(songId)) return ed;
  return stored;
}

/** 今、曲の画面でこの曲を開いている */
function isOpen(songId: string): boolean {
  const r = parseRoute(location.pathname, location.hash);
  return r.name === 'song' && r.id === songId;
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

/** 送っていない変更がある（最後にそろえた内容と違う。記録が無ければ「ある」とみなす＝消さない側に倒す） */
async function isDirty(songId: string): Promise<boolean> {
  const local = currentLocal(songId);
  if (!local) return false;
  const base = await getBase(songId);
  return !base || !sameSongContent(local, base);
}

/** サーバーの曲を確かめて、この端末で扱える形にする（id は必ずその曲の id） */
function parseRemote(songId: string, raw: unknown): Song {
  return { ...parseSharedSong(raw), id: songId };
}

let futureWarned = false;
function reportBadSong(e: unknown): void {
  if (e instanceof FutureSchemaError) {
    if (!futureWarned) showToast('新しい版のアプリで直された曲があります。アプリを更新してください（画面を閉じて開き直すと更新されます）', 7000);
    futureWarned = true;
  } else {
    showToast(`同期した曲を読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`, 6000);
  }
}

/** 中身の違う曲を、別の曲（新しい id・同期しない）として残す */
async function keepCopy(song: Song, suffix: string): Promise<Song> {
  const copy = { ...copyAsMySong(song), title: `${songDisplayTitle(song)}${suffix}` };
  await addSong(copy);
  return copy;
}

// ---------------------------------------------------------------- 1曲の同期

/** 曲ごとの処理の列（同じ曲の処理は順番に1つずつ） */
const queue = new Map<string, Promise<unknown>>();

function enqueue<T>(songId: string, fn: () => Promise<T>): Promise<T> {
  const next = (queue.get(songId) ?? Promise.resolve()).catch(() => {}).then(fn);
  queue.set(
    songId,
    next.catch(() => {}),
  );
  return next;
}

/** 回数制限（429）で待っている間は送らない */
let pausedUntil = 0;

/** 1曲を同期する（サーバーの変更を取り込み、この端末の変更を送る） */
export function syncSong(songId: string): Promise<void> {
  return enqueue(songId, () => doSyncSong(songId)).catch(() => setStatus(songId, failStatus()));
}

async function doSyncSong(songId: string): Promise<void> {
  let remote: api.SyncSongResponse | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const group = S().group;
    const st = S().songs[songId];
    const local = currentLocal(songId);
    if (!group || S().conn === 'gone' || !st || !local) return;
    if (Date.now() < pausedUntil) {
      setStatus(songId, 'pending');
      schedulePush(songId, pausedUntil - Date.now());
      return;
    }
    const base = await getBase(songId);
    const dirty = !base || !sameSongContent(local, base);

    // サーバーの版が進んでいれば、先に取り込む
    if (!remote && (remoteVersions.get(songId) ?? st.version) > st.version) {
      if (dirty) setStatus(songId, 'syncing');
      try {
        remote = await api.fetchSong(group, songId);
      } catch {
        setStatus(songId, failStatus());
        return;
      }
      if (!sameGroup(group)) return;
      if (!remote) {
        // サーバーにこの曲が無い（同期をやめた・ごみ箱から消えた）→ 次の目録の確認で決める。曲は残す
        setStatus(songId, 'error');
        recheckSoon();
        return;
      }
    }

    let working = local;
    if (remote) {
      let r: Song;
      try {
        r = parseRemote(songId, remote.song);
      } catch (e) {
        reportBadSong(e);
        setStatus(songId, 'error');
        return;
      }
      let merged: Song;
      let conflicts = 0;
      if (dirty) {
        const m = mergeSongs(base ?? r, local, r);
        merged = m.song;
        conflicts = m.conflicts;
      } else {
        merged = sameSongContent(r, local) ? local : asLocal(r, local);
      }
      // 待っている間にこの端末で編集されたら、もう一度まとめ直す
      if (currentLocal(songId) !== local) continue;
      if (merged !== local) await applyLocal(merged);
      await setBase(songId, r);
      patchState(songId, { version: remote.version, syncedAt: Date.now() });
      remoteVersions.set(songId, Math.max(remoteVersions.get(songId) ?? 0, remote.version));
      remote = null;
      if (!dirty) {
        if (merged !== local && isOpen(songId)) showToast('ほかの端末の変更を取り込みました', 2000);
        setStatus(songId, 'synced');
        return;
      }
      if (conflicts > 0) {
        showToast(`ほかの端末と同じところを直していたため、${conflicts}か所はこの端末の内容にしました`, 5000);
      }
      working = merged;
    }

    // 送る前に、実は最後にそろえた内容と同じ（元に戻した等）なら送らない
    const latestBase = await getBase(songId);
    const cur = S().songs[songId];
    if (!cur || !sameGroup(group)) return;
    if (latestBase && sameSongContent(working, latestBase)) {
      setStatus(songId, 'synced');
      return;
    }

    setStatus(songId, 'syncing');
    let res: api.PutResult;
    try {
      res = await api.putSong(group, songId, working, cur.version);
    } catch {
      setStatus(songId, failStatus());
      return;
    }
    if (!sameGroup(group)) return;
    if (res.ok) {
      await setBase(songId, working);
      patchState(songId, { version: res.status.version, syncedAt: Date.now() });
      remoteVersions.set(songId, res.status.version);
      if (currentLocal(songId) !== working) continue; // 送っている間に編集された → もう一度
      setStatus(songId, 'synced');
      return;
    }
    if (res.reason === 'conflict') {
      remote = res.current; // 先に更新された → 取り込んでまとめ直す
      continue;
    }
    if (res.reason === 'rateLimited') {
      pausedUntil = Date.now() + res.retryAfterMs;
      setStatus(songId, 'pending');
      schedulePush(songId, res.retryAfterMs);
      return;
    }
    // その曲・同期グループが無い（ほかの端末で同期をやめた・合言葉が違う）→ 目録を確かめ直して決める（曲は残す）
    setStatus(songId, 'error');
    recheckSoon();
    return;
  }
  setStatus(songId, 'pending');
}

/**
 * サーバーに曲が無かったとき: 目録をすべて読み直して、同期をやめた曲なら記録を消す（曲は残す）。
 * 目録と食い違って何度も起きても、確かめ直すのは10秒に1回まで
 */
let lastRecheck = 0;
function recheckSoon(): void {
  needFull = true;
  if (Date.now() - lastRecheck < 10_000) return;
  lastRecheck = Date.now();
  setTimeout(() => void syncDevices({ full: true }), 0);
}

// 編集されたら少し待って送る
const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
function schedulePush(songId: string, ms = PUSH_DELAY_MS): void {
  clearTimeout(pushTimers.get(songId));
  pushTimers.set(
    songId,
    setTimeout(() => {
      pushTimers.delete(songId);
      void syncSong(songId);
    }, Math.max(ms, 0)),
  );
}

const syncing = (songId: string) => !!S().group && S().conn !== 'gone' && !!S().songs[songId];

useEditor.subscribe((s, prev) => {
  if (s.editSeq === prev.editSeq || !s.song) return;
  const songId = s.song.id;
  if (!syncing(songId)) return;
  setStatus(songId, 'pending');
  schedulePush(songId);
});

// エディタ以外の変更（連動共有が取り込んだ変更・バックアップの読み込みでの上書きなど）も送る。
// 変更が無ければ（自分で取り込んだ内容など）送らずに終わる
useLibrary.subscribe((s, prev) => {
  if (s.songs === prev.songs) return;
  for (const songId of Object.keys(S().songs)) {
    if (s.songs[songId] && s.songs[songId] !== prev.songs[songId] && syncing(songId)) schedulePush(songId);
  }
});

// ---------------------------------------------------------------- 目録の確認（全体）

let running: Promise<void> | null = null;
let rerun = false;
/** 次の確認では、?since= を付けずに目録をすべて受け取って突き合わせる */
let needFull = true;

/**
 * 同期グループの目録を確かめて、この端末を最新にする（送っていない操作・変更も送る）。
 * 確認中にもう一度呼ばれたら、終わってからもう1回だけ確かめる
 */
export function syncDevices(opts: { full?: boolean } = {}): Promise<void> {
  if (opts.full) needFull = true;
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        rerun = false;
        await syncPass();
      } while (rerun);
    } finally {
      running = null;
    }
  })();
  return running;
}

/** 目録を読む。失敗したら null（つながりの状態は更新済み）、同期グループが無ければ 'gone' */
async function readIndex(group: SyncGroup, full: boolean): Promise<api.SyncIndexResponse | 'gone' | null> {
  try {
    const index = await api.fetchIndex(group, full ? undefined : (S().spaceVersion ?? undefined));
    if (!index) return 'gone';
    return index;
  } catch {
    if (sameGroup(group)) setConn(navigator.onLine ? 'error' : 'offline');
    return null;
  }
}

async function syncPass(): Promise<void> {
  const group = S().group;
  // 曲一覧を読み込む前に突き合わせると、この端末の曲を「無い」と見誤るので待つ
  if (!group || !libraryReady()) return;

  const statesBefore = { ...S().songs };
  let index = await readIndex(group, needFull || S().entries === null);
  if (!sameGroup(group)) return;
  if (index === 'gone') return onGone();
  if (!index) {
    for (const id of Object.keys(statesBefore)) if (await isDirty(id)) setStatus(id, failStatus());
    return;
  }

  // 送っていない操作（ごみ箱へ・同期をやめる・戻す）。同期グループがあると確かめてから送る
  if (Object.keys(S().ops).length) {
    const done = await flushOps(group);
    if (!sameGroup(group)) return;
    if (done > 0) {
      index = await readIndex(group, true);
      if (!sameGroup(group)) return;
      if (index === 'gone') return onGone();
      if (!index) return;
    }
  }

  const wasGone = S().conn === 'gone';
  useDeviceSync.setState({ conn: 'ok', lastCheckedAt: Date.now(), spaceVersion: index.spaceVersion });
  if (wasGone) showToast('同期グループにつながりました。同期を再開します');

  if (!index.entries) {
    // 目録は変わっていない: この端末の変更と、前に取り込めなかったサーバーの変更だけ
    for (const [id, st] of Object.entries(S().songs)) {
      if ((remoteVersions.get(id) ?? st.version) > st.version || (await isDirty(id))) await syncSong(id);
    }
    return;
  }
  const entries = index.entries;
  useDeviceSync.setState({ entries });
  for (const e of entries) remoteVersions.set(e.songId, e.version);
  needFull = false;

  const dirty = new Set<string>();
  for (const id of Object.keys(statesBefore)) if (await isDirty(id)) dirty.add(id);
  const actions = planIndex({
    entries,
    states: statesBefore,
    localIds: new Set(Object.keys(useLibrary.getState().songs)),
    dirty,
    busy: new Set(Object.keys(S().ops)),
  });
  let received = 0;
  for (const a of actions) {
    if (!sameGroup(group)) return;
    try {
      if (await runAction(group, a, statesBefore)) received++;
    } catch {
      needFull = true; // 途中で失敗した曲は、次の確認でやり直す（この端末の曲は消さない）
    }
  }
  if (received > 0) showToast(`ほかの端末から${received}曲を受け取りました`, 3000);
}

function onGone(): void {
  if (S().conn !== 'gone') showToast(GONE_MESSAGE, 7000);
  setConn('gone');
}

const keptToasted = new Set<string>();

/** 計画の1つを実行する。ほかの端末の曲をこの端末に新しく足したら true */
async function runAction(group: SyncGroup, a: PlanAction, before: Record<string, SongSyncState>): Promise<boolean> {
  switch (a.type) {
    case 'pull':
    case 'push':
      await syncSong(a.songId);
      return false;
    case 'keepEdited': {
      // ごみ箱へ入れられたが、この端末で直した内容がある → 送ってごみ箱から戻す（消すより直すほうを優先）
      await syncSong(a.songId);
      const title = songDisplayTitle(currentLocal(a.songId) ?? { title: '' });
      if (!keptToasted.has(a.songId)) {
        keptToasted.add(a.songId);
        showToast(`「${title}」はほかの端末で削除されましたが、この端末で直した内容があるため残しました`, 6000);
      }
      return false;
    }
    case 'removeLocal':
      await enqueue(a.songId, () => removeIfUnchanged(group, a.songId));
      return false;
    case 'forget':
      await enqueue(a.songId, async () => {
        const cur = S().songs[a.songId];
        // 目録を読んでいる間に同期を始め直した曲などは、記録を消さない
        if (cur && before[a.songId] && cur.version === before[a.songId].version && sameGroup(group)) forgetLocal(a.songId);
      });
      return false;
    case 'download':
    case 'adopt':
      return enqueue(a.entry.songId, () => receive(group, a.entry));
  }
}

/** ほかの端末でごみ箱へ入れられた曲を、この端末からも消す（送っていない変更が無いときだけ） */
async function removeIfUnchanged(group: SyncGroup, songId: string): Promise<void> {
  if (!sameGroup(group) || !S().songs[songId]) return;
  const local = currentLocal(songId);
  if (!local) {
    forgetLocal(songId);
    return;
  }
  const open = useEditor.getState().song?.id === songId;
  if (open) await flushSave();
  if (await isDirty(songId)) {
    // 確かめている間に直された → 消さずに送る（送るとごみ箱から戻る）
    schedulePush(songId, 0);
    return;
  }
  const title = songDisplayTitle(local);
  if (isOpen(songId)) navigate({ name: 'list' });
  forgetLocal(songId);
  if (useLive.getState().links[songId]) leaveLive(songId);
  await removeLocalSong(songId);
  showToast(`ほかの端末で削除された「${title}」を、この端末からも消しました（30日以内なら同期のごみ箱から戻せます）`, 6000);
}

/** ほかの端末で同期を始めた曲を受け取る。この端末に新しく足したら true */
async function receive(group: SyncGroup, entry: api.SyncEntry): Promise<boolean> {
  const songId = entry.songId;
  if (S().songs[songId]) {
    // 目録を読んでいる間に、この端末でも同期を始めていた → ふつうの同期
    if (currentLocal(songId)) {
      await doSyncSong(songId);
      return false;
    }
  }
  const remote = await api.fetchSong(group, songId);
  if (!remote || remote.deletedAt !== undefined || !sameGroup(group)) return false;
  let r: Song;
  try {
    r = parseRemote(songId, remote.song);
  } catch (e) {
    reportBadSong(e);
    return false;
  }
  if (!libraryReady()) return false;
  const local = currentLocal(songId);
  const record = () => saveSongs({ ...S().songs, [songId]: { version: remote.version, syncedAt: Date.now() } });
  remoteVersions.set(songId, remote.version);

  if (!local) {
    await setBase(songId, r);
    await addSong(r);
    await record();
    setStatus(songId, 'synced');
    return true;
  }

  // 同じ id の曲が、同期していない曲としてこの端末にある
  if (adoptDecision(local, r) === 'keepBoth') {
    // 中身が違う: サーバーの内容をこの id の曲にし（ほかの端末の曲は書き換えない）、この端末の内容は別の曲として残す
    const copy = await keepCopy(local, '（この端末にあった内容）');
    if (currentLocal(songId) !== local) {
      // 残している間に直された → 今回はつながずに、次の確認でやり直す（この端末の内容は残っている）
      needFull = true;
      return false;
    }
    await applyLocal(asLocal(r, local));
    showToast(`「${songDisplayTitle(r)}」はほかの端末の内容と違っていたため、この端末の内容を「${copy.title}」として残しました`, 7000);
  }
  await setBase(songId, r);
  await record();
  setStatus(songId, 'synced');
  return false;
}

/** 送っていない操作を順に送る。送れた数を返す（送れなかった操作は列に残し、次の機会に送る） */
async function flushOps(group: SyncGroup): Promise<number> {
  let done = 0;
  for (const op of Object.values(S().ops).sort((a, b) => a.at - b.at)) {
    if (!sameGroup(group)) return done;
    try {
      if (op.kind === 'trash') {
        if (op.dirty && op.song && !(await pushTrashedContent(group, op))) return done;
        await api.removeSong(group, op.songId, 'trash');
      } else if (op.kind === 'unlink') {
        await api.removeSong(group, op.songId, 'unlink');
      } else if (!(await api.restoreSong(group, op.songId))) {
        showToast(`「${songDisplayTitle(op)}」はごみ箱から消えていたため、戻せませんでした`, 5000);
      }
    } catch {
      return done; // 電波が無い・サーバーの問題 → 列に残して次の機会に
    }
    await removeOp(op);
    done++;
  }
  return done;
}

/** ごみ箱へ入れる前に、送っていなかった変更をサーバーに残す（あとでごみ箱から戻したときに失われないように） */
async function pushTrashedContent(group: SyncGroup, op: PendingOp): Promise<boolean> {
  let content = op.song!;
  let version = op.version ?? 0;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const res = await api.putSong(group, op.songId, content, version);
    if (res.ok) return true;
    if (res.reason === 'notFound') return true; // サーバーにもう無い（ほかの端末で同期をやめた）→ ごみ箱へ入れるものも無い
    if (res.reason === 'rateLimited') {
      pausedUntil = Date.now() + res.retryAfterMs;
      return false;
    }
    const r = parseRemote(op.songId, res.current.song);
    content = mergeSongs(op.base ?? r, content, r).song;
    version = res.current.version;
  }
  return false;
}

// ---------------------------------------------------------------- 画面から使う操作

function requireGroup(): SyncGroup {
  const g = S().group;
  if (!g) throw new Error('まだ同期を始めていません。設定の「端末どうしの同期」から始めてください。');
  if (S().conn === 'gone') throw new Error(GONE_MESSAGE);
  return g;
}

/** 同期を始める（この端末で新しい同期グループを作る） */
export async function startGroup(): Promise<SyncGroup> {
  if (S().group) throw new Error('この端末はすでに同期しています');
  const r = await api.createSpace();
  const group: SyncGroup = { id: r.id, token: r.token, joinedAt: Date.now() };
  await setKV(GROUP_KEY, group);
  needFull = true;
  useDeviceSync.setState({ group, conn: 'ok', entries: [], spaceVersion: null, lastCheckedAt: Date.now() });
  return group;
}

/**
 * つなぐリンクから、この端末を同期グループに入れる。同期している曲をこの端末に入れる。
 * 別の同期グループに入っていたら、そちらはやめる（曲はすべて残る）
 */
export async function joinGroup(id: string, token: string): Promise<void> {
  const creds = { id, token };
  const index = await api.fetchIndex(creds);
  if (!index) throw new Error('同期グループが見つかりません。つなぐリンクが正しいか、もう一度確かめてください。');
  const cur = S().group;
  if (!cur || cur.id !== id || cur.token !== token) {
    if (cur) await leaveGroup();
    const group: SyncGroup = { id, token, joinedAt: Date.now() };
    await setKV(GROUP_KEY, group);
    useDeviceSync.setState({ group, conn: 'ok', songs: {}, status: {}, entries: null, spaceVersion: null });
  }
  await syncDevices({ full: true });
}

/**
 * この端末の同期をやめる（この端末の合言葉と同期の記録だけを消す。曲はすべて残る）。
 * まだ送れていない「ごみ箱へ」の曲は、消えてしまわないようこの端末に戻す。戻した曲の数を返す
 */
export async function leaveGroup(): Promise<number> {
  const group = S().group;
  if (group && Object.keys(S().ops).length && navigator.onLine && S().conn !== 'gone') {
    await flushOps(group).catch(() => 0);
  }
  let restored = 0;
  for (const op of Object.values(S().ops)) {
    if (op.kind === 'trash' && op.song && !useLibrary.getState().songs[op.songId]) {
      await addSong(op.song);
      restored++;
    }
  }
  const ids = Object.keys(S().songs);
  for (const t of pushTimers.values()) clearTimeout(t);
  pushTimers.clear();
  remoteVersions.clear();
  keptToasted.clear();
  needFull = true;
  useDeviceSync.setState({
    group: null,
    songs: {},
    ops: {},
    status: {},
    conn: 'idle',
    entries: null,
    spaceVersion: null,
    lastCheckedAt: null,
  });
  await Promise.all([
    deleteKV(GROUP_KEY),
    deleteKV(SONGS_KEY),
    deleteKV(OPS_KEY),
    ...ids.map((id) => deleteKV(baseKey(id))),
  ]).catch(() => {});
  return restored;
}

/**
 * この曲を、ほかの端末と同期する。
 * サーバーに同じ id の曲が既にあって中身が違うとき（以前に同期していた曲など）は、この端末の内容を同期し、
 * サーバーにあった内容はこの端末に別の曲として残す（どちらも消さない）
 */
export async function enableSong(song: Song): Promise<void> {
  const group = requireGroup();
  const songId = song.id;
  // 送っていない「同期をやめる」があれば取り消す
  const pending = S().ops[songId];
  if (pending?.kind === 'unlink') {
    const ops = { ...S().ops };
    delete ops[songId];
    await saveOps(ops);
  }
  await enqueue(songId, async () => {
    if (S().songs[songId]) return;
    let local = currentLocal(songId) ?? song;
    let res = await api.putSong(group, songId, local, 0);
    let copied = false;
    for (let i = 0; i < MAX_ATTEMPTS && !res.ok && res.reason === 'conflict'; i++) {
      const cur = res.current;
      const r = parseRemote(songId, cur.song);
      if (!copied && cur.deletedAt === undefined && adoptDecision(local, r) === 'keepBoth') {
        const copy = await keepCopy(r, '（同期にあった内容）');
        copied = true;
        showToast(`同期にあった別の内容は「${copy.title}」としてこの端末に残しました`, 6000);
      }
      local = currentLocal(songId) ?? local;
      res = await api.putSong(group, songId, local, cur.version);
    }
    if (!res.ok) {
      if (res.reason === 'rateLimited') throw new Error('短い時間に操作が続いたため、少し待ってからもう一度試してください。');
      if (res.reason === 'notFound') {
        needFull = true;
        throw new Error('同期グループが見つかりませんでした。設定の「端末どうしの同期」を確かめてください。');
      }
      throw new Error('ほかの端末が同時に直しているため、同期を始められませんでした。もう一度試してください。');
    }
    await setBase(songId, local);
    remoteVersions.set(songId, res.status.version);
    await saveSongs({ ...S().songs, [songId]: { version: res.status.version, syncedAt: Date.now() } });
    setStatus(songId, 'synced');
    if (currentLocal(songId) !== local) schedulePush(songId);
  });
}

/** この曲の同期をやめる（どの端末の曲も残り、それぞれの端末だけの曲になる） */
export async function disableSong(songId: string): Promise<void> {
  if (!S().group || !S().songs[songId]) return;
  // 送っていない変更があれば先に送っておく（電波が無ければ、この端末にだけ残る）
  if (navigator.onLine && S().conn !== 'gone') await syncSong(songId);
  await enqueue(songId, async () => {
    if (!S().songs[songId]) return;
    await addOp({ kind: 'unlink', songId, title: currentLocal(songId)?.title ?? '', at: Date.now() });
    forgetLocal(songId);
  });
  void syncDevices();
}

/**
 * 同期している曲を削除する: この端末から消し、サーバーのごみ箱へ入れる（ほかの端末からも消える）。
 * 30日以内ならごみ箱から戻せる。送っていない変更も、ごみ箱の曲に残す
 */
export async function trashSong(songId: string): Promise<void> {
  if (navigator.onLine && S().conn !== 'gone') await syncSong(songId);
  await enqueue(songId, async () => {
    const local = currentLocal(songId);
    const st = S().songs[songId];
    if (!local) return;
    if (st) {
      const base = await getBase(songId);
      const dirty = !base || !sameSongContent(local, base);
      // 先に操作を保存する（保存できなければ削除しない）
      await addOp({
        kind: 'trash',
        songId,
        title: local.title,
        at: Date.now(),
        song: local,
        dirty,
        ...(dirty && base ? { base } : {}),
        version: st.version,
      });
      forgetLocal(songId);
    }
    await removeLocalSong(songId);
  });
  void syncDevices();
}

/** ごみ箱から戻す（すべての端末に戻る） */
export async function restoreFromTrash(entry: api.SyncEntry): Promise<void> {
  requireGroup();
  await addOp({ kind: 'restore', songId: entry.songId, title: entry.title, at: Date.now() });
  if (!navigator.onLine) {
    showToast('電波が戻ったら、ごみ箱から戻します', 4000);
    return;
  }
  await syncDevices();
  if (S().ops[entry.songId]?.kind === 'restore') showToast('サーバーにつながったら、ごみ箱から戻します', 4000);
}

/** 同期している曲の、サーバーに残っている以前の版（新しい順） */
export async function listSyncHistory(songId: string): Promise<api.SyncHistoryItem[]> {
  return api.fetchHistory(requireGroup(), songId);
}

/**
 * 以前の版に戻す。先にこの端末の送っていない変更を送ってから（今の内容もサーバーの「以前の版」に残る）、
 * 以前の版の内容をこの曲にして、ほかの端末へも送る
 */
export async function restoreSyncVersion(songId: string, version: number): Promise<void> {
  const group = requireGroup();
  const old = await api.fetchHistorySong(group, songId, version);
  const content = parseRemote(songId, old.song);
  await syncSong(songId);
  const local = currentLocal(songId);
  if (!local) throw new Error('この端末にその曲がありません');
  await applyLocal(asLocal(content, local));
  await syncSong(songId);
}

/** この曲をほかの端末と同期しているか */
export function isSyncedSong(songId: string): boolean {
  return !!S().group && !!S().songs[songId];
}

// ---------------------------------------------------------------- アプリを開いている間

function parseSyncEvent(data: string): SyncEvent | null {
  try {
    const e = JSON.parse(data) as SyncEvent;
    return e && e.type === 'changed' && typeof e.spaceVersion === 'number' ? e : null;
  } catch {
    return null;
  }
}

/**
 * アプリを開いている間（どの画面でも）同期を続ける。App で1回だけ使う。
 * 変更の知らせ（WebSocket 1本）が届いたら・つないだとき・定期的・アプリに戻ったとき・電波が戻ったときに確かめる
 */
export function useDeviceSyncRunner(): void {
  const group = useDeviceSync((s) => s.group);
  const gone = useDeviceSync((s) => s.conn === 'gone');
  const ready = useLibrary((s) => s.loaded && !s.loadError);
  const active = !!group && ready;

  const connected = useEventSocket(
    active && !gone && group ? socketUrl(`/api/sync/${encodeURIComponent(group.id)}/ws`) : null,
    group ? ['tabsync', group.token] : undefined,
    parseSyncEvent,
    (e) => {
      // 自分の操作の知らせなど、もう読んだ版なら何もしない
      if (e && e.spaceVersion === S().spaceVersion) return;
      void syncDevices();
    },
  );

  useVisiblePoll(active ? () => void syncDevices() : null, connected ? SOCKET_POLL_MS : POLL_MS, group?.id ?? null, true);

  // 同期をやめた・切り替えたときは、待っている送信を止める
  useEffect(() => {
    if (group) return;
    for (const t of pushTimers.values()) clearTimeout(t);
    pushTimers.clear();
  }, [group]);
}
