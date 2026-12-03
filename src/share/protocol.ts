/**
 * 共有 API（/api/shares と /api/live）でやり取りする JSON の形。
 *
 * クライアント（src/share/api.ts）と Worker（worker/share.ts・worker/live.ts・worker/liveShare.ts）の両方がこの型を使うので、
 * 片方だけ形を変えるとコンパイルエラーで気づける。
 *
 * このファイルは両方の tsconfig（アプリ用・worker/tsconfig.json）でコンパイルされるため、
 * 型だけを置き、DOM や Workers にしか無い API・実行時のコードは書かないこと。
 */
import type { Song } from '../model/types';

// ---------------------------------------------------------------------------
// 共通

/** 失敗したときの本文（4xx / 5xx。204 以外のすべてのエラー） */
export interface ErrorResponse {
  /** 利用者にそのまま見せられる日本語のメッセージ */
  error: string;
}

// ---------------------------------------------------------------------------
// 固定リンク（スナップショット共有、/api/shares）。作った後で内容は変えられない

/** POST /api/shares の本文 */
export interface CreateShareRequest {
  song: Song;
}

/** POST /api/shares → 201 */
export interface CreatedShareResponse {
  id: string;
  /** 共有をやめる（DELETE）ための合言葉。作成時に一度だけ返す（この端末にだけ保存する） */
  token: string;
  url: string;
}

