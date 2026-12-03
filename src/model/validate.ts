/**
 * JSON 読み込み時の検証と正規化。
 * 形が正しくないデータは読み込まず、既存データを壊さない。
 */
import { z } from 'zod';
import { newId } from './ids';
import { emptyStrings } from './song';
import { cleanTempoMarks } from './tempo';
import { defaultDivision, isOnGrid, isValidDivision, measureTicks, ticksPerBar } from './time';
import type { PaletteShape, Song } from './types';

const stringCell = z.union([z.number().int().min(0).max(24), z.literal('x'), z.null()]);
const tick = z.number().int().min(0).max(15);

const tabEvent = z.discriminatedUnion('type', [
  z.object({ tick, type: z.literal('notes'), strings: z.array(stringCell).length(6) }),
  z.object({ tick, type: z.literal('rest') }),
]);

const measure = z.object({
  id: z.string().min(1),
  division: z.number().int().positive(),
  section: z.string().optional(),
  bpm: z.number().positive().max(999).optional(),
  lengthTicks: z.number().int().min(1).max(15).optional(),
  chords: z.array(z.object({ tick, name: z.string() })),
  events: z.array(tabEvent),
});

export const songSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(1),
  title: z.string(),
  artist: z.string(),
  timeSig: z.enum(['4/4', '3/4', '6/8']),
  bpm: z.number().positive().max(999),
  defaultDivision: z.number().int().positive(),
  youtube: z.object({ url: z.string(), videoId: z.string() }).nullable(),
  // bpm は古い形式（同期ポイントごとのテンポ）。読み込み時に小節のテンポ変更へ移す
  syncPoints: z.array(
    z.object({ measureId: z.string(), timeSec: z.number(), bpm: z.number().positive().max(999).optional() }),
  ),
  measures: z.array(measure).min(1),
  voicings: z.array(z.object({ chordName: z.string(), strings: z.array(stringCell).length(6) })).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const paletteShapeSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  chordName: z.string().optional(),
  strings: z.array(stringCell).length(6),
});

export const backupSchema = z.object({
  app: z.literal('tab-sync'),
  format: z.literal(1),
  exportedAt: z.string(),
  songs: z.array(songSchema),
  palette: z.array(paletteShapeSchema).optional(),
});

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

/** 拍子と矛盾する値を直す（グリッド外の音・範囲外の tick・存在しない小節を指す同期ポイント） */
export function normalizeSong(input: Song): Song {
  const song = migrateLegacyTempo(input);
  const ts = song.timeSig;
  const measures = song.measures.map((input) => {
    // 拍子に合わない小節の長さは、通常の1小節に戻す
    let m = input;
    // 通常の1小節以上・不正な値は「短い小節」ではないので消す
    if (m.lengthTicks !== undefined && (measureTicks(ts, m) !== m.lengthTicks || m.lengthTicks >= ticksPerBar(ts))) {
      const { lengthTicks: _bad, ...rest } = m;
      m = rest;
    }
    const bar = measureTicks(ts, m);
    const division = isValidDivision(ts, m.division) ? m.division : defaultDivision(ts);
    const seen = new Set<number>();
    const events = m.events
      .filter((e) => e.tick < bar && isOnGrid(ts, division, e.tick) && !seen.has(e.tick) && seen.add(e.tick))
      .map((e) => (e.type === 'notes' ? { ...e, strings: e.strings.length === 6 ? e.strings : emptyStrings() } : e))
      .sort((a, b) => a.tick - b.tick);
    const chords = m.chords.filter((c) => c.tick < bar && c.name.trim() !== '').sort((a, b) => a.tick - b.tick);
    return { ...m, division, events, chords };
  });
  const ids = new Set(measures.map((m) => m.id));
  let syncPoints = song.syncPoints
    .filter((p) => ids.has(p.measureId) && Number.isFinite(p.timeSec))
    .map((p) => ({ measureId: p.measureId, timeSec: p.timeSec }));
  if (syncPoints.length === 0) syncPoints = [{ measureId: measures[0].id, timeSec: 0 }];
  const defaultDiv = isValidDivision(ts, song.defaultDivision) ? song.defaultDivision : defaultDivision(ts);
  return { ...song, measures, syncPoints, defaultDivision: defaultDiv };
}

export interface ParsedBackup {
  songs: Song[];
  palette: PaletteShape[];
}

/** バックアップJSON（または曲1つだけのJSON）を読み込む。失敗時は日本語メッセージの Error を投げる */
export function parseBackupText(text: string): ParsedBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('JSONとして読み込めませんでした。ファイルが壊れていないか確認してください。');
  }
  const full = backupSchema.safeParse(raw);
  if (full.success) {
    return {
      songs: full.data.songs.map((s) => normalizeSong(s as Song)),
      palette: (full.data.palette ?? []) as PaletteShape[],
    };
  }
  const single = songSchema.safeParse(raw);
  if (single.success) return { songs: [normalizeSong(single.data as Song)], palette: [] };
  const issue = full.error.issues[0];
  const where = issue ? ` (${issue.path.join('.')}: ${issue.message})` : '';
  throw new Error(`このアプリのバックアップ形式ではありません${where}`);
}

/** 読み込んだ曲を、既存と重ならない新しいIDの曲にする */
export function reassignSongId(song: Song): Song {
  return { ...song, id: newId() };
}
