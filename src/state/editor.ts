/**
 * 編集中の曲の状態・元に戻す履歴・自動保存。
 *
 * 変更は必ず commit() を通す。commit は
 *   1) 純粋関数で新しい Song を作る
 *   2) 変更前の Song とカーソルを履歴に積む（最大 HISTORY_LIMIT 手）
 *   3) 0.4秒後に IndexedDB へ保存（アプリが裏に回ったときは即保存）
 */
import { create } from 'zustand';
import { afterInput, clampCursor, nextStep, prevStep, stringSequence, type Cursor } from '../model/cursor';
import {
  appendMeasures,
  applyVoicingAt,
  cellAt,
  fillVoicings,
  removeVoicing,
  setVoicing,
  changeTimeSig,
  clearCell,
  clearColumn,
  deleteMeasures,
  duplicateRange,
  eventAt,
  insertEmptyMeasures,
  pasteInsert,
  pasteOverwrite,
  placeShape,
  setChord,
  setDivision,
  setFret,
  setMeasureLength,
  setMeasureTempo,
  setSection,
  setStartTempo,
  setTechnique,
  withSourceTempo,
  toggleRest,
  updateInfo,
  type SongInfoPatch,
} from '../model/ops';
import { nudgeSyncPoint, removeSyncPoint, setSyncPoint } from '../model/syncOps';
import { BPM_MAX, BPM_MIN } from '../model/tempo';
import { canHaveTech, techAt } from '../model/technique';
import type { Fret, Measure, PaletteShape, Song, Technique, TimeSig } from '../model/types';
import { getKV, putSong, setKV } from '../storage/db';
import { upsertInMemory } from './library';
import { useSettings } from './settings';
import { showToast } from './toast';

export type PadMode = 'fret' | 'chord' | 'hidden' | 'sync';
export type SaveState = 'saved' | 'pending' | 'saving' | 'error';

interface HistoryEntry {
  song: Song;
  cursor: Cursor;
}

export interface Clip {
  timeSig: TimeSig;
  measures: Measure[];
}

export interface ChordTarget {
  mi: number;
  tick: number;
}

export interface Selection {
  anchor: number;
  head: number;
}

interface EditorState {
  song: Song | null;
  cursor: Cursor;
  past: HistoryEntry[];
  future: HistoryEntry[];
  padMode: PadMode;
  chordTarget: ChordTarget | null;
  /** コード位置を8分単位（裏拍）で選ぶ */
  chordFine: boolean;
  selection: Selection | null;
  clipboard: Clip | null;
  saveState: SaveState;
  /** 共有リンクで見ている曲・閲覧のみの連動曲（編集・保存しない） */
  readOnly: boolean;
  /** この端末での編集（入力・元に戻す・やり直す）のたびに増える。連動共有の送信のきっかけ */
  editSeq: number;
}

const HISTORY_LIMIT = 200;
const SAVE_DELAY_MS = 400;

const initialCursor: Cursor = { mi: 0, tick: 0, string: 5 };

export const useEditor = create<EditorState>(() => ({
  song: null,
  cursor: initialCursor,
  past: [],
  future: [],
  padMode: 'fret',
  chordTarget: null,
  chordFine: false,
  selection: null,
  clipboard: null,
  saveState: 'saved',
  readOnly: false,
  editSeq: 0,
}));

const get = useEditor.getState;
const set = useEditor.setState;

function inputSettings() {
  return useSettings.getState().settings;
}

// ---------- 保存 ----------

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSave(): void {
  if (get().readOnly) return;
  set({ saveState: 'pending' });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushSave(), SAVE_DELAY_MS);
}

export async function flushSave(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const { song, saveState, readOnly } = get();
  if (!song || readOnly || saveState === 'saved') return;
  set({ saveState: 'saving' });
  try {
    await putSong(song);
    upsertInMemory(song);
    if (get().song === song) set({ saveState: 'saved' });
  } catch (e) {
    set({ saveState: 'error' });
    showToast(`保存に失敗しました: ${e instanceof Error ? e.message : String(e)}`, 5000);
  }
}

// ---------- 開く・閉じる ----------

/**
 * 曲を開く。readOnly = 共有リンクで見ている曲（編集・端末への保存をしない。入力パッドは閉じておく）
 */
export function openSong(song: Song, { readOnly = false }: { readOnly?: boolean } = {}): void {
  clearTimeout(saveTimer);
  const order = inputSettings().stringOrder;
  set({
    song,
    cursor: clampCursor(song, { mi: 0, tick: 0, string: stringSequence(order)[0] }),
    past: [],
    future: [],
    padMode: readOnly ? 'hidden' : 'fret',
    chordTarget: null,
    selection: null,
    saveState: 'saved',
    readOnly,
  });
}

