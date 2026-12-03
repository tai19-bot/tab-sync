/**
 * 「自分の端末どうしの同期」の同期グループ1つ分を持つ Durable Object（クラス SyncSpace、バインディング SYNC）。
 *
 * 同期グループの id ごとに1つ（env.SYNC.idFromName(id)）。そのグループへの読み書きはすべてここを通るので、
 * 曲ごとの版（version）の比較と更新が混ざらない（同じ版をもとにした更新が2つ来たら、後の方は 409 になる）。
 *
 * HTTP の経路・Origin・回数制限・合言葉のハッシュ計算・本文の読み取りは Worker 側（worker/sync.ts）で済ませ、
 * ここには「何をするか」（SyncCommand）だけを JSON で送ってもらう。外から直接は呼べない。
 * 合言葉は、作成以外のすべての指示で（ハッシュ同士を timingSafeEqual で）確かめる。
 * 合言葉が違うときも、同期グループが無いときと同じ 404 にする（どちらなのかを外から見分けられないように）。
 *
 * 保存の形（Durable Object のストレージ。無料プランなので SQLite 版）:
 *   meta                   … SyncMeta（グループの版 spaceVersion・合言葉の SHA-256・ごみ箱の索引）
 *   entry:<曲id>           … StoredEntry（目録1曲分 SyncEntry + 以前の版の一覧）
 *   song:<曲id>            … その曲の今の版（曲の id は <曲id> と同じ）
 *   hist:<曲id>:<版>       … 上書きされた以前の版（新しい方から MAX_SONG_HISTORY 件。GET …/history で読める。
 *                            上書きで消えた内容をサーバー側で取り戻せるように残している）
 * 関係するキーは1回の put（＋同じ瞬間の delete）でまとめて書く（途中で止まっても食い違わない）。
 *
 * ごみ箱の曲は、ごみ箱に入れてから TRASH_RETENTION_MS（30日）たつと、次にどれかの指示が来たときに消す。
 * meta.trash（曲id → ごみ箱に入れた日時）を見るだけで判断できるので、軽い確認（GET ?since=）でも meta しか読まない。
 *
 * テストでは Map を使った偽のストレージで SyncSpaceCore を動かす（SyncSpace はその薄い包み）。
 */
import type { Song } from '../src/model/types';
import type {
  ErrorResponse,
  PushSyncSongRequest,
  SyncEntry,
  SyncEvent,
  SyncIndexResponse,
  SyncHistoryListResponse,
  SyncHistorySongResponse,
  SyncSongConflictResponse,
  SyncSongResponse,
  SyncSongStatus,
  SyncSpaceStatus,
} from '../src/share/protocol';
import type { HibernatableSockets, LiveBody, LiveStorage } from './liveShare';
import { type Unchecked, errorResponse, HttpError, json, parseJsonBody, prepareSong, songField, timingSafeEqual } from './share';

// ---------------------------------------------------------------------------
// Durable Object の型（liveShare.ts の最小の型に、目録を読むための list を足したもの）

/** Durable Object のストレージのうち、ここで使う機能だけ */
export interface SyncStorage extends LiveStorage {
  /** prefix で始まるキーをすべて読む（キーの順） */
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

export interface SyncObjectState extends Partial<HibernatableSockets> {
  readonly storage: SyncStorage;
}

/** Workers の実行環境にだけある型（lib に無いので、使う分だけ書く） */
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } };
declare const WebSocketRequestResponsePair: { new (request: string, response: string): unknown } | undefined;

// ---------------------------------------------------------------------------
// 定数

