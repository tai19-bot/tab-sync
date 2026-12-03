/**
 * 「曲の共有」API の本体（入口は worker/index.ts）。
 *
 * 曲は通常は端末内にだけ保存され、共有した曲のスナップショットだけを KV（SHARES）に置く。
 *
 *   POST   /api/shares       { song }  → 201 { id, token, url }
 *   GET    /api/shares/:id             → 200 { id, song, createdAt, updatedAt }
 *   DELETE /api/shares/:id             → 204   （Authorization: Bearer <token>）
 *
 * 固定リンクは作った後で内容を変えられない（PUT などは 405）。変更を反映したいときは連動共有（live.ts）を使う。
 * token（削除用の合言葉）は作成時に一度だけ返し、サーバーには SHA-256 のハッシュだけを保存する。
 * 本文の形はクライアントと共通の src/share/protocol.ts で決めている。
 */
import { normalizeSong, songSchema } from '../src/model/validate';
import type { Song } from '../src/model/types';
import type {
  CreatedShareResponse,
  CreateShareRequest,
  ErrorResponse,
  FetchedShareResponse,
} from '../src/share/protocol';

// ---------------------------------------------------------------------------
// 型（テストで偽物を渡せるよう、使う機能だけの最小の形にしている）

/** KV のうち、ここで使う機能だけ */
export interface ShareStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Workers Rate Limiting API（ratelimits バインディング） */
export interface ShareLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface ApiEnv {
  SHARES: ShareStore;
  /** 無ければ（テスト・ローカル）回数制限をしない */
  SHARE_LIMITER?: ShareLimiter;
}

/** KV に保存する1件分 */
export interface ShareRecord {
  song: Song;
  /** token の SHA-256（16進）。token そのものは保存しない */
  tokenHash: string;
  createdAt: number;
  /** 内容を変えられないので作成日時と同じ（以前は更新できたため、古い共有では違うことがある） */
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// 定数

/** リクエスト本文の上限（バイト） */
export const MAX_BODY_BYTES = 512 * 1024;
/** 共有できる小節数の上限 */
export const MAX_MEASURES = 2000;
export const ID_LENGTH = 12;
const ID_PATTERN = /^[0-9A-Za-z]{12}$/;
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** id がたまたま既存と重なったときに作り直す回数 */
export const MAX_ID_ATTEMPTS = 5;

const SHARE_PATH = /^\/api\/shares\/([^/]+)$/;

// ---------------------------------------------------------------------------
// 小さな部品

const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * JSON の応答。本文の型（src/share/protocol.ts の型）を json<CreatedShareResponse>(…) のように必ず書く
 * （書き忘れると T が never になりコンパイルエラーになる。クライアントとの食い違いを防ぐため）。
 */
export function json<T = never>(status: number, body: NoInfer<T>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...BASE_HEADERS, ...headers },
  });
}

export function errorResponse(status: number, message: string, headers: Record<string, string> = {}): Response {
  return json<ErrorResponse>(status, { error: message }, headers);
}

/** 検証前の本文。T（protocol.ts のリクエストの型）の項目名だけを使い、値はまだ信用しない */
export type Unchecked<T> = { [K in keyof T]?: unknown };

export function noContent(): Response {
  return new Response(null, { status: 204, headers: BASE_HEADERS });
}

/** 処理を途中で打ち切って、そのままエラー応答を返すための例外 */
export class HttpError extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export const shareKey = (id: string): string => `share:${id}`;

export const isShareId = (id: string): boolean => ID_PATTERN.test(id);

/** generateToken で作った形（16進64文字）か */
export const isToken = (token: string): boolean => TOKEN_PATTERN.test(token);

/** 12文字の base62。偏りが出ないよう 248 以上（62 の倍数を超える分）の値は捨てて引き直す */
export function generateShareId(): string {
  let out = '';
  const buf = new Uint8Array(ID_LENGTH * 2);
  while (out.length < ID_LENGTH) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b >= 248) continue;
      out += BASE62[b % 62];
      if (out.length === ID_LENGTH) break;
    }
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

/** 合言葉（固定リンクの削除用 token・連動共有の ownerToken。32バイトの乱数を16進で64文字） */
export function generateToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(new Uint8Array(digest));
}

/** 長さが同じなら、内容に関係なく同じ時間で比べる（ハッシュ同士の比較用） */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Authorization: Bearer <token> の token。無ければ null */
export function bearerToken(request: Request): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('Authorization') ?? '');
  return m ? m[1] : null;
}

/** 上限を超えたら読むのをやめて 413 にする（Content-Length が無い・偽っている場合も実際の長さで止める） */
export async function readBodyText(request: Request, limit = MAX_BODY_BYTES): Promise<string> {
  const tooLarge = () => new HttpError(413, `データが大きすぎます（${Math.floor(limit / 1024)}KBまで）。`);
  const declared = request.headers.get('Content-Length');
  if (declared !== null && Number(declared) > limit) throw tooLarge();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * 本文 { "song": Song } を読み、アプリと同じ規則で検証・正規化した曲を返す。
 * 曲の id は共有の id に置き換える（持ち主の端末内の id を外に出さない）。
 */
export async function readSongBody(request: Request, shareId: string): Promise<Song> {
  return prepareSong(songField(parseJsonBody(await readBodyText(request))), shareId);
}

/** 本文を JSON として読む（読めなければ 400） */
export function parseJsonBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, 'JSONとして読み込めませんでした。');
  }
}

/** 本文 { "song": ... } の song（検証前）。無ければ 400 */
export function songField(body: unknown): unknown {
  if (!body || typeof body !== 'object' || !('song' in body)) {
    throw new HttpError(400, '曲のデータ（song）がありません。');
  }
  return (body as Unchecked<CreateShareRequest>).song;
}