/**
 * 連動共有で、ほかの人の変更（またはまとめた結果）を開いている曲に入れる。
 * 端末への保存は呼び出し側が済ませている。元に戻す履歴は、相手の変更と混ざらないよう消す。
 */
export function replaceSongFromRemote(song: Song): void {
  const cur = get();
  if (!cur.song || cur.song.id !== song.id) return;
  clearTimeout(saveTimer);
  set({
    song,
    cursor: clampCursor(song, cur.cursor),
    past: [],
    future: [],
    selection: null,
    saveState: 'saved',
  });
}

/** 連動共有の権限が変わったとき（閲覧のみ ⇔ 編集できる） */
export function setReadOnly(readOnly: boolean): void {
  if (get().readOnly === readOnly) return;
  set(readOnly ? { readOnly, padMode: 'hidden', selection: null, chordTarget: null } : { readOnly });
}

/**
 * 曲画面を離れるときに呼ぶ。保存だけ確定させ、編集状態（履歴・カーソル）は残す。
 * 同じ曲に戻ったときは、保存済みデータと同一オブジェクトなら履歴ごと再開できる。
 */
export async function closeSong(): Promise<void> {
  set({ selection: null });
  await flushSave();
}

export async function loadClipboard(): Promise<void> {
  const clip = await getKV<Clip>('clipboard').catch(() => undefined);
  if (clip) set({ clipboard: clip });
}

// ---------- 変更の基本 ----------

type Change = (song: Song, cursor: Cursor) => { song: Song; cursor?: Cursor };

function commit(change: Change): void {
  const { song, cursor, past, readOnly } = get();
  if (!song || readOnly) return;
  const r = change(song, cursor);
  const nextCursor = clampCursor(r.song, r.cursor ?? cursor);
  if (r.song === song) {
    set({ cursor: nextCursor });
    return;
  }
  const stamped: Song = { ...r.song, updatedAt: Date.now() };
  set({
    song: stamped,
    cursor: nextCursor,
    past: [...past, { song, cursor }].slice(-HISTORY_LIMIT),
    future: [],
    editSeq: get().editSeq + 1,
  });
  scheduleSave();
}

export function undo(): void {
  const { song, cursor, past, future } = get();
  const prev = past[past.length - 1];
  if (!song || !prev) return;
  set({
    song: { ...prev.song, updatedAt: Date.now() },
    cursor: clampCursor(prev.song, prev.cursor),
    past: past.slice(0, -1),
    future: [...future, { song, cursor }],
    selection: null,
    editSeq: get().editSeq + 1,
  });
  scheduleSave();
}

export function redo(): void {
  const { song, cursor, past, future } = get();
  const next = future[future.length - 1];
  if (!song || !next) return;
  set({
    song: { ...next.song, updatedAt: Date.now() },
    cursor: clampCursor(next.song, next.cursor),
    past: [...past, { song, cursor }],
    future: future.slice(0, -1),
    selection: null,
    editSeq: get().editSeq + 1,
  });
  scheduleSave();
}

// ---------- カーソル ----------

export function tapCell(mi: number, tick: number, string: number): void {
  const { song, selection } = get();
  if (!song) return;
  if (selection) {
    set({ selection: { ...selection, head: mi } });
    return;
  }
  set({ cursor: clampCursor(song, { mi, tick, string }), padMode: 'fret' });
}

/** 小節の頭へカーソルを移す（範囲選択中は範囲の終わりを変える） */
export function moveCursorToMeasure(mi: number): void {
  const { song, selection, cursor } = get();
  if (!song) return;
  if (selection) {
    set({ selection: { ...selection, head: mi } });
    return;
  }
  set({ cursor: clampCursor(song, { ...cursor, mi, tick: 0 }) });
}

export function moveString(delta: -1 | 1): void {
  const { song, cursor } = get();
  if (!song) return;
  set({ cursor: clampCursor(song, { ...cursor, string: cursor.string + delta }) });
}

export function moveStep(delta: -1 | 1): void {
  const { song, cursor } = get();
  if (!song) return;
  if (delta < 0) {
    set({ cursor: prevStep(song, cursor) });
    return;
  }
  const mv = nextStep(song, cursor);
  if (mv.needsAppend) commit((s) => ({ song: appendMeasures(s, 1), cursor: mv.cursor }));
  else set({ cursor: mv.cursor });
}

