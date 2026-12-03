/**
 * 「連動共有」1件分を持つ Durable Object（クラス LiveShare、バインディング LIVE）。
 *
 * 共有の id ごとに1つ（env.LIVE.idFromName(id)）。その共有への読み書きはすべてここを通るので、
 * 版（version）の比較と更新が混ざらない（同じ版をもとにした更新が2つ来たら、後の方は 409 になる）。
 *
 * HTTP の経路・Origin・回数制限・合言葉のハッシュ計算・本文の読み取りは Worker 側（worker/live.ts）で済ませ、
 * ここには「何をするか」（LiveCommand）だけを JSON で送ってもらう。外から直接は呼べない。
 *
 * 保存の形（Durable Object のストレージ。無料プランなので SQLite 版）:
 *   meta        … LiveMeta（版・権限・持ち主の合言葉の SHA-256・過去の版の一覧）
 *   song:<版>   … その版の曲。今の版と、過去の版（新しい方から MAX_HISTORY 件）だけを残す
 *
 * テストでは Map を使った偽のストレージで LiveShareCore を動かす（LiveShare はその薄い包み）。
 */
import type { Song } from '../src/model/types';
import type {
  Access,
  Editor,
  ErrorResponse,
  HistoryItem,
  HistoryListResponse,
  HistorySongResponse,
  LiveConflictResponse,
  LiveEvent,
  LiveStateResponse,
  LiveStatus,
  PatchLiveRequest,
  PushLiveRequest,
} from '../src/share/protocol';
import {
  type Unchecked,
  errorResponse,
  HttpError,
  json,
  noContent,
  notFoundShare,
  parseJsonBody,
  prepareSong,
  songField,
  timingSafeEqual,
} from './share';

// ---------------------------------------------------------------------------
// Durable Object の型（@cloudflare/workers-types は使わず、使う機能だけを書いている）

/** Durable Object のストレージ（KV 形式の API）のうち、ここで使う機能だけ */
export interface LiveStorage {
  get<T>(key: string): Promise<T | undefined>;
  /** 複数のキーをまとめて書く（まとめて成功するか、まとめて失敗する） */
  put(entries: Record<string, unknown>): Promise<void>;
  /** 複数のキーを消す。消えた数を返す */
  delete(keys: string[]): Promise<number>;
  /** この Durable Object のデータをすべて消す */
  deleteAll(): Promise<void>;
}

/**
 * WebSocket（Hibernation API）。本番の Durable Object にはあり、テストの偽物には無いこともある。
 * つないでいる間 Durable Object を起こしておかずに済む（無料プランでも使える）
 */
export interface HibernatableSockets {
  acceptWebSocket(ws: WebSocket): void;
  getWebSockets(): WebSocket[];
  setWebSocketAutoResponse?(pair: unknown): void;
}

export interface DurableObjectState extends Partial<HibernatableSockets> {
  readonly storage: LiveStorage;
}

/** Workers の実行環境にだけある型（lib に無いので、使う分だけ書く） */
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } };
declare const WebSocketRequestResponsePair: { new (request: string, response: string): unknown } | undefined;

/** 1つの共有に同時につなげる数（開きっぱなしの画面が多すぎるとき） */
export const MAX_SOCKETS = 100;

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

/** wrangler.jsonc の durable_objects.bindings（LIVE） */
export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

// ---------------------------------------------------------------------------
// データの形（API の本文の形は src/share/protocol.ts。ここではその名前を Worker 側の呼び名で使う）

/** リンクを知っている人ができること: view = 見るだけ、edit = 編集もできる */
export type LiveAccess = Access;
/** その版を保存した人: owner = 共有を作った人（合言葉あり）、editor = リンクから編集した人 */
export type LiveEditor = Editor;

export const isLiveAccess = (v: unknown): v is LiveAccess => v === 'view' || v === 'edit';

/** 残す過去の版の数（これより古い版は消す） */
export const MAX_HISTORY = 30;

/** 過去の版1つ分（meta.history にそのまま保存し、GET …/history でもこの形で返す） */
export type LiveHistoryEntry = HistoryItem;

export interface LiveMeta {
  id: string;
  version: number;
  access: LiveAccess;
  /** 持ち主の合言葉（ownerToken）の SHA-256（16進）。合言葉そのものは保存しない */
  ownerTokenHash: string;
  createdAt: number;
  /** 今の版を保存した日時 */
  updatedAt: number;
  /** 今の版を保存した人 */
  updatedBy: LiveEditor;
  /** 過去の版（新しい順、最大 MAX_HISTORY 件）。曲そのものは song:<版> に置く */
  history: LiveHistoryEntry[];
}

