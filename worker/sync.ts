/**
 * 「自分の端末どうしの同期」API の入口側（入口は worker/index.ts、同期グループ1つごとの処理は worker/syncSpace.ts の Durable Object）。
 *
 * 同期グループ1つ = 合言葉（token）を知っている端末どうしで、選んだ曲を同じに保つ場所。
 * 経路と本文の形はクライアントと共通の src/share/protocol.ts（「自分の端末どうしの同期」）で決めている:
 *
 *   POST   /api/sync                                   → 201 { id, token }
 *   GET    /api/sync/:id?since=<版>                    → 200 { spaceVersion, entries? }
 *   GET    /api/sync/:id/songs/:songId                 → 200 { ...SyncEntry, song }
 *   PUT    /api/sync/:id/songs/:songId  { song, baseVersion } → 200 SyncSongStatus / 409 SyncSongConflictResponse
 *   DELETE /api/sync/:id/songs/:songId?mode=trash|unlink → 200 { spaceVersion }
 *   POST   /api/sync/:id/songs/:songId/restore         → 200 SyncSongStatus
 *   GET    /api/sync/:id/songs/:songId/history         → 200 SyncHistoryListResponse
 *   GET    /api/sync/:id/songs/:songId/history/:版     → 200 SyncHistorySongResponse
 *   GET    /api/sync/:id/ws（WebSocket）               → 101。目録が変わるたびに SyncEvent を送る
 *
 * 合言葉は作成時に一度だけ返し、サーバーには SHA-256 だけを保存する。作成以外はすべて合言葉が要る:
 *   - HTTP: Authorization: Bearer <token>
 *   - WebSocket: Sec-WebSocket-Protocol: tabsync, <token>（ブラウザの WebSocket は Authorization を送れないため）
 * 合言葉が無ければ（グループの有無を見る前に）401。合言葉が違うときは、グループが無いときと同じ 404 にする
 * （合言葉違いとグループ無しを外から見分けられないように。比べるのはハッシュ同士で timingSafeEqual）。
 *
 * 確認の順番は live.ts と同じ考え方: メソッド → Origin（GET 以外と WebSocket）→ 回数制限（書き込みだけ）
 * → 合言葉（無ければ 401）→ id の形 → グループの有無・合言葉の一致（404）→ 本文（413 / 400）。
 * 合言葉のハッシュ計算と本文の読み取りはここで済ませ、Durable Object には結果だけを渡す。
 */
import type { CreatedSyncSpaceResponse } from '../src/share/protocol';
import { readLiveBody } from './live';
import type { DurableObjectNamespace } from './liveShare';
import {
  type ShareLimiter,
  bearerToken,
  enforceRateLimit,
  enforceSameOrigin,
  errorResponse,
  generateShareId,
  generateToken,
  HttpError,
  isShareId,
  isToken,
  json,
  MAX_ID_ATTEMPTS,
  methodNotAllowed,
  sha256Hex,
} from './share';
import { type SyncCommand, notFoundSong, notFoundSpace, SYNC_WS_PROTOCOL, TOKEN_HASH_HEADER } from './syncSpace';

/** wrangler.jsonc の durable_objects（SYNC）/ ratelimits（SYNC_LIMITER） */
export interface SyncEnv {
  SYNC: DurableObjectNamespace;
  /** 無ければ（テスト・ローカル）回数制限をしない */
  SYNC_LIMITER?: ShareLimiter;
}

const SYNC_ROOT = '/api/sync';
/** /api/sync/:id */
const SPACE_PATH = /^\/api\/sync\/([^/]+)$/;
/** /api/sync/:id/ws */
const WS_PATH = /^\/api\/sync\/([^/]+)\/ws$/;
/** /api/sync/:id/songs/:songId、/api/sync/:id/songs/:songId/restore */
const SONG_PATH = /^\/api\/sync\/([^/]+)\/songs\/([^/]+)(\/restore)?$/;
/** /api/sync/:id/songs/:songId/history、…/history/:版 */
const HISTORY_PATH = /^\/api\/sync\/([^/]+)\/songs\/([^/]+)\/history(?:\/([^/]+))?$/;
/** 曲の id（端末で作る UUID。念のため少し広めに受け付ける） */
const SONG_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const VERSION_PATTERN = /^[1-9][0-9]{0,14}$/;
const INTERNAL_ORIGIN = 'https://sync-space.internal';

export const isSyncPath = (pathname: string): boolean => pathname === SYNC_ROOT || pathname.startsWith(`${SYNC_ROOT}/`);

export const isSongId = (songId: string): boolean => SONG_ID_PATTERN.test(songId);

const parseVersion = (text: string | null): number | null =>
  text !== null && VERSION_PATTERN.test(text) ? Number(text) : null;

