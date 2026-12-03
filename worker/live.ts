/**
 * 「連動共有」API の入口側（入口は worker/index.ts、共有1件ごとの処理は worker/liveShare.ts の Durable Object）。
 *
 * スナップショット共有（share.ts、/api/shares）と違い、共有した後の変更もリンク先に反映される。
 * 1件 = 今の曲 + 版（version）+ リンクを知っている人の権限（access）+ 持ち主の合言葉のハッシュ + 以前の版。
 *
 *   POST   /api/live                 { song, access }       → 201 { id, ownerToken, url, version, access, updatedAt }
 *   GET    /api/live/:id?since=<版>                         → 200 { id, version, access, updatedAt, song }
 *                                                              （since が今の版と同じなら song を省く）
 *   PUT    /api/live/:id             { song, baseVersion }  → 200 { id, version, access, updatedAt }
 *                                                              409 { error, id, version, access, updatedAt, song }（先に更新された）
 *   PATCH  /api/live/:id             { access }             → 200 { id, version, access, updatedAt }   … 持ち主だけ
 *   DELETE /api/live/:id                                    → 204                                      … 持ち主だけ
 *   GET    /api/live/:id/history                            → 200 { items: [{ version, savedAt, by }] } … 持ち主だけ
 *   GET    /api/live/:id/history/:version                   → 200 { version, savedAt, by, song }        … 持ち主だけ
 *   GET    /api/live/:id/ws（WebSocket）                    → 101。曲・権限が変わるたびに LiveEvent を送る（即時反映）
 *
 * 持ち主 = 作成時に一度だけ返す ownerToken を Authorization: Bearer で送る人（サーバーには SHA-256 だけを保存）。
 * access が 'edit' なら、リンクを知っている人は合言葉なしで PUT できる（「リンクを知っている全員が編集可」）。
 *
 * 確認の順番は share.ts と同じ: メソッド → Origin → 回数制限 → 共有の有無 → 合言葉 → 本文。
 * 合言葉のハッシュ計算と本文の読み取りはここで済ませ、Durable Object には結果だけを渡す。
 * 本文の形はクライアントと共通の src/share/protocol.ts で決めている。
 */
import type { CreatedLiveResponse, CreateLiveRequest } from '../src/share/protocol';
import {
  type ShareLimiter,
  type Unchecked,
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
  notFoundShare,
  parseJsonBody,
  prepareSong,
  readBodyText,
  sha256Hex,
  songField,
} from './share';
import {
  type DurableObjectNamespace,
  type LiveBody,
  type LiveCommand,
  type LiveState,
  type TokenHash,
  readAccess,
} from './liveShare';

/** wrangler.jsonc の durable_objects（LIVE）/ ratelimits（LIVE_LIMITER） */
export interface LiveEnv {
  LIVE: DurableObjectNamespace;
  /** 無ければ（テスト・ローカル）回数制限をしない */
  LIVE_LIMITER?: ShareLimiter;
}

const LIVE_ROOT = '/api/live';
/** /api/live/:id、/api/live/:id/history、/api/live/:id/history/:version */
const LIVE_PATH = /^\/api\/live\/([^/]+)(?:\/(history)(?:\/([^/]+))?)?$/;
/** /api/live/:id/ws */
const WS_PATH = /^\/api\/live\/([^/]+)\/ws$/;
const VERSION_PATTERN = /^[1-9][0-9]{0,14}$/;

export const isLivePath = (pathname: string): boolean => pathname === LIVE_ROOT || pathname.startsWith(`${LIVE_ROOT}/`);

const liveUrl = (url: URL, id: string): string => `${url.origin}/l/${id}`;

const parseVersion = (text: string | null): number | null =>
  text !== null && VERSION_PATTERN.test(text) ? Number(text) : null;