export function setPadMode(padMode: PadMode): void {
  if (get().readOnly) return;
  set({ padMode });
}

// ---------- TAB の入力 ----------

export function inputFret(fret: Fret): void {
  const { advanceMode, stringOrder } = inputSettings();
  commit((s, c) => {
    let next = setFret(s, c.mi, c.tick, c.string, fret);
    const mv = afterInput(next, c, advanceMode, stringOrder);
    if (mv.needsAppend) next = appendMeasures(next, 1);
    return { song: next, cursor: mv.cursor };
  });
}

export function inputRest(): void {
  commit((s, c) => {
    let next = toggleRest(s, c.mi, c.tick);
    const mv = nextStep(next, c);
    if (mv.needsAppend) next = appendMeasures(next, 1);
    return { song: next, cursor: mv.cursor };
  });
}

/**
 * カーソルの音に奏法を付ける。同じ奏法が付いていれば外す（null で外す）。
 * 数字の入っていないマスには付けない（false を返す）
 */
export function toggleTechnique(tech: Technique | null): boolean {
  const { song, cursor } = get();
  const m = song?.measures[cursor.mi];
  if (!m || !canHaveTech(cellAt(m, cursor.tick, cursor.string))) return false;
  const now = techAt(m, cursor.tick, cursor.string);
  commit((s, c) => ({ song: setTechnique(s, c.mi, c.tick, c.string, tech === now ? null : tech) }));
  return true;
}

/** そのマスを消す。既に空なら、その列（6弦分・休符）をまとめて消す */
export function inputClear(): void {
  commit((s, c) => {
    const m = s.measures[c.mi];
    if (cellAt(m, c.tick, c.string) !== null) return { song: clearCell(s, c.mi, c.tick, c.string) };
    if (eventAt(m, c.tick)) return { song: clearColumn(s, c.mi, c.tick) };
    return { song: s };
  });
}

export function inputShape(shape: PaletteShape): void {
  const order = inputSettings().stringOrder;
  commit((s, c) => {
    let next = placeShape(s, c.mi, c.tick, shape);
    const mv = nextStep(next, c);
    if (mv.needsAppend) next = appendMeasures(next, 1);
    return { song: next, cursor: { ...mv.cursor, string: stringSequence(order)[0] } };
  });
}

// ---------- コード ----------

export function tapChordSlot(mi: number, tick: number): void {
  const { selection } = get();
  if (selection) {
    set({ selection: { ...selection, head: mi } });
    return;
  }
  set({ chordTarget: { mi, tick }, padMode: 'chord' });
}

export function setChordFine(chordFine: boolean): void {
  set({ chordFine });
}

/**
 * コードを確定し、次の小節の頭へ進む（最後の小節なら1小節追加）。
 * この曲の押さえ方が登録済みなら、空いているマスに TAB も入れる（設定でオフにできる）。
 */
export function commitChord(name: string): void {
  const target = get().chordTarget;
  if (!target) return;
  const autoVoicing = inputSettings().autoVoicing;
  commit((s) => {
    let next = setChord(s, target.mi, target.tick, name);
    if (autoVoicing) next = applyVoicingAt(next, target.mi, target.tick);
    if (target.mi + 1 >= next.measures.length) next = appendMeasures(next, 1);
    return { song: next };
  });
  set({ chordTarget: { mi: target.mi + 1, tick: 0 } });
}

// ---------- 曲ごとのコードの押さえ方 ----------

export function saveVoicing(chordName: string, strings: (Fret | null)[]): void {
  commit((s) => ({ song: setVoicing(s, chordName, strings) }));
}

export function deleteVoicing(chordName: string): void {
  commit((s) => ({ song: removeVoicing(s, chordName) }));
}

/** 曲中のコード位置に、登録済みの押さえ方をまとめて入れる。入れた数を返す */
export function fillAllVoicings(): number {
  let filled = 0;
  commit((s) => {
    const r = fillVoicings(s);
    filled = r.filled;
    return { song: r.song };
  });
  return filled;
}

export function deleteChord(): void {
  const target = get().chordTarget;
  if (!target) return;
  commit((s) => ({ song: setChord(s, target.mi, target.tick, null) }));
}

export function closeChordPad(): void {
  set({ padMode: 'fret', chordTarget: null });
}

// ---------- 小節 ----------

export function setMeasureDivision(mi: number, division: number): void {
  commit((s) => ({ song: setDivision(s, mi, division) }));
}

/** 小節の長さ（弱起・短い小節）。null で通常の1小節に戻す */
export function setMeasureLengthAt(mi: number, lengthTicks: number | null): void {
  commit((s, c) => ({ song: setMeasureLength(s, mi, lengthTicks), cursor: c }));
}