/** 1つの同期グループに同時につなげる数 */
export const MAX_SYNC_SOCKETS = 50;
/** 1つの同期グループに入れられる曲の数（ごみ箱の曲を含む） */
export const MAX_SYNC_ENTRIES = 1000;
/** 曲ごとに残す以前の版の数（これより古い版は消す） */
export const MAX_SONG_HISTORY = 5;
/** ごみ箱の曲をサーバーから消すまでの時間 */
export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** WebSocket のサブプロトコル名（Sec-WebSocket-Protocol: tabsync, <合言葉>） */
export const SYNC_WS_PROTOCOL = 'tabsync';
/** Worker が WebSocket の接続要求に付けて渡す、合言葉の SHA-256（外からの同名ヘッダーは Worker が上書きする） */
export const TOKEN_HASH_HEADER = 'X-TabSync-Token-Hash';
/** 1回の put / delete で扱えるキーの数（Durable Object の上限） */
const MAX_KEYS_PER_CALL = 128;

// ---------------------------------------------------------------------------
// データの形

export interface SyncMeta {
  id: string;
  /** 合言葉の SHA-256（16進）。合言葉そのものは保存しない */
  tokenHash: string;
  createdAt: number;
  /** 目録が変わるたびに1つ増える（1から） */
  spaceVersion: number;
  /** ごみ箱の曲（曲id → ごみ箱に入れた日時）。30日たった曲を、目録を読まずに見つけるための索引 */
  trash: Record<string, number>;
}

/** 以前の版1つ分（中身は hist:<曲id>:<版>） */
export interface SongHistoryItem {
  version: number;
  savedAt: number;
}

/** entry:<曲id> に保存する形。API では history を除いた SyncEntry だけを返す */
export interface StoredEntry extends SyncEntry {
  /** 以前の版（新しい順、最大 MAX_SONG_HISTORY 件） */
  history: SongHistoryItem[];
}

export type DeleteMode = 'trash' | 'unlink';

/** Worker（worker/sync.ts）から Durable Object への指示。tokenHash は '' なら形の違う合言葉（どれとも一致しない） */
export type SyncCommand =
  | { op: 'init'; id: string; tokenHash: string }
  | { op: 'check'; tokenHash: string }
  | { op: 'index'; tokenHash: string; since: number | null }
  | { op: 'getSong'; tokenHash: string; songId: string }
  | { op: 'put'; tokenHash: string; songId: string; body: LiveBody }
  | { op: 'delete'; tokenHash: string; songId: string; mode: string | null }
  | { op: 'restore'; tokenHash: string; songId: string }
  | { op: 'history'; tokenHash: string; songId: string }
  | { op: 'historyItem'; tokenHash: string; songId: string; version: number | null };

/** Durable Object が返す本文（そのまま API の応答の本文になる） */
export type SyncResponseBody =
  | SyncSpaceStatus
  | SyncIndexResponse
  | SyncSongResponse
  | SyncHistoryListResponse
  | SyncHistorySongResponse
  | SyncSongStatus
  | SyncSongConflictResponse
  | ErrorResponse;

export interface SyncResult<T extends SyncResponseBody = SyncResponseBody> {
  status: number;
  body: T;
}

// ---------------------------------------------------------------------------
// 小さな部品

const META_KEY = 'meta';
const ENTRY_PREFIX = 'entry:';
export const entryKey = (songId: string): string => `${ENTRY_PREFIX}${songId}`;
export const songKey = (songId: string): string => `song:${songId}`;
export const histKey = (songId: string, version: number): string => `hist:${songId}:${version}`;

export const notFoundSpace = (): HttpError =>
  new HttpError(404, '同期グループが見つかりません（つなぐリンクが違うか、同期グループが無くなりました）。');

export const notFoundSong = (): HttpError =>
  new HttpError(404, 'その曲は同期されていません（同期をやめたか、ごみ箱から消えました）。');

/** 保存している形から、API で返す目録1曲分（SyncEntry）だけを取り出す */
export function toEntry(stored: StoredEntry): SyncEntry {
  const entry: SyncEntry = {
    songId: stored.songId,
    version: stored.version,
    updatedAt: stored.updatedAt,
    title: stored.title,
  };
  if (stored.deletedAt !== undefined) entry.deletedAt = stored.deletedAt;
  return entry;
}