/** その同期グループの Durable Object に指示を送る（応答はそのまま返せる形） */
function callSpace(env: SyncEnv, id: string, command: SyncCommand): Promise<Response> {
  const stub = env.SYNC.get(env.SYNC.idFromName(id));
  return stub.fetch(
    new Request(`${INTERNAL_ORIGIN}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    }),
  );
}

const missingToken = (): HttpError =>
  new HttpError(401, '同期のための合言葉（トークン）がありません。', { 'WWW-Authenticate': 'Bearer' });

/** 合言葉の SHA-256。形の違う合言葉は ''（どのハッシュとも一致しない） */
async function hashToken(token: string): Promise<string> {
  return isToken(token) ? sha256Hex(token) : '';
}

/** Authorization: Bearer の合言葉のハッシュ。無ければ（グループの有無を見る前に）401 */
async function requireTokenHash(request: Request): Promise<string> {
  const token = bearerToken(request);
  if (token === null) throw missingToken();
  return hashToken(token);
}

/** Sec-WebSocket-Protocol: tabsync, <token> の token。tabsync が無い・合言葉が無ければ null */
export function websocketToken(request: Request): string | null {
  const parts = (request.headers.get('Sec-WebSocket-Protocol') ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p !== '');
  if (!parts.includes(SYNC_WS_PROTOCOL)) return null;
  return parts.find((p) => p !== SYNC_WS_PROTOCOL) ?? null;
}

async function createSpace(env: SyncEnv): Promise<Response> {
  const token = generateToken();
  const tokenHash = await sha256Hex(token);
  for (let i = 0; i < MAX_ID_ATTEMPTS; i++) {
    const id = generateShareId();
    const res = await callSpace(env, id, { op: 'init', id, tokenHash });
    // 409 = その id の同期グループが既にある → 別の id で作り直す
    if (res.status === 409) continue;
    if (res.status !== 201) return res;
    return json<CreatedSyncSpaceResponse>(201, { id, token });
  }
  throw new HttpError(500, '同期グループを作れませんでした。もう一度試してください。');
}

/** WebSocket の接続要求を Durable Object に渡す（合言葉そのものは渡さず、ハッシュだけを内部のヘッダーで渡す） */
async function connectSocket(request: Request, env: SyncEnv, id: string): Promise<Response> {
  const token = websocketToken(request);
  if (token === null) throw missingToken();
  if (!isShareId(id)) throw notFoundSpace();
  const headers = new Headers(request.headers);
  headers.delete('Authorization');
  headers.set('Sec-WebSocket-Protocol', SYNC_WS_PROTOCOL);
  // 外から同じ名前のヘッダーが来ていても、ここで必ず上書きする
  headers.set(TOKEN_HASH_HEADER, await hashToken(token));
  const stub = env.SYNC.get(env.SYNC.idFromName(id));
  return stub.fetch(new Request(`${INTERNAL_ORIGIN}/ws`, { method: 'GET', headers }));
}

/** /api/sync と /api/sync/* の処理。テストからも直接呼ぶ */
export async function handleSync(request: Request, env: SyncEnv): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  try {
    if (url.pathname === SYNC_ROOT) {
      if (method !== 'POST') throw methodNotAllowed('POST');
      enforceSameOrigin(request, url);
      await enforceRateLimit(request, env.SYNC_LIMITER);
      return await createSpace(env);
    }

    const ws = WS_PATH.exec(url.pathname);
    if (ws) {
      // 即時反映の WebSocket（読むだけなので回数制限は見ない。別のサイトからは断る）
      if (method !== 'GET') throw methodNotAllowed('GET');
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        throw new HttpError(426, 'WebSocket でつないでください。', { Upgrade: 'websocket' });
      }
      enforceSameOrigin(request, url);
      return await connectSocket(request, env, ws[1]);
    }

    const space = SPACE_PATH.exec(url.pathname);
    if (space) {
      // 目録（読むだけなので Origin・回数制限は見ない）
      if (method !== 'GET') throw methodNotAllowed('GET');
      const tokenHash = await requireTokenHash(request);
      if (!isShareId(space[1])) throw notFoundSpace();
      return await callSpace(env, space[1], { op: 'index', tokenHash, since: parseVersion(url.searchParams.get('since')) });
    }

    const hist = HISTORY_PATH.exec(url.pathname);
    if (hist) {
      // 以前の版（読むだけなので Origin・回数制限は見ない）
      if (method !== 'GET') throw methodNotAllowed('GET');
      const tokenHash = await requireTokenHash(request);
      const [, hid, hSongId, versionText] = hist;
      if (!isShareId(hid)) throw notFoundSpace();
      if (!isSongId(hSongId)) throw notFoundSong();
      if (versionText === undefined) return await callSpace(env, hid, { op: 'history', tokenHash, songId: hSongId });
      return await callSpace(env, hid, { op: 'historyItem', tokenHash, songId: hSongId, version: parseVersion(versionText) });
    }

    const song = SONG_PATH.exec(url.pathname);
    if (!song) throw new HttpError(404, 'そのAPIはありません。');
    const [, id, songId, restore] = song;

    if (restore) {
      if (method !== 'POST') throw methodNotAllowed('POST');
    } else if (method !== 'GET' && method !== 'PUT' && method !== 'DELETE') {
      throw methodNotAllowed('GET, PUT, DELETE');
    }
    if (method !== 'GET') {
      enforceSameOrigin(request, url);
      await enforceRateLimit(request, env.SYNC_LIMITER);
    }
    const tokenHash = await requireTokenHash(request);
    if (!isShareId(id)) throw notFoundSpace();
    // 曲の id の形が違えば Durable Object に聞かずに「その曲は無い」（グループの有無・合言葉に関係なく同じ応答）
    if (!isSongId(songId)) throw notFoundSong();
    if (restore) return await callSpace(env, id, { op: 'restore', tokenHash, songId });
    switch (method) {
      case 'GET':
        return await callSpace(env, id, { op: 'getSong', tokenHash, songId });
      case 'PUT':
        return await callSpace(env, id, { op: 'put', tokenHash, songId, body: await readLiveBody(request) });
      default:
        return await callSpace(env, id, { op: 'delete', tokenHash, songId, mode: url.searchParams.get('mode') });
    }
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e.status, e.message, e.headers);
    console.error('sync api error', e);
    return errorResponse(500, 'サーバーで問題が起きました。少し待ってからもう一度試してください。');
  }
}