/** 共有の今の状態（曲を除く）。API の応答に使う */
export type LiveState = LiveStatus;

/**
 * 本文。上限を超えていたら tooLarge にエラー文を入れる
 * （share.ts と同じく、共有の有無・合言葉を確かめた後で 413 にするため）
 */
export type LiveBody = { text: string } | { tooLarge: string };

/**
 * 合言葉（Authorization: Bearer）の SHA-256。
 * null = 合言葉なし、'' = 形の違う合言葉（どのハッシュとも一致しない）
 */
export type TokenHash = string | null;

/** Worker（worker/live.ts）から Durable Object への指示 */
export type LiveCommand =
  | { op: 'init'; id: string; song: Song; access: LiveAccess; ownerTokenHash: string }
  | { op: 'get'; since: number | null }
  | { op: 'put'; tokenHash: TokenHash; body: LiveBody }
  | { op: 'patch'; tokenHash: string; body: LiveBody }
  | { op: 'delete'; tokenHash: string }
  | { op: 'history'; tokenHash: string }
  | { op: 'historyItem'; tokenHash: string; version: number | null };

/** Durable Object が返す本文（そのまま API の応答の本文になる） */
export type LiveResponseBody =
  | LiveStatus
  | LiveStateResponse
  | LiveConflictResponse
  | HistoryListResponse
  | HistorySongResponse
  | ErrorResponse;

export interface LiveResult<T extends LiveResponseBody = LiveResponseBody> {
  status: number;
  /** status が 204 のときは無し */
  body?: T;
}

// ---------------------------------------------------------------------------
// 本体

const META_KEY = 'meta';
const songKey = (version: number): string => `song:${version}`;

const stateOf = (meta: LiveMeta): LiveState => ({
  id: meta.id,
  version: meta.version,
  access: meta.access,
  updatedAt: meta.updatedAt,
});

const isOwner = (meta: LiveMeta, tokenHash: TokenHash): boolean =>
  tokenHash !== null && timingSafeEqual(tokenHash, meta.ownerTokenHash);

/** 持ち主だけができる操作。合言葉なしは Worker 側で 401 にしてあるので、ここでは違うときの 403 だけ */
function requireOwner(meta: LiveMeta, tokenHash: string, purpose: string): void {
  if (!isOwner(meta, tokenHash)) throw new HttpError(403, `${purpose}ための合言葉（トークン）が違います。`);
}

const CHANGE = '共有を変更する';
const SEE_HISTORY = '以前の版を見る';

function readBody(body: LiveBody): unknown {
  if ('tooLarge' in body) throw new HttpError(413, body.tooLarge);
  return parseJsonBody(body.text);
}

/** 本文 { song, baseVersion } を検証する（曲の id は共有の id にする） */
function readPutBody(body: LiveBody, id: string): PushLiveRequest {
  const parsed = readBody(body);
  const song = prepareSong(songField(parsed), id);
  const baseVersion = (parsed as Unchecked<PushLiveRequest>).baseVersion;
  if (typeof baseVersion !== 'number' || !Number.isSafeInteger(baseVersion) || baseVersion < 1) {
    throw new HttpError(400, 'どの版をもとに変更したか（baseVersion）がありません。');
  }
  return { song, baseVersion };
}

/** 本文 { access } を検証する */
export function readAccess(body: unknown): LiveAccess {
  const access = body && typeof body === 'object' ? (body as Unchecked<PatchLiveRequest>).access : undefined;
  if (!isLiveAccess(access)) {
    throw new HttpError(400, 'リンクを知っている人の権限（access）は "view"（見るだけ）か "edit"（編集もできる）にしてください。');
  }
  return access;
}

/**
 * 1件の連動共有の処理。指示は1つずつ順番に処理する
 * （Durable Object はストレージ待ちの間に他のリクエストを割り込ませないが、それに頼らず自分でも順番を守る）。
 */