/** 曲を検証し、正規化（古い形式の変換を含む）して、id を共有の id にする */
export function prepareSong(raw: unknown, shareId: string): Song {
  const parsed = songSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `（${issue.path.join('.') || '曲'}: ${issue.message}）` : '';
    throw new HttpError(400, `曲のデータの形が正しくありません${where}`);
  }
  if (parsed.data.measures.length > MAX_MEASURES) {
    throw new HttpError(400, `小節が多すぎます（共有できるのは${MAX_MEASURES}小節までです）。`);
  }
  let song: Song;
  try {
    song = normalizeSong(parsed.data as Song);
  } catch (e) {
    // 新しい版のアプリで作られた曲（FutureSchemaError）など
    throw new HttpError(400, e instanceof Error ? e.message : '曲のデータを読み込めませんでした。');
  }
  return { ...song, id: shareId };
}

async function loadRecord(env: ApiEnv, id: string): Promise<ShareRecord | null> {
  const text = await env.SHARES.get(shareKey(id));
  if (text === null) return null;
  return JSON.parse(text) as ShareRecord;
}

async function saveRecord(env: ApiEnv, id: string, record: ShareRecord): Promise<void> {
  await env.SHARES.put(shareKey(id), JSON.stringify(record));
}

export const notFoundShare = (): HttpError =>
  new HttpError(404, '共有された曲が見つかりません（共有が止められたか、リンクが違います）。');

/** 合言葉を確かめる（401 合言葉なし / 404 共有なし / 403 合言葉違い） */
async function authorize(request: Request, env: ApiEnv, id: string): Promise<void> {
  const token = bearerToken(request);
  if (token === null) {
    throw new HttpError(401, '共有を変更するための合言葉（トークン）がありません。', { 'WWW-Authenticate': 'Bearer' });
  }
  const record = await loadRecord(env, id);
  if (!record) throw notFoundShare();
  const hash = await sha256Hex(token);
  if (!isToken(token) || !timingSafeEqual(hash, record.tokenHash)) {
    throw new HttpError(403, '共有を変更するための合言葉（トークン）が違います。');
  }
}

/** 書き込み系の回数制限（IP ごと）。バインディングが無ければ何もしない */
export async function enforceRateLimit(request: Request, limiter: ShareLimiter | undefined): Promise<void> {
  if (!limiter) return;
  const key = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const { success } = await limiter.limit({ key });
  if (!success) {
    throw new HttpError(429, '短い時間に操作が続いたため、少し待ってからもう一度試してください。', { 'Retry-After': '60' });
  }
}

/** GET 以外は、別のサイト（Origin が違う）からのリクエストを断る */
export function enforceSameOrigin(request: Request, url: URL): void {
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) {
    throw new HttpError(403, '別のサイトからのリクエストは受け付けません。');
  }
}

const shareUrl = (url: URL, id: string): string => `${url.origin}/s/${id}`;

// ---------------------------------------------------------------------------
// 各 API

async function createShare(request: Request, env: ApiEnv, url: URL): Promise<Response> {
  // 先に本文を検証してから id を決める（id は仮のものを入れておき、後で置き換える）
  const prepared = await readSongBody(request, '');
  let id = '';
  for (let i = 0; i < MAX_ID_ATTEMPTS && !id; i++) {
    const candidate = generateShareId();
    if ((await env.SHARES.get(shareKey(candidate))) === null) id = candidate;
  }
  if (!id) throw new HttpError(500, '共有リンクを作れませんでした。もう一度試してください。');
  const token = generateToken();
  const now = Date.now();
  await saveRecord(env, id, {
    song: { ...prepared, id },
    tokenHash: await sha256Hex(token),
    createdAt: now,
    updatedAt: now,
  });
  const link = shareUrl(url, id);
  return json<CreatedShareResponse>(201, { id, token, url: link }, { Location: link });
}

async function getShare(env: ApiEnv, id: string): Promise<Response> {
  const record = await loadRecord(env, id);
  if (!record) throw notFoundShare();
  // tokenHash は返さない
  return json<FetchedShareResponse>(200, {
    id,
    song: record.song,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

async function deleteShare(request: Request, env: ApiEnv, id: string): Promise<Response> {
  await authorize(request, env, id);
  await env.SHARES.delete(shareKey(id));
  return noContent();
}

export function methodNotAllowed(allow: string): HttpError {
  return new HttpError(405, 'この操作（メソッド）には対応していません。', { Allow: allow });
}

/** /api/* の処理。テストからも直接呼ぶ */
export async function handleApi(request: Request, env: ApiEnv): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  try {
    if (url.pathname === '/api/shares') {
      if (method !== 'POST') throw methodNotAllowed('POST');
      enforceSameOrigin(request, url);
      await enforceRateLimit(request, env.SHARE_LIMITER);
      return await createShare(request, env, url);
    }
    const m = SHARE_PATH.exec(url.pathname);
    if (m) {
      const id = m[1];
      // 固定リンクは作った後で変えられないので PUT も 405
      if (method !== 'GET' && method !== 'DELETE') throw methodNotAllowed('GET, DELETE');
      if (method !== 'GET') {
        enforceSameOrigin(request, url);
        await enforceRateLimit(request, env.SHARE_LIMITER);
      }
      if (!isShareId(id)) throw notFoundShare();
      if (method === 'GET') return await getShare(env, id);
      return await deleteShare(request, env, id);
    }
    throw new HttpError(404, 'そのAPIはありません。');
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e.status, e.message, e.headers);
    console.error('share api error', e);
    return errorResponse(500, 'サーバーで問題が起きました。少し待ってからもう一度試してください。');
  }
}

export const isApiPath = (pathname: string): boolean => pathname === '/api' || pathname.startsWith('/api/');
