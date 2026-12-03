/**
 * 自分の端末どうしの同期: サーバー（/api/sync）との通信。
 * 本文の形は Worker と共通の src/share/protocol.ts（「自分の端末どうしの同期」）で決めている。
 * 作成以外はすべて合言葉（Authorization: Bearer <token>）が要る。
 */
import { call, failure } from '../share/api';
import type {
  CreatedSyncSpaceResponse,
  PushSyncSongRequest,
  SyncHistoryItem,
  SyncHistoryListResponse,
  SyncHistorySongResponse,
  SyncIndexResponse,
  SyncSongConflictResponse,
  SyncSongResponse,
  SyncSongStatus,
} from '../share/protocol';
import type { Song } from '../model/types';

export type { SyncEntry, SyncEvent, SyncHistoryItem, SyncIndexResponse, SyncSongResponse } from '../share/protocol';

/** この端末が入っている同期グループ（合言葉はこの端末の中だけに保存する） */
export interface SyncCredentials {
  id: string;
  token: string;
}

const space = (id: string, rest = '') => `/api/sync/${encodeURIComponent(id)}${rest}`;
const song = (id: string, songId: string, rest = '') => space(id, `/songs/${encodeURIComponent(songId)}${rest}`);
const auth = (g: SyncCredentials): Record<string, string> => ({ Authorization: `Bearer ${g.token}` });

/** 回数制限（429）で待つ時間。Retry-After があればそれに従う */
function retryAfterMs(res: Response): number {
  const s = Number(res.headers.get('Retry-After'));
  return Number.isFinite(s) && s > 0 ? Math.min(s, 300) * 1000 : 30_000;
}

export async function createSpace(): Promise<CreatedSyncSpaceResponse> {
  const res = await call('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!res.ok) throw await failure(res, '同期を始められませんでした');
  return (await res.json()) as CreatedSyncSpaceResponse;
}

/** 目録。同期グループが無い・合言葉が違う（401・404）ときは null */
export async function fetchIndex(g: SyncCredentials, since?: number): Promise<SyncIndexResponse | null> {
  const res = await call(space(g.id, since !== undefined ? `?since=${since}` : ''), { method: 'GET', headers: auth(g) });
  if (res.status === 401 || res.status === 404) return null;
  if (!res.ok) throw await failure(res, '同期の状態を読み込めませんでした');
  return (await res.json()) as SyncIndexResponse;
}

/** 1曲（ごみ箱の曲も読める）。無ければ null */
export async function fetchSong(g: SyncCredentials, songId: string): Promise<SyncSongResponse | null> {
  const res = await call(song(g.id, songId), { method: 'GET', headers: auth(g) });
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, '同期している曲を読み込めませんでした');
  return (await res.json()) as SyncSongResponse;
}

/** 以前の版の一覧（新しい順）。曲が同期されていなければ空 */
export async function fetchHistory(g: SyncCredentials, songId: string): Promise<SyncHistoryItem[]> {
  const res = await call(song(g.id, songId, '/history'), { method: 'GET', headers: auth(g) });
  if (res.status === 404) return [];
  if (!res.ok) throw await failure(res, '以前の版を読み込めませんでした');
  return ((await res.json()) as SyncHistoryListResponse).items;
}

export async function fetchHistorySong(g: SyncCredentials, songId: string, version: number): Promise<SyncHistorySongResponse> {
  const res = await call(song(g.id, songId, `/history/${version}`), { method: 'GET', headers: auth(g) });
  if (!res.ok) throw await failure(res, 'その版を読み込めませんでした');
  return (await res.json()) as SyncHistorySongResponse;
}

export type PutResult =
  | { ok: true; status: SyncSongStatus }
  | { ok: false; reason: 'conflict'; current: SyncSongConflictResponse }
  /** 同期グループかその曲が無い（同期をやめた・ごみ箱から消えた・合言葉が違う） */
  | { ok: false; reason: 'notFound' }
  | { ok: false; reason: 'rateLimited'; retryAfterMs: number };

export async function putSong(g: SyncCredentials, songId: string, s: Song, baseVersion: number): Promise<PutResult> {
  const res = await call(song(g.id, songId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...auth(g) },
    body: JSON.stringify({ song: { ...s, id: songId }, baseVersion } satisfies PushSyncSongRequest),
  });
  if (res.ok) return { ok: true, status: (await res.json()) as SyncSongStatus };
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as SyncSongConflictResponse | null;
    if (body && body.song && typeof body.version === 'number') return { ok: false, reason: 'conflict', current: body };
    throw new Error('同期の応答が読み取れませんでした');
  }
  if (res.status === 401 || res.status === 404) return { ok: false, reason: 'notFound' };
  if (res.status === 429) return { ok: false, reason: 'rateLimited', retryAfterMs: retryAfterMs(res) };
  throw await failure(res, '変更を送れませんでした');
}

export type RemoveMode = 'trash' | 'unlink';

/** ごみ箱へ入れる・同期をやめる。その曲がもう無い（404）なら false */
export async function removeSong(g: SyncCredentials, songId: string, mode: RemoveMode): Promise<boolean> {
  const res = await call(song(g.id, songId, `?mode=${mode}`), { method: 'DELETE', headers: auth(g) });
  if (res.status === 404) return false;
  if (!res.ok) throw await failure(res, mode === 'trash' ? 'ごみ箱へ入れられませんでした' : '同期をやめられませんでした');
  return true;
}

/** ごみ箱から戻す。その曲がもう無い（30日たって消えた）なら null */
export async function restoreSong(g: SyncCredentials, songId: string): Promise<SyncSongStatus | null> {
  const res = await call(song(g.id, songId, '/restore'), { method: 'POST', headers: auth(g) });
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, 'ごみ箱から戻せませんでした');
  return (await res.json()) as SyncSongStatus;
}
