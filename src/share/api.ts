/**
 * 共有 API（Cloudflare Worker の /api/shares）との通信。
 * 共有した曲だけがサーバー（Cloudflare KV）に置かれ、それ以外の曲は今まで通り端末内だけ。
 */
import type { Song } from '../model/types';

export interface CreatedShare {
  id: string;
  /** 更新・停止に使う合言葉（この端末にだけ保存する） */
  token: string;
  url: string;
}

export interface FetchedShare {
  id: string;
  song: Song;
  createdAt: number;
  updatedAt: number;
}

const TIMEOUT_MS = 15000;

async function call(path: string, init: RequestInit): Promise<Response> {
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

async function failure(res: Response, fallback: string): Promise<Error> {
  try {
    const body = (await res.json()) as { error?: string };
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
    body: JSON.stringify({ song }),
  });
  if (!res.ok) throw await failure(res, '共有リンクを作れませんでした');
  return (await res.json()) as CreatedShare;
}

export async function updateShare(id: string, token: string, song: Song): Promise<{ updatedAt: number }> {
  const res = await call(`/api/shares/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ song }),
  });
  if (!res.ok) throw await failure(res, '共有の内容を更新できませんでした');
  return (await res.json()) as { updatedAt: number };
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

/** 共有リンク（https://…/s/<id>）または id だけ から、id を取り出す */
export function parseShareLink(input: string): string | null {
  const s = input.trim();
  const m = /\/s\/([A-Za-z0-9]{6,32})(?:[/?#]|$)/.exec(s);
  if (m) return m[1];
  return /^[A-Za-z0-9]{6,32}$/.test(s) ? s : null;
}

export function shareUrl(id: string): string {
  return `${location.origin}/s/${id}`;
}