export class LiveShareCore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly storage: LiveStorage;
  private readonly now: () => number;
  /** 変わったことを、つないでいる画面に知らせる（保存が済んでから呼ぶ） */
  private readonly notify: (e: LiveEvent) => void;

  constructor(storage: LiveStorage, now: () => number = () => Date.now(), notify: (e: LiveEvent) => void = () => {}) {
    this.storage = storage;
    this.now = now;
    this.notify = notify;
  }

  /** 共有があるか（WebSocket をつなぐ前に確かめる） */
  async exists(): Promise<boolean> {
    return (await this.storage.get<LiveMeta>(META_KEY)) !== undefined;
  }

  run(command: LiveCommand): Promise<LiveResult> {
    const result = this.queue.then(() => this.execute(command));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async execute(command: LiveCommand): Promise<LiveResult> {
    if (command.op === 'init') return this.init(command);
    const meta = await this.storage.get<LiveMeta>(META_KEY);
    if (!meta) throw notFoundShare();
    switch (command.op) {
      case 'get':
        return this.get(meta, command.since);
      case 'put':
        return this.put(meta, command.tokenHash, command.body);
      case 'patch':
        return this.patch(meta, command.tokenHash, command.body);
      case 'delete':
        requireOwner(meta, command.tokenHash, CHANGE);
        await this.storage.deleteAll();
        this.notify({ type: 'gone' });
        return { status: 204 };
      case 'history':
        requireOwner(meta, command.tokenHash, SEE_HISTORY);
        return {
          status: 200,
          body: { items: meta.history.map(({ version, savedAt, by }) => ({ version, savedAt, by })) } satisfies HistoryListResponse,
        };
      case 'historyItem':
        requireOwner(meta, command.tokenHash, SEE_HISTORY);
        return this.historyItem(meta, command.version);
      default:
        throw new HttpError(400, 'この操作には対応していません。');
    }
  }

  /** 作成。同じ id の共有が既にあれば作らずに 409（Worker が別の id で作り直す） */
  private async init(command: Extract<LiveCommand, { op: 'init' }>): Promise<LiveResult<LiveStatus | ErrorResponse>> {
    if ((await this.storage.get<LiveMeta>(META_KEY)) !== undefined) {
      return { status: 409, body: { error: 'この id の共有は既にあります。' } };
    }
    const now = this.now();
    const meta: LiveMeta = {
      id: command.id,
      version: 1,
      access: command.access,
      ownerTokenHash: command.ownerTokenHash,
      createdAt: now,
      updatedAt: now,
      updatedBy: 'owner',
      history: [],
    };
    await this.storage.put({ [META_KEY]: meta, [songKey(1)]: { ...command.song, id: command.id } });
    return { status: 201, body: stateOf(meta) };
  }

  private async currentSong(meta: LiveMeta): Promise<Song> {
    const song = await this.storage.get<Song>(songKey(meta.version));
    if (!song) throw new Error(`live share ${meta.id}: song ${meta.version} is missing`);
    return song;
  }

  /** since が今の版なら曲を省く（10秒ごとの確認を軽くするため。meta しか読まない） */
  private async get(meta: LiveMeta, since: number | null): Promise<LiveResult<LiveStateResponse>> {
    if (since === meta.version) return { status: 200, body: stateOf(meta) };
    return { status: 200, body: { ...stateOf(meta), song: await this.currentSong(meta) } };
  }

  private async put(meta: LiveMeta, tokenHash: TokenHash, body: LiveBody): Promise<LiveResult<LiveStatus | LiveConflictResponse>> {
    let by: LiveEditor;
    if (tokenHash !== null) {
      // 合言葉を付けてきたなら、権限が edit でも合言葉が正しいことを求める
      requireOwner(meta, tokenHash, CHANGE);
      by = 'owner';
    } else if (meta.access === 'edit') {
      by = 'editor';
    } else {
      throw new HttpError(403, 'この共有は閲覧のみです。編集はできません。');
    }
    const { song, baseVersion } = readPutBody(body, meta.id);
    if (baseVersion !== meta.version) {
      // 今の内容を返して、手元で取り込んでから送り直してもらう
      return {
        status: 409,
        body: {
          error: 'ほかの人が先に更新しました。',
          ...stateOf(meta),
          song: await this.currentSong(meta),
        } satisfies LiveConflictResponse,
      };
    }
    const version = meta.version + 1;
    const history = [{ version: meta.version, savedAt: meta.updatedAt, by: meta.updatedBy }, ...meta.history];
    const dropped = history.splice(MAX_HISTORY);
    const next: LiveMeta = {
      ...meta,
      version,
      updatedAt: Math.max(this.now(), meta.updatedAt),
      updatedBy: by,
      history,
    };
    // 間に await を挟まずに出した書き込みは、まとめて1回で保存される
    const writes: Promise<unknown>[] = [this.storage.put({ [META_KEY]: next, [songKey(version)]: song })];
    if (dropped.length > 0) writes.push(this.storage.delete(dropped.map((h) => songKey(h.version))));
    await Promise.all(writes);
    this.notify({ type: 'changed', version: next.version, access: next.access });
    return { status: 200, body: stateOf(next) };
  }

  /** 権限の変更（版・更新日時は変えない） */
  private async patch(meta: LiveMeta, tokenHash: string, body: LiveBody): Promise<LiveResult<LiveStatus>> {
    requireOwner(meta, tokenHash, CHANGE);
    const access = readAccess(readBody(body));
    if (access === meta.access) return { status: 200, body: stateOf(meta) };
    const next: LiveMeta = { ...meta, access };
    await this.storage.put({ [META_KEY]: next });
    this.notify({ type: 'changed', version: next.version, access: next.access });
    return { status: 200, body: stateOf(next) };
  }

  private async historyItem(meta: LiveMeta, version: number | null): Promise<LiveResult<HistorySongResponse>> {
    const entry = meta.history.find((h) => h.version === version);
    const song = entry ? await this.storage.get<Song>(songKey(entry.version)) : undefined;
    if (!entry || !song) {
      throw new HttpError(404, `その版は見つかりません（以前の版は新しい方から${MAX_HISTORY}件まで残ります）。`);
    }
    return { status: 200, body: { version: entry.version, savedAt: entry.savedAt, by: entry.by, song } };
  }
}

