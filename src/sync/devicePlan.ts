/**
 * 自分の端末どうしの同期: サーバーの目録とこの端末の状態から「何をするか」を決める純粋関数（テスト対象）。
 *
 * データを守るための決まり（ここで決め、deviceSync.ts はこれに従って実行する）:
 * - この端末の曲を消すのは、目録がその曲を「ごみ箱に入れた」（deletedAt あり）とはっきり示し、
 *   しかもこの端末に送っていない変更が無いときだけ。変更があれば送り直して残す（消すより直すほうを優先）
 * - 目録から消えた曲（ほかの端末で同期をやめた・ごみ箱から30日たって消えた）は、同期をやめるだけで曲は残す
 * - 送っていない操作（ごみ箱へ・同期をやめる・戻す）がある曲には触らない（操作を送ってから決め直す）
 */
import { sameSongContent } from '../model/merge';
import type { Song } from '../model/types';
import type { SyncEntry } from '../share/protocol';

/** この端末の、1曲の同期の記録 */
export interface SongSyncState {
  /** 最後にサーバーとそろえた版 */
  version: number;
  syncedAt: number;
}

export interface PlanInput {
  /** サーバーの目録（すべての曲。ごみ箱の曲も含む） */
  entries: readonly SyncEntry[];
  /** この端末で同期している曲（目録を取りに行く前の状態） */
  states: Readonly<Record<string, SongSyncState>>;
  /** この端末にある曲の id */
  localIds: ReadonlySet<string>;
  /** 送っていない変更がある曲（最後にそろえた内容と違う） */
  dirty: ReadonlySet<string>;
  /** 送っていない操作（ごみ箱へ・同期をやめる・戻す）がある曲 */
  busy: ReadonlySet<string>;
}

export type PlanAction =
  /** サーバーの版が進んだ → 取り込む（この端末の変更があれば、まとめてから送る） */
  | { type: 'pull'; songId: string }
  /** この端末の変更を送る */
  | { type: 'push'; songId: string }
  /** ほかの端末で同期を始めた曲 → この端末に同じ id で足す */
  | { type: 'download'; entry: SyncEntry }
  /** 同じ id の曲が、同期していない曲としてこの端末にある → 中身を比べてからつなぐ */
  | { type: 'adopt'; entry: SyncEntry }
  /** ほかの端末でごみ箱へ入れられた（この端末に変更は無い）→ この端末からも消す */
  | { type: 'removeLocal'; songId: string }
  /** ほかの端末でごみ箱へ入れられたが、この端末に送っていない変更がある → 送って戻す（曲は残す） */
  | { type: 'keepEdited'; songId: string }
  /** 同期の記録だけを消す（曲は残す） */
  | { type: 'forget'; songId: string };

export function planIndex({ entries, states, localIds, dirty, busy }: PlanInput): PlanAction[] {
  const actions: PlanAction[] = [];
  const listed = new Set<string>();
  for (const entry of entries) {
    const id = entry.songId;
    listed.add(id);
    if (busy.has(id)) continue;
    const st = states[id];
    const local = localIds.has(id);
    if (entry.deletedAt !== undefined) {
      if (!st) continue; // 同期していない曲（ごみ箱の一覧に出るだけ）
      if (!local) actions.push({ type: 'forget', songId: id });
      else if (dirty.has(id)) actions.push({ type: 'keepEdited', songId: id });
      else actions.push({ type: 'removeLocal', songId: id });
      continue;
    }
    if (!st) {
      actions.push(local ? { type: 'adopt', entry } : { type: 'download', entry });
    } else if (!local) {
      // 記録だけ残って曲が無い（本来は起きない）。消えたままにせず、サーバーの内容を入れ直す
      actions.push({ type: 'download', entry });
    } else if (entry.version !== st.version) {
      actions.push({ type: 'pull', songId: id });
    } else if (dirty.has(id)) {
      actions.push({ type: 'push', songId: id });
    }
  }
  for (const id of Object.keys(states)) {
    if (!listed.has(id) && !busy.has(id)) actions.push({ type: 'forget', songId: id });
  }
  return actions;
}

/**
 * 同期していない同じ id の曲がこの端末にあるとき、どうつなぐか。
 * same = 中身が同じ → そのままつなぐ。
 * keepBoth = 中身が違う（どちらが新しいか分からない）→ サーバーの内容をその id の曲にし、
 *   この端末の内容は別の曲として残す（どちらも消さない・ほかの端末の曲も書き換えない）
 */
export function adoptDecision(local: Song, remote: Song): 'same' | 'keepBoth' {
  return sameSongContent(local, remote) ? 'same' : 'keepBoth';
}

/** ごみ箱の一覧（新しく入れた順） */
export function trashEntries(entries: readonly SyncEntry[] | null): SyncEntry[] {
  return (entries ?? []).filter((e) => e.deletedAt !== undefined).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
}

/** ごみ箱の曲が消えるまでの日数 */
export const TRASH_DAYS = 30;

// ---------------------------------------------------------------- つなぐリンク

/** つなぐリンク（合言葉は # の後ろに置き、サーバーへは送られないようにする） */
export function syncLinkUrl(origin: string, id: string, token: string): string {
  return `${origin}/sync#${id}.${token}`;
}

/** つなぐリンク（…/sync#<id>.<token>）から id と合言葉を取り出す。形が違えば null */
export function parseSyncLink(input: string): { id: string; token: string } | null {
  const m = /\/sync\/?#([A-Za-z0-9]{6,32})\.([A-Za-z0-9_-]{16,256})(?![A-Za-z0-9_.-])/.exec(input.trim());
  return m ? { id: m[1], token: m[2] } : null;
}

/** /sync のページの # の部分（"<id>.<token>"）から取り出す */
export function parseSyncHash(hash: string): { id: string; token: string } | null {
  return parseSyncLink(`/sync${hash.startsWith('#') ? hash : `#${hash}`}`);
}