/** 消すキーを、1回の上限ごとに分けて消す（await を挟まずに出すので、まとめて保存される） */
function deleteKeys(storage: SyncStorage, keys: string[]): Promise<unknown>[] {
  const out: Promise<unknown>[] = [];
  for (let i = 0; i < keys.length; i += MAX_KEYS_PER_CALL) out.push(storage.delete(keys.slice(i, i + MAX_KEYS_PER_CALL)));
  return out;
}

/** その曲のキー（目録・今の版・以前の版）すべて */
const allKeysOf = (stored: StoredEntry): string[] => [
  entryKey(stored.songId),
  songKey(stored.songId),
  ...stored.history.map((h) => histKey(stored.songId, h.version)),
];

/** 本文 { song, baseVersion } を検証する（曲の id は songId にする） */
function readPutBody(body: LiveBody, songId: string): PushSyncSongRequest {
  if ('tooLarge' in body) throw new HttpError(413, body.tooLarge);
  const parsed = parseJsonBody(body.text);
  const song = prepareSong(songField(parsed), songId);
  const baseVersion = (parsed as Unchecked<PushSyncSongRequest>).baseVersion;
  if (typeof baseVersion !== 'number' || !Number.isSafeInteger(baseVersion) || baseVersion < 0) {
    throw new HttpError(400, 'どの版をもとに変更したか（baseVersion）がありません（新しく足す曲は 0）。');
  }
  return { song, baseVersion };
}

// ---------------------------------------------------------------------------
// 本体

/**
 * 1つの同期グループの処理。指示は1つずつ順番に処理する
 * （Durable Object はストレージ待ちの間に他のリクエストを割り込ませないが、それに頼らず自分でも順番を守る）。
 */