/** GET /api/shares/:id → 200 */
export interface FetchedShareResponse {
  id: string;
  /** 曲の id は共有の id に置き換えてある */
  song: Song;
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// 連動リンク（連動共有、/api/live）

/** リンクを知っている人ができること: view = 見るだけ、edit = 編集もできる */
export type Access = 'view' | 'edit';

/** その版を保存した人: owner = 共有を作った人（合言葉あり）、editor = リンクから編集した人 */
export type Editor = 'owner' | 'editor';

/** 連動共有の今の状態（曲を除く）。PUT・PATCH の 200 応答はこれだけ */
export interface LiveStatus {
  id: string;
  version: number;
  access: Access;
  updatedAt: number;
}

/** GET /api/live/:id?since=<版> → 200。since が今の版と同じなら song を省く */
export interface LiveStateResponse extends LiveStatus {
  song?: Song;
}

/** PUT /api/live/:id → 409（ほかの人が先に更新した）。今の曲を返す */
export interface LiveConflictResponse extends LiveStatus, ErrorResponse {
  song: Song;
}

/**
 * GET /api/live/:id/ws（WebSocket）でサーバーから届く知らせ。
 * changed = 曲か権限が変わった（受け取ったら GET ?since= で取り込む）、gone = 共有が止められた。
 * クライアントから "ping" を送ると "pong" が返る（つながりを保つため）
 */
export type LiveEvent = { type: 'changed'; version: number; access: Access } | { type: 'gone' };

/** POST /api/live → 201 */
export interface CreatedLiveResponse extends LiveStatus {
  /** 持ち主の合言葉。作成時に一度だけ返す */
  ownerToken: string;
  url: string;
}

/** POST /api/live の本文。access を省くと 'view' */
export interface CreateLiveRequest {
  song: Song;
  access?: Access;
}

/** PUT /api/live/:id の本文（baseVersion = どの版をもとに変更したか） */
export interface PushLiveRequest {
  song: Song;
  baseVersion: number;
}

/** PATCH /api/live/:id の本文（持ち主だけ） */
export interface PatchLiveRequest {
  access: Access;
}

/** 以前の版1つ分 */
export interface HistoryItem {
  version: number;
  savedAt: number;
  by: Editor;
}

/** GET /api/live/:id/history → 200（新しい順） */
export interface HistoryListResponse {
  items: HistoryItem[];
}

/** GET /api/live/:id/history/:version → 200 */
export interface HistorySongResponse extends HistoryItem {
  song: Song;
}

// ---------------------------------------------------------------------------
// 自分の端末どうしの同期（同期グループ、/api/sync）
//
// 同期グループ1つ = 合言葉（token）を知っている端末どうしで、選んだ曲を同じに保つ場所。
// 曲の id はどの端末でも同じ（最初に同期した端末の曲の id）。
// 合言葉は作成時に一度だけ返し、サーバーには SHA-256 だけを保存する。作成以外はすべて
// Authorization: Bearer <token> が要る（WebSocket は Sec-WebSocket-Protocol: tabsync, <token>）。
//
//   POST   /api/sync                                   → 201 CreatedSyncSpaceResponse
//   GET    /api/sync/:id?since=<版>                    → 200 SyncIndexResponse（since が今の版なら entries を省く）
//   GET    /api/sync/:id/songs/:songId                 → 200 SyncSongResponse（ごみ箱の曲も読める）
//   PUT    /api/sync/:id/songs/:songId  PushSyncSongRequest → 200 SyncSongStatus
//                                                        409 SyncSongConflictResponse（先に更新された）
//   DELETE /api/sync/:id/songs/:songId?mode=trash      → 200 SyncSpaceStatus（ごみ箱へ。30日後に消える）
//   DELETE /api/sync/:id/songs/:songId?mode=unlink     → 200 SyncSpaceStatus（同期をやめる。どの端末の曲も残る）
//   POST   /api/sync/:id/songs/:songId/restore         → 200 SyncSongStatus（ごみ箱から戻す）
//   GET    /api/sync/:id/songs/:songId/history         → 200 SyncHistoryListResponse（上書きされた以前の版。新しい順に最大5つ）
//   GET    /api/sync/:id/songs/:songId/history/:版     → 200 SyncHistorySongResponse
//   GET    /api/sync/:id/ws（WebSocket）               → 101。目録が変わるたびに SyncEvent を送る
//
// 失敗のとき（本文はどれも ErrorResponse）:
//   401 合言葉が無い / 404 合言葉が違う・同期グループが無い（どちらか見分けられないよう同じ応答）
//   404 baseVersion > 0 で、その曲が同期されていない（ほかの端末で同期をやめた・ごみ箱から30日たった）
//   413 曲が大きすぎる・同期できる曲（ごみ箱を含めて1000曲）を超える / 400 mode が無い・違う
// spaceVersion は 1 から。since を省くか 0 にすると、目録をすべて返す

/** POST /api/sync → 201 */
export interface CreatedSyncSpaceResponse {
  id: string;
  /** 同期グループの合言葉。作成時に一度だけ返す（つなぐリンク /sync#<id>.<token> に入れる） */
  token: string;
}

/** 同期している曲1つ分の目録 */
export interface SyncEntry {
  songId: string;
  /** その曲の版（1から。更新のたびに1つ増える） */
  version: number;
  updatedAt: number;
  /** ごみ箱の一覧に出す名前 */
  title: string;
  /** ごみ箱に入れた日時（無ければ同期中）。30日たつとサーバーから消える */
  deletedAt?: number;
}

/** 同期グループの版（目録が変わるたびに1つ増える） */
export interface SyncSpaceStatus {
  spaceVersion: number;
}

/** GET /api/sync/:id?since=<版> → 200 */
export interface SyncIndexResponse extends SyncSpaceStatus {
  /** since が今の版と同じなら省く */
  entries?: SyncEntry[];
}

/** GET /api/sync/:id/songs/:songId → 200 */
export interface SyncSongResponse extends SyncEntry {
  song: Song;
}

/**
 * PUT /api/sync/:id/songs/:songId の本文。
 * baseVersion = どの版をもとに変更したか（0 = まだサーバーに無い曲を新しく足す）。
 * ごみ箱の曲を、今の版をもとに更新すると、ごみ箱から戻る（消すより直すほうを優先する）
 */
export interface PushSyncSongRequest {
  song: Song;
  baseVersion: number;
}

/** PUT・restore → 200 */
export interface SyncSongStatus extends SyncSpaceStatus {
  songId: string;
  version: number;
  updatedAt: number;
}

/** PUT → 409（ほかの端末が先に更新した・新しく足そうとした曲が既にある）。今の内容を返す */
export interface SyncSongConflictResponse extends SyncSongResponse, ErrorResponse {}

/** 同期している曲の、以前の版1つ分（上書きされた時点の内容） */
export interface SyncHistoryItem {
  version: number;
  /** その版が保存された日時 */
  savedAt: number;
}

/** GET /api/sync/:id/songs/:songId/history → 200（新しい順） */
export interface SyncHistoryListResponse {
  items: SyncHistoryItem[];
}

/** GET /api/sync/:id/songs/:songId/history/:版 → 200 */
export interface SyncHistorySongResponse extends SyncHistoryItem {
  song: Song;
}

/** GET /api/sync/:id/ws で届く知らせ（受け取ったら GET ?since= で目録を取り込む） */
export type SyncEvent = { type: 'changed'; spaceVersion: number };