/**
 * Durable Object のクラス（wrangler.jsonc の durable_objects / migrations で使う名前）。
 * worker/index.ts から export する。Worker からは POST で LiveCommand の JSON を受け取る。
 */
export class LiveShare {
  private readonly core: LiveShareCore;
  private readonly state: DurableObjectState;

  constructor(state: DurableObjectState, _env: unknown) {
    this.state = state;
    this.core = new LiveShareCore(state.storage, undefined, (e) => this.broadcast(e));
    // "ping" には Durable Object を起こさずに "pong" を返す
    try {
      if (typeof WebSocketRequestResponsePair !== 'undefined') {
        state.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair('ping', 'pong'));
      }
    } catch {
      /* 未対応の環境 */
    }
  }

  private broadcast(e: LiveEvent): void {
    const text = JSON.stringify(e);
    for (const ws of this.state.getWebSockets?.() ?? []) {
      try {
        ws.send(text);
        if (e.type === 'gone') ws.close(1000, 'gone');
      } catch {
        /* 切れている */
      }
    }
  }

  /** WebSocket をつなぐ（Worker が Upgrade: websocket の GET をそのまま渡してくる） */
  private async connect(): Promise<Response> {
    if (!(await this.core.exists())) throw notFoundShare();
    const { acceptWebSocket, getWebSockets } = this.state;
    if (!acceptWebSocket || !getWebSockets) throw new HttpError(501, 'この環境では即時反映を使えません。');
    if (getWebSockets.call(this.state).length >= MAX_SOCKETS) {
      throw new HttpError(503, '同時につないでいる画面が多すぎます。');
    }
    const pair = new WebSocketPair();
    acceptWebSocket.call(this.state, pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  /** 自動応答が無い環境向け（Hibernation API から呼ばれる） */
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === 'ping') {
      try {
        ws.send('pong');
      } catch {
        /* 切れている */
      }
    }
  }

  webSocketClose(ws: WebSocket, code: number): void {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      /* すでに閉じている */
    }
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011);
    } catch {
      /* すでに閉じている */
    }
  }

  async fetch(request: Request): Promise<Response> {
    try {
      if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') return await this.connect();
      let command: LiveCommand;
      try {
        command = (await request.json()) as LiveCommand;
      } catch {
        throw new HttpError(400, 'この操作には対応していません。');
      }
      if (!command || typeof command !== 'object') throw new HttpError(400, 'この操作には対応していません。');
      const result = await this.core.run(command);
      return result.status === 204 ? noContent() : json<LiveResult['body']>(result.status, result.body);
    } catch (e) {
      if (e instanceof HttpError) return errorResponse(e.status, e.message, e.headers);
      console.error('live share object error', e);
      return errorResponse(500, 'サーバーで問題が起きました。少し待ってからもう一度試してください。');
    }
  }
}