export function setMeasureSection(mi: number, name: string | null): void {
  commit((s) => ({ song: setSection(s, mi, name) }));
}

export function insertMeasuresAt(index: number, count: number): void {
  commit((s, c) => ({
    song: insertEmptyMeasures(s, index, count),
    cursor: c.mi >= index ? { ...c, mi: c.mi + count } : c,
  }));
}

export function addMeasuresAtEnd(count: number): void {
  commit((s) => ({ song: appendMeasures(s, count) }));
}

export function deleteMeasureRange(start: number, end: number): void {
  const s0 = Math.min(start, end);
  const e0 = Math.max(start, end);
  commit((s, c) => {
    const count = e0 - s0 + 1;
    const mi = c.mi > e0 ? c.mi - count : c.mi >= s0 ? s0 : c.mi;
    return { song: deleteMeasures(s, s0, e0), cursor: { ...c, mi } };
  });
  set({ selection: null, chordTarget: null, padMode: get().padMode === 'chord' ? 'fret' : get().padMode });
}

export function duplicateMeasureRange(start: number, end: number): void {
  commit((s) => ({ song: duplicateRange(s, start, end) }));
}

export function copyMeasures(start: number, end: number): void {
  const song = get().song;
  if (!song) return;
  const s0 = Math.min(start, end);
  const e0 = Math.max(start, end);
  // 先頭の小節に元のテンポを付けておく（別の場所・別の曲に貼っても同じテンポで鳴るように）
  const clip: Clip = {
    timeSig: song.timeSig,
    measures: withSourceTempo(song, s0, structuredClone(song.measures.slice(s0, e0 + 1))),
  };
  set({ clipboard: clip });
  setKV('clipboard', clip).catch(() => undefined);
  showToast(`${clip.measures.length}小節をコピーしました`);
}

export function pasteMeasures(index: number, mode: 'overwrite' | 'insert'): void {
  const { song, clipboard } = get();
  if (!song || !clipboard) return;
  if (clipboard.timeSig !== song.timeSig) {
    showToast(`拍子が違う曲（${clipboard.timeSig}）からは貼り付けできません`);
    return;
  }
  commit((s) => ({
    song: mode === 'overwrite' ? pasteOverwrite(s, index, clipboard.measures) : pasteInsert(s, index, clipboard.measures),
  }));
}

// ---------- 範囲選択 ----------

export function startSelection(mi: number): void {
  set({ selection: { anchor: mi, head: mi } });
}

export function clearSelection(): void {
  set({ selection: null });
}

export function selectionRange(sel: Selection): [number, number] {
  return [Math.min(sel.anchor, sel.head), Math.max(sel.anchor, sel.head)];
}

// ---------- YouTube との同期 ----------

export function setSyncPointAt(mi: number, timeSec: number): void {
  commit((s) => ({ song: setSyncPoint(s, mi, timeSec) }));
}

export function removeSyncPointAt(mi: number): void {
  commit((s) => ({ song: removeSyncPoint(s, mi) }));
}

export function nudgeSyncPointAt(mi: number, deltaSec: number): void {
  commit((s) => ({ song: nudgeSyncPoint(s, mi, deltaSec) }));
}

const bpmOk = (bpm: number) => Number.isFinite(bpm) && bpm >= BPM_MIN && bpm <= BPM_MAX;

/** 曲の最初の BPM */
export function setSongBpm(bpm: number): void {
  if (!bpmOk(bpm)) return;
  commit((s) => ({ song: setStartTempo(s, bpm) }));
}

/** mi 小節目からテンポを変える（null で取り消し）。1小節目は曲の最初の BPM を変える */
export function setMeasureTempoAt(mi: number, bpm: number | null): void {
  if (mi === 0) {
    if (bpm !== null) setSongBpm(bpm);
    return;
  }
  if (bpm !== null && !bpmOk(bpm)) return;
  commit((s) => ({ song: setMeasureTempo(s, mi, bpm) }));
}

// ---------- 曲の情報 ----------

export function updateSongInfo(patch: SongInfoPatch, timeSig?: TimeSig): void {
  commit((s) => {
    // 先に拍子を変えてから、新しい拍子で有効な分割数を当てる
    const base = timeSig && timeSig !== s.timeSig ? changeTimeSig(s, timeSig).song : s;
    const { bpm, ...rest } = patch;
    const withInfo = updateInfo(base, rest);
    return { song: bpm !== undefined ? setStartTempo(withInfo, bpm) : withInfo };
  });
}
