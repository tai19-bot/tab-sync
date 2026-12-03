/**
 * 保存データの形式の更新（マイグレーション）。
 *
 * 曲データには形式の版（schemaVersion）がある。データの形を変えるときは:
 *   1. CURRENT_SCHEMA を 1 つ上げる
 *   2. MIGRATIONS に「1つ前の版 → 新しい版」への変換を足す（古いデータを壊さず、意味を変えないこと）
 *   3. migrate.test.ts に変換のテストを足す
 * 端末内の曲（読み込み時）とバックアップの JSON（読み込み時）の両方に、同じ変換が順番に適用される。
 */
import { cleanTempoMarks } from './tempo';
import type { Song } from './types';

type LegacySyncPoint = Song['syncPoints'][number] & { bpm?: number };

/**
 * 古い形式（同期ポイントごとのテンポ。そのポイントから次のポイントまで有効）を、
 * 小節のテンポ変更に置き換える。意味が変わらないよう、テンポ指定の無いポイントには曲の BPM を印として付ける。
 * 古い形式でなければ同じオブジェクトを返す。
 */
export function migrateLegacyTempo(song: Song): Song {
  const points = song.syncPoints as LegacySyncPoint[];
  if (!points.some((p) => p.bpm !== undefined)) return song;
  const order = new Map(song.measures.map((m, i) => [m.id, i]));
  const sorted = points
    .map((p) => ({ p, mi: order.get(p.measureId) }))
    .filter((x): x is { p: LegacySyncPoint; mi: number } => x.mi !== undefined)
    .sort((a, b) => a.mi - b.mi);
  let bpm = song.bpm;
  const measures = song.measures.slice();
  sorted.forEach(({ p, mi }, k) => {
    const tempo = p.bpm ?? song.bpm;
    if (k === 0) {
      // 最初のポイントのテンポは、それより前の小節にも使われていた → 曲の最初の BPM にする
      bpm = tempo;
      return;
    }
    if (measures[mi].bpm === undefined) measures[mi] = { ...measures[mi], bpm: tempo };
  });
  const syncPoints = points.map((p) => ({ measureId: p.measureId, timeSec: p.timeSec }));
  return cleanTempoMarks({ ...song, bpm, measures, syncPoints });
}

/** 今の形式の版 */
export const CURRENT_SCHEMA = 3;

type Migration = (song: Song) => Song;

/** キー = 変換前の版 */
const MIGRATIONS: Record<number, Migration> = {
  // v1 → v2: 同期ポイントごとのテンポ（古い形式）を、小節ごとのテンポ変更にする
  1: (song) => ({ ...migrateLegacyTempo(song), schemaVersion: 2 }),
  // v2 → v3: 音に奏法（NotesEvent.techs）を付けられるようにした。データの変換は無い。
  // 版を上げるのは、奏法を知らない古いアプリが曲を開いたとき、奏法を黙って消して保存しないようにするため
  // （古いアプリは新しい版の曲を開かず「アプリを更新してください」と出す）
  2: (song) => ({ ...song, schemaVersion: 3 }),
};

export class FutureSchemaError extends Error {
  constructor(version: number) {
    super(
      `新しいバージョンのアプリで作られたデータです（形式 v${version}）。アプリを最新にしてから読み込んでください。`,
    );
  }
}

export function needsMigration(song: Pick<Song, 'schemaVersion'>): boolean {
  return (song.schemaVersion ?? 1) < CURRENT_SCHEMA;
}

/** 今の形式まで順番に変換する。今の形式ならそのまま同じオブジェクトを返す */
export function migrateSong(song: Song): Song {
  let s = song;
  let v = s.schemaVersion ?? 1;
  if (v > CURRENT_SCHEMA) throw new FutureSchemaError(v);
  while (v < CURRENT_SCHEMA) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`形式 v${v} からの変換がありません`);
    s = step(s);
    if (s.schemaVersion !== v + 1) s = { ...s, schemaVersion: v + 1 };
    v = s.schemaVersion;
  }
  return s;
}
