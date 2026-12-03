/**
 * 固定リンク（完成版の共有）: 作った時点の内容で固定され、あとで曲を直してもリンク先・相手の曲は変わらない。
 * この端末で作った固定リンクの記録（曲ID → リンクと、停止に使う合言葉）。合言葉はこの端末の中だけに保存する。
 */
import { create } from 'zustand';
import type { Song } from '../model/types';
import { showToast } from '../state/toast';
import { getKV, setKV } from '../storage/db';
import { createShare, deleteShare } from './api';

export interface ShareRecord {
  id: string;
  token: string;
  url: string;
  /** この時点の内容で固定されている */
  createdAt: number;
}

interface SharesState {
  loaded: boolean;
  /** 自分が作った固定リンク（曲ID → 新しい順） */
  bySong: Record<string, ShareRecord[]>;
  /** 固定リンクから自分のアプリに追加した曲（共有ID → 追加した曲のID） */
  imported: Record<string, string>;
}

export const useShares = create<SharesState>(() => ({ loaded: false, bySong: {}, imported: {} }));

const KEY = 'shares';
const IMPORTED_KEY = 'shares-imported';

/** 以前の形（曲ごとに1つ）で保存された記録も読めるようにする */
function normalize(saved: Record<string, ShareRecord | ShareRecord[]> | undefined): Record<string, ShareRecord[]> {
  const out: Record<string, ShareRecord[]> = {};
  for (const [songId, v] of Object.entries(saved ?? {})) {
    const list = (Array.isArray(v) ? v : [v]).map(({ id, token, url, createdAt }) => ({ id, token, url, createdAt }));
    if (list.length) out[songId] = list;
  }
  return out;
}

export async function loadShares(): Promise<void> {
  const [saved, imported] = await Promise.all([
    getKV<Record<string, ShareRecord | ShareRecord[]>>(KEY).catch(() => undefined),
    getKV<Record<string, string>>(IMPORTED_KEY).catch(() => undefined),
  ]);
  useShares.setState({ loaded: true, bySong: normalize(saved), imported: imported ?? {} });
}

/** 固定リンクから追加した曲を覚えておく（同じリンクをもう一度開いたときに「追加済み」と分かるように） */
export function rememberImport(shareId: string, songId: string): void {
  const imported = { ...useShares.getState().imported, [shareId]: songId };
  useShares.setState({ imported });
  setKV(IMPORTED_KEY, imported).catch(() => {});
}

function persist(bySong: Record<string, ShareRecord[]>): void {
  useShares.setState({ bySong });
  setKV(KEY, bySong).catch(() => showToast('共有の記録を保存できませんでした'));
}

/** 今の内容で固定リンクを作る（あとで曲を直しても、リンク先は変わらない） */
export async function createSnapshot(song: Song): Promise<ShareRecord> {
  const created = await createShare(song);
  const rec: ShareRecord = { id: created.id, token: created.token, url: created.url, createdAt: Date.now() };
  const cur = useShares.getState().bySong;
  persist({ ...cur, [song.id]: [rec, ...(cur[song.id] ?? [])] });
  return rec;
}

/** 固定リンクを止める（リンクを開いても見られなくなる） */
export async function stopSnapshot(songId: string, shareId: string): Promise<void> {
  const rec = useShares.getState().bySong[songId]?.find((r) => r.id === shareId);
  if (!rec) return;
  await deleteShare(rec.id, rec.token);
  const cur = useShares.getState().bySong;
  const rest = (cur[songId] ?? []).filter((r) => r.id !== shareId);
  const next = { ...cur };
  if (rest.length) next[songId] = rest;
  else delete next[songId];
  persist(next);
}

/** この曲の固定リンクをすべて止める（曲を削除するとき） */
export async function stopAllSnapshots(songId: string): Promise<void> {
  for (const r of [...(useShares.getState().bySong[songId] ?? [])]) await stopSnapshot(songId, r.id);
}
