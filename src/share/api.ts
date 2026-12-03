/**
 * 共有 API（Cloudflare Worker の /api/shares と /api/live）との通信。
 * 共有した曲だけがサーバー（Cloudflare KV / Durable Object）に置かれ、それ以外の曲は今まで通り端末内だけ。
 * 本文の形は Worker と共通の src/share/protocol.ts で決めている。
 */
import type { Song } from '../model/types';
import type {
  Access,
  CreatedLiveResponse,
  CreatedShareResponse,
  CreateLiveRequest,
  CreateShareRequest,
  ErrorResponse,
  FetchedShareResponse,
  HistoryItem,
  HistoryListResponse,
  HistorySongResponse,
  LiveConflictResponse,
  LiveStateResponse,
  PatchLiveRequest,
  PushLiveRequest,
} from './protocol';

export type { Access, HistoryItem };

/** 固定リンクを作った結果（token は共有をやめるときに使う。この端末にだけ保存する） */
export type CreatedShare = CreatedShareResponse;

export type FetchedShare = FetchedShareResponse;

const TIMEOUT_MS = 15000;

export async function call(path: string, init: RequestInit): Promise<Response> {
  if (!navigator.onLine) throw new Error('インターネットに接続していません。電波のある場所でもう一度試してください。');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(path, { ...init, signal: ctrl.signal, cache: 'no-store' });
  } catch {
    throw new Error('サーバーに接続できませんでした。通信状況を確認して、もう一度試してください。');
  } finally {
    clearTimeout(timer);
  }
}

export async function failure(res: Response, fallback: string): Promise<Error> {
  try {
    const body = (await res.json()) as Partial<ErrorResponse>;
    if (body.error) return new Error(body.error);
  } catch {
    /* JSON でない */
  }
  if (res.status === 404) return new Error('共有された曲が見つかりません（共有が止められたか、リンクが違います）。');
  if (res.status === 429) return new Error('短い時間に操作が続いたため、少し待ってからもう一度試してください。');
  return new Error(`${fallback}（${res.status}）`);
}

export async function createShare(song: Song): Promise<CreatedShare> {
  const res = await call('/api/shares', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ song } satisfies CreateShareRequest),
  });
  if (!res.ok) throw await failure(res, '共有リンクを作れませんでした');
  return (await res.json()) as CreatedShare;
}

export async function deleteShare(id: string, token: string): Promise<void> {
  const res = await call(`/api/shares/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  // すでに無い（404）なら、止めたのと同じ
  if (!res.ok && res.status !== 404) throw await failure(res, '共有をやめられませんでした');
}

export async function fetchShare(id: string): Promise<FetchedShare> {
  const res = await call(`/api/shares/${encodeURIComponent(id)}`, { method: 'GET' });
  if (!res.ok) throw await failure(res, '共有された曲を読み込めませんでした');
  return (await res.json()) as FetchedShare;
}

export type ShareKind = 'snapshot' | 'live';

/**
 * 共有リンクから種類と id を取り出す。
 * - https://…/s/<id> = 固定リンク（完成版）
 * - https://…/l/<id> = 連動リンク
 */
export function parseShareLink(input: string): { kind: ShareKind; id: string } | null {
  const m = /\/(s|l)\/([A-Za-z0-9]{6,32})(?:[/?#]|$)/.exec(input.trim());
  if (!m) return null;
  return { kind: m[1] === 'l' ? 'live' : 'snapshot', id: m[2] };
}

// ---------------------------------------------------------------- 連動リンク（/api/live）

/** 連動共有の今の状態。song は since と同じ版のとき（と PUT・PATCH の応答）は省かれる */
export type LiveState = LiveStateResponse;

export type CreatedLive = CreatedLiveResponse;

const live = (id: string, rest = '') => `/api/live/${encodeURIComponent(id)}${rest}`;
const bearer = (token?: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

export async function createLive(song: Song, access: Access): Promise<CreatedLive> {
  const res = await call('/api/live', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ song, access } satisfies CreateLiveRequest),
  });
  if (!res.ok) throw await failure(res, '連動リンクを作れませんでした');
  return (await res.json()) as CreatedLive;
}

/** 共有が無い（止められた）ときは null */
export async function fetchLive(id: string, since?: number): Promise<LiveState | null> {
  const res = await call(live(id, since !== undefined ? `?since=${since}` : ''), { method: 'GET' });
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, '共有された曲を読み込めませんでした');
  return (await res.json()) as LiveState;
}

export type PushResult =
  | { ok: true; state: LiveState }
  | { ok: false; reason: 'conflict'; state: LiveState }
  | { ok: false; reason: 'forbidden'; message: string }
  | { ok: false; reason: 'gone' };

export async function pushLive(id: string, song: Song, baseVersion: number, token?: string): Promise<PushResult> {
  const res = await call(live(id), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...bearer(token) },
    body: JSON.stringify({ song, baseVersion } satisfies PushLiveRequest),
  });
  if (res.ok) return { ok: true, state: (await res.json()) as LiveState };
  if (res.status === 409) return { ok: false, reason: 'conflict', state: (await res.json()) as LiveConflictResponse };
  if (res.status === 404) return { ok: false, reason: 'gone' };
  if (res.status === 403) return { ok: false, reason: 'forbidden', message: (await failure(res, '編集できません')).message };
  throw await failure(res, '変更を送れませんでした');
}

export async function setLiveAccess(id: string, token: string, access: Access): Promise<LiveState> {
  const res = await call(live(id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...bearer(token) },
    body: JSON.stringify({ access } satisfies PatchLiveRequest),
  });
  if (!res.ok) throw await failure(res, '権限を変えられませんでした');
  return (await res.json()) as LiveState;
}

export async function deleteLive(id: string, token: string): Promise<void> {
  const res = await call(live(id), { method: 'DELETE', headers: bearer(token) });
  if (!res.ok && res.status !== 404) throw await failure(res, '連動共有をやめられませんでした');
}

export async function fetchHistory(id: string, token: string): Promise<HistoryItem[]> {
  const res = await call(live(id, '/history'), { method: 'GET', headers: bearer(token) });
  if (!res.ok) throw await failure(res, '以前の版を読み込めませんでした');
  return ((await res.json()) as HistoryListResponse).items;
}

export async function fetchHistorySong(id: string, token: string, version: number): Promise<Song> {
  const res = await call(live(id, `/history/${version}`), { method: 'GET', headers: bearer(token) });
  if (!res.ok) throw await failure(res, '以前の版を読み込めませんでした');
  return ((await res.json()) as HistorySongResponse).song;
}
