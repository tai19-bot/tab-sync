/**
 * この端末で共有した曲の記録（曲ID → 共有リンクと、更新・停止に使う合言葉）。
 * 合言葉はこの端末の中だけに保存する（他の人は共有を更新・停止できない）。
 */
import { create } from 'zustand';
import type { Song } from '../model/types';
import { showToast } from '../state/toast';
import { getKV, setKV } from '../storage/db';
import { createShare, deleteShare, updateShare } from './api';

export interface ShareRecord {
  id: string;
  token: string;
  url: string;
  createdAt: number;
  /** 最後にサーバーへ送った時刻 */
  sharedAt: number;
  /** そのときの曲の updatedAt（これより後に編集していれば「未反映の変更あり」） */
  songUpdatedAt: number;
}

interface SharesState {
  loaded: boolean;
  /** 自分が共有した曲（曲ID → 共有の記録） */
  bySong: Record<string, ShareRecord>;
  /** 共有リンクから自分のアプリに追加した曲（共有ID → 追加した曲のID） */
  imported: Record<string, string>;
}

export const useShares = create<SharesState>(() => ({ loaded: false, bySong: {}, imported: {} }));

const KEY = 'shares';
const IMPORTED_KEY = 'shares-imported';

export async function loadShares(): Promise<void> {
  const [saved, imported] = await Promise.all([
    getKV<Record<string, ShareRecord>>(KEY).catch(() => undefined),
    getKV<Record<string, string>>(IMPORTED_KEY).catch(() => undefined),
  ]);
  useShares.setState({ loaded: true, bySong: saved ?? {}, imported: imported ?? {} });
}

/** 共有リンクから追加した曲を覚えておく（同じリンクをもう一度開いたときに「追加済み」と分かるように） */
export function rememberImport(shareId: string, songId: string): void {
  const imported = { ...useShares.getState().imported, [shareId]: songId };
  useShares.setState({ imported });
  setKV(IMPORTED_KEY, imported).catch(() => {});
}

function persist(bySong: Record<string, ShareRecord>): void {
  useShares.setState({ bySong });
  setKV(KEY, bySong).catch(() => showToast('共有の記録を保存できませんでした'));
}

/** 共有リンクを作る（すでに共有中なら、その内容を最新にする） */
export async function shareSong(song: Song): Promise<ShareRecord> {
  const current = useShares.getState().bySong[song.id];
  const now = Date.now();
  if (current) {
    await updateShare(current.id, current.token, song);
    const rec = { ...current, sharedAt: now, songUpdatedAt: song.updatedAt };
    persist({ ...useShares.getState().bySong, [song.id]: rec });
    return rec;
  }
  const created = await createShare(song);
  const rec: ShareRecord = {
    id: created.id,
    token: created.token,
    url: created.url,
    createdAt: now,
    sharedAt: now,
    songUpdatedAt: song.updatedAt,
  };
  persist({ ...useShares.getState().bySong, [song.id]: rec });
  return rec;
}

/** 共有をやめる（リンクを開いても見られなくなる） */
export async function stopSharing(songId: string): Promise<void> {
  const current = useShares.getState().bySong[songId];
  if (!current) return;
  await deleteShare(current.id, current.token);
  const next = { ...useShares.getState().bySong };
  delete next[songId];
  persist(next);
}