export class SyncSpaceCore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly storage: SyncStorage;
  private readonly now: () => number;
  /** 目録が変わったことを、つないでいる端末に知らせる（保存が済んでから呼ぶ） */
  private readonly notify: (e: SyncEvent) => void;

  constructor(storage: SyncStorage, now: () => number = () => Date.now(), notify: (e: SyncEvent) => void = () => {}) {
    this.storage = storage;
    this.now = now;
    this.notify = notify;
  }

  run(command: SyncCommand): Promise<SyncResult> {
    const result = this.queue.then(() => this.execute(command));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async execute(command: SyncCommand): Promise<SyncResult> {
    if (command.op === 'init') return this.init(command);
    const found = await this.storage.get<SyncMeta>(META_KEY);
    // 合言葉が違うときも「無い」と同じにする（グループがあるかどうかを外から確かめられないように）
    if (!found || typeof command.tokenHash !== 'string' || !timingSafeEqual(command.tokenHash, found.tokenHash)) {
      throw notFoundSpace();
    }
    const meta = await this.purge(found);
    switch (command.op) {
      case 'check':
        return { status: 200, body: { spaceVersion: meta.spaceVersion } };
      case 'index':
        return this.index(meta, command.since);
      case 'getSong':
        return this.getSong(command.songId);
      case 'put':
        return this.put(meta, command.songId, command.body);
      case 'delete':
        return this.remove(meta, command.songId, command.mode);
      case 'restore':
        return this.restore(meta, command.songId);
      case 'history':
        return this.history(command.songId);
      case 'historyItem':
        return this.historyItem(command.songId, command.version);
      default:
        throw new HttpError(400, 'この操作には対応していません。');
    }
  }

  /** 作成。同じ id の同期グループが既にあれば作らずに 409（Worker が別の id で作り直す） */
  private async init(command: Extract<SyncCommand, { op: 'init' }>): Promise<SyncResult<SyncSpaceStatus | ErrorResponse>> {
    if ((await this.storage.get<SyncMeta>(META_KEY)) !== undefined) {
      return { status: 409, body: { error: 'この id の同期グループは既にあります。' } };
    }
    const meta: SyncMeta = {
      id: command.id,
      tokenHash: command.tokenHash,
      createdAt: this.now(),
      spaceVersion: 1,
      trash: {},
    };
    await this.storage.put({ [META_KEY]: meta });
    return { status: 201, body: { spaceVersion: meta.spaceVersion } };
  }

  /** 目録が変わった後の meta（版を1つ上げる） */
  private bumped(meta: SyncMeta, trash: Record<string, number> = meta.trash): SyncMeta {
    return { ...meta, spaceVersion: meta.spaceVersion + 1, trash };
  }

  private changed(meta: SyncMeta): void {
    this.notify({ type: 'changed', spaceVersion: meta.spaceVersion });
  }

  /** ごみ箱に入れてから30日たった曲を消す（消したら版を1つだけ上げて知らせる） */
  private async purge(meta: SyncMeta): Promise<SyncMeta> {
    const limit = this.now() - TRASH_RETENTION_MS;
    const expired = Object.entries(meta.trash).filter(([, deletedAt]) => deletedAt <= limit);
    if (expired.length === 0) return meta;
    const trash = { ...meta.trash };
    const keys: string[] = [];
    for (const [songId] of expired) {
      delete trash[songId];
      const stored = await this.storage.get<StoredEntry>(entryKey(songId));
      // 索引とずれていたら（ごみ箱から出ている曲）、索引だけを直して曲は消さない
      if (stored && stored.deletedAt !== undefined && stored.deletedAt <= limit) keys.push(...allKeysOf(stored));
    }
    const next = this.bumped(meta, trash);
    // 間に await を挟まずに出した書き込みは、まとめて1回で保存される
    await Promise.all([this.storage.put({ [META_KEY]: next }), ...deleteKeys(this.storage, keys)]);
    this.changed(next);
    return next;
  }

  /** since が今の版なら目録を省く（定期確認を軽くするため。meta しか読まない） */
  private async index(meta: SyncMeta, since: number | null): Promise<SyncResult<SyncIndexResponse>> {
    if (since === meta.spaceVersion) return { status: 200, body: { spaceVersion: meta.spaceVersion } };
    const stored = await this.storage.list<StoredEntry>({ prefix: ENTRY_PREFIX });
    // ごみ箱の曲も含める（ほかの端末がごみ箱に入れたことを知るため）
    const entries = [...stored.values()].map(toEntry);
    return { status: 200, body: { spaceVersion: meta.spaceVersion, entries } };
  }

  private async currentSong(stored: StoredEntry): Promise<Song> {
    const song = await this.storage.get<Song>(songKey(stored.songId));
    if (!song) throw new Error(`sync space: song ${stored.songId} is missing`);
    return song;
  }

  /** 以前の版の一覧（新しい順。ごみ箱の曲も読める） */
  private async history(songId: string): Promise<SyncResult<SyncHistoryListResponse>> {
    const stored = await this.storage.get<StoredEntry>(entryKey(songId));
    if (!stored) throw notFoundSong();
    return { status: 200, body: { items: stored.history.map(({ version, savedAt }) => ({ version, savedAt })) } };
  }

  private async historyItem(songId: string, version: number | null): Promise<SyncResult<SyncHistorySongResponse>> {
    const stored = await this.storage.get<StoredEntry>(entryKey(songId));
    if (!stored) throw notFoundSong();
    const item = stored.history.find((h) => h.version === version);
    const song = item ? await this.storage.get<Song>(histKey(songId, item.version)) : undefined;
    if (!item || !song) {
      throw new HttpError(404, `その版は見つかりません（以前の版は新しい方から${MAX_SONG_HISTORY}つまで残ります）。`);
    }
    return { status: 200, body: { version: item.version, savedAt: item.savedAt, song } };
  }

  /** ごみ箱の曲も読める */
  private async getSong(songId: string): Promise<SyncResult<SyncSongResponse>> {
    const stored = await this.storage.get<StoredEntry>(entryKey(songId));
    if (!stored) throw notFoundSong();
    return { status: 200, body: { ...toEntry(stored), song: await this.currentSong(stored) } };
  }

  private async conflict(stored: StoredEntry, error: string): Promise<SyncResult<SyncSongConflictResponse>> {
    return { status: 409, body: { error, ...toEntry(stored), song: await this.currentSong(stored) } };
  }

  private status(meta: SyncMeta, stored: StoredEntry): SyncSongStatus {
    return { spaceVersion: meta.spaceVersion, songId: stored.songId, version: stored.version, updatedAt: stored.updatedAt };
  }

  private async put(meta: SyncMeta, songId: string, body: LiveBody): Promise<SyncResult<SyncSongStatus | SyncSongConflictResponse>> {
    const { song, baseVersion } = readPutBody(body, songId);
    const stored = await this.storage.get<StoredEntry>(entryKey(songId));

    if (baseVersion === 0) {
      // 新しく足す。既にある（ごみ箱の曲も）なら今の内容を返して、手元で取り込んでもらう
      if (stored) return this.conflict(stored, 'この曲は既に同期されています。');
      const count = (await this.storage.list<StoredEntry>({ prefix: ENTRY_PREFIX })).size;
      if (count >= MAX_SYNC_ENTRIES) {
        throw new HttpError(413, `同期できる曲は${MAX_SYNC_ENTRIES}曲までです（ごみ箱の曲を含む）。`);
      }
      const entry: StoredEntry = { songId, version: 1, updatedAt: this.now(), title: song.title, history: [] };
      const next = this.bumped(meta);
      await this.storage.put({ [META_KEY]: next, [entryKey(songId)]: entry, [songKey(songId)]: song });
      this.changed(next);
      return { status: 200, body: this.status(next, entry) };
    }

    // 同期をやめた（またはごみ箱から消えた）曲
    if (!stored) throw notFoundSong();
    if (baseVersion !== stored.version) return this.conflict(stored, 'ほかの端末が先に更新しました。');

    // 上書きされる版は以前の版として残す（消さない）
    const previous = await this.storage.get<Song>(songKey(songId));
    const history = previous ? [{ version: stored.version, savedAt: stored.updatedAt }, ...stored.history] : [...stored.history];
    const dropped = history.splice(MAX_SONG_HISTORY);
    // ごみ箱の曲を、今の版をもとに直したら、ごみ箱から戻す（消すより直すほうを優先する）
    const entry: StoredEntry = {
      songId,
      version: stored.version + 1,
      updatedAt: Math.max(this.now(), stored.updatedAt),
      title: song.title,
      history,
    };
    let trash = meta.trash;
    if (songId in trash) {
      trash = { ...trash };
      delete trash[songId];
    }
    const next = this.bumped(meta, trash);
    const writes: Record<string, unknown> = { [META_KEY]: next, [entryKey(songId)]: entry, [songKey(songId)]: song };
    if (previous) writes[histKey(songId, stored.version)] = previous;
    // 間に await を挟まずに出した書き込みは、まとめて1回で保存される
    await Promise.all([this.storage.put(writes), ...deleteKeys(this.storage, dropped.map((h) => histKey(songId, h.version)))]);
    this.changed(next);
    return { status: 200, body: this.status(next, entry) };
  }

  /** mode=trash: ごみ箱へ（30日後に消える）。mode=unlink: 同期をやめる（サーバーの曲・以前の版を消す。端末の曲は残る） */
  private async remove(meta: SyncMeta, songId: string, mode: string | null): Promise<SyncResult<SyncSpaceStatus>> {
    if (mode !== 'trash' && mode !== 'unlink') {
      throw new HttpError(400, '消し方（mode）は "trash"（ごみ箱へ）か "unlink"（同期をやめる）にしてください。');
    }
    const stored = await this.storage.get<StoredEntry>(entryKey(songId));
    if (!stored) throw notFoundSong();

    if (mode === 'trash') {
      // 既にごみ箱にあれば何もしない（日時も変えない）
      if (stored.deletedAt !== undefined) return { status: 200, body: { spaceVersion: meta.spaceVersion } };
      const deletedAt = this.now();
      const next = this.bumped(meta, { ...meta.trash, [songId]: deletedAt });
      await this.storage.put({ [META_KEY]: next, [entryKey(songId)]: { ...stored, deletedAt } satisfies StoredEntry });
      this.changed(next);
      return { status: 200, body: { spaceVersion: next.spaceVersion } };
    }

    const trash = { ...meta.trash };
    delete trash[songId];
    const next = this.bumped(meta, trash);
    await Promise.all([this.storage.put({ [META_KEY]: next }), ...deleteKeys(this.storage, allKeysOf(stored))]);
    this.changed(next);
    return { status: 200, body: { spaceVersion: next.spaceVersion } };
  }

  /** ごみ箱から戻す（ごみ箱に無ければ何もしない） */
  private async restore(meta: SyncMeta, songId: string): Promise<SyncResult<SyncSongStatus>> {
    const stored = await this.storage.get<StoredEntry>(entryKey(songId));
    if (!stored) throw notFoundSong();
    if (stored.deletedAt === undefined) return { status: 200, body: this.status(meta, stored) };
    const { deletedAt: _deletedAt, ...rest } = stored;
    const entry: StoredEntry = rest;
    const trash = { ...meta.trash };
    delete trash[songId];
    const next = this.bumped(meta, trash);
    await this.storage.put({ [META_KEY]: next, [entryKey(songId)]: entry });
    this.changed(next);
    return { status: 200, body: this.status(next, entry) };
  }
}

