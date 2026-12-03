/**
 * JSON 読み込み時の検証と正規化。
 * 形が正しくないデータは読み込まず、既存データを壊さない。
 */
// 軽量版（zod/mini）。メソッドをつなげる書き方の代わりに .check(...) で条件を足す
import * as z from 'zod/mini';
import { newId } from './ids';
import { emptyStrings } from './song';
import { cleanTechs } from './technique';
import { CURRENT_SCHEMA, FutureSchemaError, migrateSong } from './migrate';
import { defaultDivision, isOnGrid, isValidDivision, measureTicks, ticksPerBar } from './time';
import type { PaletteShape, Song } from './types';

/** 整数（min 以上、max 以下） */
const intIn = (min: number, max?: number) =>
  max === undefined ? z.int().check(z.gte(min)) : z.int().check(z.gte(min), z.lte(max));
const bpmValue = z.number().check(z.positive(), z.lte(999));
const nonEmpty = z.string().check(z.minLength(1));

const stringCell = z.union([intIn(0, 24), z.literal('x'), z.null()]);
const sixStrings = z.array(stringCell).check(z.length(6));
const tick = intIn(0, 15);

// 奏法は文字列なら受け付け、知らない値は正規化（cleanTechs）で外す（曲ごと読み込めなくしないため）
const techCell = z.union([z.string(), z.null()]);

const tabEvent = z.discriminatedUnion('type', [
  z.object({ tick, type: z.literal('notes'), strings: sixStrings, techs: z.optional(z.array(techCell).check(z.length(6))) }),
  z.object({ tick, type: z.literal('rest') }),
]);

const measure = z.object({
  id: nonEmpty,
  division: z.int().check(z.positive()),
  section: z.optional(z.string()),
  bpm: z.optional(bpmValue),
  lengthTicks: z.optional(intIn(1, 15)),
  chords: z.array(z.object({ tick, name: z.string() })),
  events: z.array(tabEvent),
});

export const songSchema = z.object({
  id: nonEmpty,
  schemaVersion: intIn(1),
  title: z.string(),
  artist: z.string(),
  timeSig: z.enum(['4/4', '3/4', '6/8']),
  bpm: bpmValue,
  defaultDivision: z.int().check(z.positive()),
  youtube: z.nullable(z.object({ url: z.string(), videoId: z.string() })),
  // bpm は古い形式（同期ポイントごとのテンポ）。読み込み時に小節のテンポ変更へ移す
  syncPoints: z.array(z.object({ measureId: z.string(), timeSec: z.number(), bpm: z.optional(bpmValue) })),
  measures: z.array(measure).check(z.minLength(1)),
  voicings: z.optional(z.array(z.object({ chordName: z.string(), strings: sixStrings }))),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const paletteShapeSchema = z.object({
  id: nonEmpty,
  label: z.string(),
  chordName: z.optional(z.string()),
  strings: sixStrings,
});

export const backupSchema = z.object({
  app: z.literal('tab-sync'),
  format: z.literal(1),
  exportedAt: z.string(),
  songs: z.array(songSchema),
  palette: z.optional(z.array(paletteShapeSchema)),
});


/** 拍子と矛盾する値を直す（グリッド外の音・範囲外の tick・存在しない小節を指す同期ポイント） */
export function normalizeSong(input: Song): Song {
  const song = migrateSong(input);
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
      .map((e) => {
        if (e.type !== 'notes') return e;
        const strings = e.strings.length === 6 ? e.strings : emptyStrings();
        const { techs: raw, ...rest } = e;
        const techs = cleanTechs(strings, raw);
        return techs ? { ...rest, strings, techs } : { ...rest, strings };
      })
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

/** 曲（またはバックアップ内の曲）に、このアプリより新しい形式の版があればその版 */
function findFutureVersion(raw: unknown): number | null {
  const versions: unknown[] = [];
  if (raw && typeof raw === 'object') {
    const r = raw as { songs?: unknown; schemaVersion?: unknown };
    if (Array.isArray(r.songs)) for (const s of r.songs) versions.push((s as { schemaVersion?: unknown })?.schemaVersion);
    else versions.push(r.schemaVersion);
  }
  const future = versions.filter((x): x is number => typeof x === 'number' && x > CURRENT_SCHEMA);
  return future.length ? Math.max(...future) : null;
}

/** バックアップJSON（または曲1つだけのJSON）を読み込む。失敗時は日本語メッセージの Error を投げる */
export function parseBackupText(text: string): ParsedBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('JSONとして読み込めませんでした。ファイルが壊れていないか確認してください。');
  }
  const future = findFutureVersion(raw);
  if (future !== null) throw new FutureSchemaError(future);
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

/**
 * 共有リンクから受け取った曲を確かめて、このアプリで扱える形にする。
 * 失敗時は日本語メッセージの Error を投げる（新しい版のアプリで作られた曲は FutureSchemaError）
 */
export function parseSharedSong(raw: unknown): Song {
  const future = findFutureVersion(raw);
  if (future !== null) throw new FutureSchemaError(future);
  const r = songSchema.safeParse(raw);
  if (!r.success) throw new Error('共有された曲のデータが壊れているため、開けませんでした。');
  return normalizeSong(r.data as Song);
}

/** 共有された曲を、自分の曲として追加する形にする（新しいID・今の時刻。曲名などはそのまま） */
export function copyAsMySong(shared: Song): Song {
  const now = Date.now();
  return { ...structuredClone(shared), id: newId(), createdAt: now, updatedAt: now };
}
