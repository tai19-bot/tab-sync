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