/**
 * Durable Object のクラス（wrangler.jsonc の durable_objects / migrations で使う名前）。
 * worker/index.ts から export する。Worker からは POST で SyncCommand の JSON を受け取る。
 */
export class SyncSpace {
  private readonly core: SyncSpaceCore;
  private readonly state: SyncObjectState;

  constructor(state: SyncObjectState, _env: unknown) {
    this.state = state;
    this.core = new SyncSpaceCore(state.storage, undefined, (e) => this.broadcast(e));
    // "ping" には Durable Object を起こさずに "pong" を返す
    try {
      if (typeof WebSocketRequestResponsePair !== 'undefined') {
        state.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair('ping', 'pong'));
      }
    } catch {
      /* 未対応の環境 */
    }
  }

  private broadcast(e: SyncEvent): void {
    const text = JSON.stringify(e);
    for (const ws of this.state.getWebSockets?.() ?? []) {
      try {
        ws.send(text);
      } catch {
        /* 切れている */
      }
    }
  }

  /**
   * WebSocket をつなぐ。Worker が合言葉を確かめてハッシュを TOKEN_HASH_HEADER に入れて渡してくる
   * （ブラウザの WebSocket は Authorization を送れないため、合言葉は Sec-WebSocket-Protocol で届く）
   */
  private async connect(request: Request): Promise<Response> {
    await this.core.run({ op: 'check', tokenHash: request.headers.get(TOKEN_HASH_HEADER) ?? '' });
    const { acceptWebSocket, getWebSockets } = this.state;
    if (!acceptWebSocket || !getWebSockets) throw new HttpError(501, 'この環境では即時反映を使えません。');
    if (getWebSockets.call(this.state).length >= MAX_SYNC_SOCKETS) {
      throw new HttpError(503, '同時につないでいる端末が多すぎます。');
    }
    const pair = new WebSocketPair();
    acceptWebSocket.call(this.state, pair[1]);
    // ブラウザは、要求したサブプロトコルのどれかが応答に無いと接続を切る
    return new Response(null, {
      status: 101,
      webSocket: pair[0],
      headers: { 'Sec-WebSocket-Protocol': SYNC_WS_PROTOCOL },
    } as ResponseInit);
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
      if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') return await this.connect(request);
      let command: SyncCommand;
      try {
        command = (await request.json()) as SyncCommand;
      } catch {
        throw new HttpError(400, 'この操作には対応していません。');
      }
      if (!command || typeof command !== 'object') throw new HttpError(400, 'この操作には対応していません。');
      const result = await this.core.run(command);
      return json<SyncResult['body']>(result.status, result.body);
    } catch (e) {
      if (e instanceof HttpError) return errorResponse(e.status, e.message, e.headers);
      console.error('sync space object error', e);
      return errorResponse(500, 'サーバーで問題が起きました。少し待ってからもう一度試してください。');
    }
  }
}