/** その共有の Durable Object に指示を送る（応答はそのまま返せる形） */
function callLive(env: LiveEnv, id: string, command: LiveCommand): Promise<Response> {
  const stub = env.LIVE.get(env.LIVE.idFromName(id));
  return stub.fetch(
    new Request('https://live-share.internal/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    }),
  );
}

/** 合言葉の SHA-256。合言葉なしは null、形の違う合言葉は ''（どのハッシュとも一致しない） */
async function tokenHashOf(request: Request): Promise<TokenHash> {
  const token = bearerToken(request);
  if (token === null) return null;
  return isToken(token) ? sha256Hex(token) : '';
}

/** 持ち主だけの操作。合言葉が無ければ（共有の有無を見る前に）401 */
async function ownerTokenHash(request: Request, purpose: string): Promise<string> {
  const hash = await tokenHashOf(request);
  if (hash === null) {
    throw new HttpError(401, `${purpose}ための合言葉（トークン）がありません。`, { 'WWW-Authenticate': 'Bearer' });
  }
  return hash;
}

/**
 * 本文を読む。大きすぎるときは、共有の有無・合言葉を確かめた後で 413 にするため、ここでは投げない
 * （同期の API（sync.ts）でも使う）
 */
export async function readLiveBody(request: Request): Promise<LiveBody> {
  try {
    return { text: await readBodyText(request) };
  } catch (e) {
    if (e instanceof HttpError && e.status === 413) return { tooLarge: e.message };
    throw e;
  }
}

async function createLive(request: Request, env: LiveEnv, url: URL): Promise<Response> {
  // 先に本文を検証してから id を決める（曲の id は仮のものを入れておき、後で置き換える）
  const body = parseJsonBody(await readBodyText(request));
  const prepared = prepareSong(songField(body), '');
  const rawAccess = (body as Unchecked<CreateLiveRequest>).access;
  const access = rawAccess === undefined ? 'view' : readAccess(body);
  const ownerToken = generateToken();
  const ownerTokenHash = await sha256Hex(ownerToken);
  for (let i = 0; i < MAX_ID_ATTEMPTS; i++) {
    const id = generateShareId();
    const res = await callLive(env, id, { op: 'init', id, song: { ...prepared, id }, access, ownerTokenHash });
    // 409 = その id の共有が既にある → 別の id で作り直す
    if (res.status === 409) continue;
    if (res.status !== 201) return res;
    const state = (await res.json()) as LiveState;
    const link = liveUrl(url, id);
    return json<CreatedLiveResponse>(
      201,
      { id, ownerToken, url: link, version: state.version, access: state.access, updatedAt: state.updatedAt },
      { Location: link },
    );
  }
  throw new HttpError(500, '共有リンクを作れませんでした。もう一度試してください。');
}

const CHANGE = '共有を変更する';
const SEE_HISTORY = '以前の版を見る';

/** /api/live と /api/live/* の処理。テストからも直接呼ぶ */
export async function handleLive(request: Request, env: LiveEnv): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  try {
    if (url.pathname === LIVE_ROOT) {
      if (method !== 'POST') throw methodNotAllowed('POST');
      enforceSameOrigin(request, url);
      await enforceRateLimit(request, env.LIVE_LIMITER);
      return await createLive(request, env, url);
    }
    const ws = WS_PATH.exec(url.pathname);
    if (ws) {
      // 即時反映の WebSocket（読むだけなので回数制限は見ない。別のサイトからは断る）
      if (method !== 'GET') throw methodNotAllowed('GET');
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        throw new HttpError(426, 'WebSocket でつないでください。', { Upgrade: 'websocket' });
      }
      enforceSameOrigin(request, url);
      if (!isShareId(ws[1])) throw notFoundShare();
      const stub = env.LIVE.get(env.LIVE.idFromName(ws[1]));
      return await stub.fetch(new Request('https://live-share.internal/ws', request));
    }
    const m = LIVE_PATH.exec(url.pathname);
    if (!m) throw new HttpError(404, 'そのAPIはありません。');
    const [, id, history, versionText] = m;

    if (history) {
      // 以前の版（読むだけなので Origin・回数制限は見ない）
      if (method !== 'GET') throw methodNotAllowed('GET');
      if (!isShareId(id)) throw notFoundShare();
      const tokenHash = await ownerTokenHash(request, SEE_HISTORY);
      if (versionText === undefined) return await callLive(env, id, { op: 'history', tokenHash });
      return await callLive(env, id, { op: 'historyItem', tokenHash, version: parseVersion(versionText) });
    }

    if (method !== 'GET' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') {
      throw methodNotAllowed('GET, PUT, PATCH, DELETE');
    }
    if (method !== 'GET') {
      enforceSameOrigin(request, url);
      await enforceRateLimit(request, env.LIVE_LIMITER);
    }
    if (!isShareId(id)) throw notFoundShare();
    switch (method) {
      case 'GET':
        return await callLive(env, id, { op: 'get', since: parseVersion(url.searchParams.get('since')) });
      case 'PUT': {
        const tokenHash = await tokenHashOf(request);
        return await callLive(env, id, { op: 'put', tokenHash, body: await readLiveBody(request) });
      }
      case 'PATCH': {
        const tokenHash = await ownerTokenHash(request, CHANGE);
        return await callLive(env, id, { op: 'patch', tokenHash, body: await readLiveBody(request) });
      }
      default:
        return await callLive(env, id, { op: 'delete', tokenHash: await ownerTokenHash(request, CHANGE) });
    }
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e.status, e.message, e.headers);
    console.error('live api error', e);
    return errorResponse(500, 'サーバーで問題が起きました。少し待ってからもう一度試してください。');
  }
}
