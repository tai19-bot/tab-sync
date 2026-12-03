/**
 * 曲データを変更する純粋関数群。
 * どの関数も引数を書き換えず、新しい Song を返す（変更が無ければ同じオブジェクトを返す）。
 * 変更されていない小節は同じオブジェクトのまま共有されるので、
 * React の再描画も元に戻す履歴も、変わった小節の分だけで済む。
 */
import { cloneMeasure, createMeasure, emptyStrings } from './song';
import { canHaveTech, notesEvent } from './technique';
import { barDurations, cleanTempoMarks, keepTempoAt, roundBpm, tempoAt } from './tempo';
import { isOnGrid, isValidDivision, lengthOptions, mapDivision, ticksPerBar } from './time';
import type { Fret, Measure, Song, StringCell, SyncPoint, TabEvent, Technique, TimeSig } from './types';

// ---------- 内部ヘルパー ----------

function withMeasure(song: Song, mi: number, fn: (m: Measure) => Measure): Song {
  const m = song.measures[mi];
  if (!m) return song;
  const next = fn(m);
  if (next === m) return song;
  const measures = song.measures.slice();
  measures[mi] = next;
  return { ...song, measures };
}

function upsertEvent(events: TabEvent[], ev: TabEvent): TabEvent[] {
  const out = events.filter((e) => e.tick !== ev.tick);
  out.push(ev);
  out.sort((a, b) => a.tick - b.tick);
  return out;
}

function removeEventAt(events: TabEvent[], tick: number): TabEvent[] {
  return events.filter((e) => e.tick !== tick);
}

function isAllEmpty(strings: StringCell[]): boolean {
  return strings.every((s) => s === null);
}

function sameStrings(a: StringCell[], b: StringCell[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function eventAt(m: Measure, tick: number): TabEvent | undefined {
  return m.events.find((e) => e.tick === tick);
}

export function cellAt(m: Measure, tick: number, stringIdx: number): StringCell {
  const ev = eventAt(m, tick);
  return ev?.type === 'notes' ? (ev.strings[stringIdx] ?? null) : null;
}

// ---------- TAB の入力 ----------

export function setFret(song: Song, mi: number, tick: number, stringIdx: number, fret: Fret): Song {
  return withMeasure(song, mi, (m) => {
    const ev = eventAt(m, tick);
    if (ev?.type === 'notes' && ev.strings[stringIdx] === fret) return m;
    const strings = ev?.type === 'notes' ? ev.strings.slice() : emptyStrings();
    strings[stringIdx] = fret;
    // 数字を変えても奏法はそのまま（× にしたときは消える）
    const techs = ev?.type === 'notes' ? ev.techs : undefined;
    return { ...m, events: upsertEvent(m.events, notesEvent(tick, strings, techs)) };
  });
}

export function clearCell(song: Song, mi: number, tick: number, stringIdx: number): Song {
  return withMeasure(song, mi, (m) => {
    const ev = eventAt(m, tick);
    if (ev?.type !== 'notes' || ev.strings[stringIdx] === null) return m;
    const strings = ev.strings.slice();
    strings[stringIdx] = null;
    const events = isAllEmpty(strings)
      ? removeEventAt(m.events, tick)
      : upsertEvent(m.events, notesEvent(tick, strings, ev.techs));
    return { ...m, events };
  });
}

export function clearColumn(song: Song, mi: number, tick: number): Song {
  return withMeasure(song, mi, (m) => (eventAt(m, tick) ? { ...m, events: removeEventAt(m.events, tick) } : m));
}

/** 休符マーカーを置く。既に休符なら取り除く */
export function toggleRest(song: Song, mi: number, tick: number): Song {
  return withMeasure(song, mi, (m) => {
    const ev = eventAt(m, tick);
    const events = ev?.type === 'rest' ? removeEventAt(m.events, tick) : upsertEvent(m.events, { tick, type: 'rest' });
    return { ...m, events };
  });
}

/** 1列（6弦分）をまとめて置き換える */
export function setColumn(song: Song, mi: number, tick: number, strings: StringCell[]): Song {
  return withMeasure(song, mi, (m) => {
    const ev = eventAt(m, tick);
    if (isAllEmpty(strings)) return ev ? { ...m, events: removeEventAt(m.events, tick) } : m;
    if (ev?.type === 'notes' && sameStrings(ev.strings, strings)) return m;
    // 置き換えた後も数字が入っている弦の奏法は残す
    const techs = ev?.type === 'notes' ? ev.techs : undefined;
    return { ...m, events: upsertEvent(m.events, notesEvent(tick, strings.slice(0, 6), techs)) };
  });
}

/** 音に奏法を付ける（null で外す）。フレット番号が入っていないマスには付けない（同じ曲を返す） */
export function setTechnique(song: Song, mi: number, tick: number, stringIdx: number, tech: Technique | null): Song {
  return withMeasure(song, mi, (m) => {
    const ev = eventAt(m, tick);
    if (ev?.type !== 'notes' || !canHaveTech(ev.strings[stringIdx])) return m;
    if ((ev.techs?.[stringIdx] ?? null) === tech) return m;
    const techs = ev.techs ? ev.techs.slice() : ev.strings.map(() => null);
    techs[stringIdx] = tech;
    return { ...m, events: upsertEvent(m.events, notesEvent(tick, ev.strings, techs)) };
  });
}

/**
 * パレットの押さえ方を置く。
 * そのマスにコード名が無く、同じ小節の直前のコードとも違うときは、コード名も付ける。
 */
export function placeShape(
  song: Song,
  mi: number,
  tick: number,
  shape: { strings: StringCell[]; chordName?: string },
): Song {
  let next = setColumn(song, mi, tick, shape.strings);
  const name = shape.chordName?.trim();
  if (name) {
    const m = next.measures[mi];
    const hasAt = m.chords.some((c) => c.tick === tick);
    const prev = m.chords.filter((c) => c.tick < tick).sort((a, b) => b.tick - a.tick)[0];
    if (!hasAt && prev?.name !== name) next = setChord(next, mi, tick, name);
  }
  return next;
}

// ---------- コード・セクション ----------

export function setChord(song: Song, mi: number, tick: number, name: string | null): Song {
  return withMeasure(song, mi, (m) => {
    const trimmed = name?.trim() ?? '';
    const existing = m.chords.find((c) => c.tick === tick);
    if ((existing?.name ?? '') === trimmed) return m;
    const chords = m.chords.filter((c) => c.tick !== tick);
    if (trimmed) chords.push({ tick, name: trimmed });
    chords.sort((a, b) => a.tick - b.tick);
    return { ...m, chords };
  });
}

export function setSection(song: Song, mi: number, name: string | null): Song {
  return withMeasure(song, mi, (m) => {
    const trimmed = name?.trim() ?? '';
    if ((m.section ?? '') === trimmed) return m;
    const { section: _old, ...rest } = m;
    return trimmed ? { ...rest, section: trimmed } : rest;
  });
}

// ---------- 分割数 ----------

/** 分割数を変えたときにグリッドから外れて消える音の数 */
export function countOffGrid(m: Measure, ts: TimeSig, division: number): number {
  return m.events.filter((e) => !isOnGrid(ts, division, e.tick)).length;
}

/** 分割数を変える。グリッドから外れる音は削除される（呼び出し側で事前に確認すること） */
export function setDivision(song: Song, mi: number, division: number): Song {
  if (!isValidDivision(song.timeSig, division)) return song;
  return withMeasure(song, mi, (m) => {
    if (m.division === division) return m;
    const events = m.events.filter((e) => isOnGrid(song.timeSig, division, e.tick));
    return { ...m, division, events };
  });
}

// ---------- 小節の長さ（弱起・短い小節） ----------

/** 長さを lengthTicks にしたとき、はみ出して消える音・コードの数 */
export function countBeyondLength(m: Measure, lengthTicks: number): number {
  return m.events.filter((e) => e.tick >= lengthTicks).length + m.chords.filter((c) => c.tick >= lengthTicks).length;
}

/**
 * 小節の長さを変える（null・通常の長さ以上で通常の1小節に戻す）。
 * 短くしてはみ出す音・コードは削除される（呼び出し側で事前に確認すること）。
 */
export function setMeasureLength(song: Song, mi: number, lengthTicks: number | null): Song {
  const full = ticksPerBar(song.timeSig);
  const next = lengthTicks === null || !Number.isInteger(lengthTicks) || lengthTicks <= 0 || lengthTicks >= full ? undefined : lengthTicks;
  return withMeasure(song, mi, (m) => {
    if (m.lengthTicks === next) return m;
    const { lengthTicks: _old, ...rest } = m;
    if (next === undefined) return rest;
    return {
      ...rest,
      lengthTicks: next,
      events: m.events.filter((e) => e.tick < next),
      chords: m.chords.filter((c) => c.tick < next),
    };
  });
}

// ---------- 小節の追加・削除・コピー ----------

export function insertMeasures(song: Song, index: number, measures: Measure[]): Song {
  if (measures.length === 0) return song;
  const arr = song.measures.slice();
  arr.splice(Math.max(0, Math.min(index, arr.length)), 0, ...measures);
  return { ...song, measures: arr };
}

export function insertEmptyMeasures(song: Song, index: number, count: number): Song {
  const ms = Array.from({ length: count }, () => createMeasure(song.defaultDivision));
  return insertMeasures(song, index, ms);
}

export function appendMeasures(song: Song, count: number): Song {
  return insertEmptyMeasures(song, song.measures.length, count);
}

/**
 * start〜end（両端を含む）の小節を削除する。小節は最低1つ残す。
 * - 削除した小節に付いていた同期ポイントは、後ろに残る最初の小節へ、
 *   テンポで計算した時刻ごと移す（以降の小節の時刻が変わらないように）。
 * - 削除した小節にテンポ変更があれば、後ろに残る最初の小節へ引き継ぐ（以降のテンポが変わらないように）。
 */
export function deleteMeasures(song: Song, start: number, end: number): Song {
  const n = song.measures.length;
  const s = Math.max(0, Math.min(start, end));
  const e = Math.min(n - 1, Math.max(start, end));
  if (s > e) return song;

  if (e - s + 1 >= n) {
    const m = createMeasure(song.defaultDivision);
    return { ...song, measures: [m], syncPoints: [{ measureId: m.id, timeSec: 0 }] };
  }

  const durations = barDurations(song);
  const measures = song.measures.filter((_, i) => i < s || i > e);
  // テンポの引き継ぎ: 削除範囲の最後のテンポが、残る直後の小節で途切れないようにする
  if (e + 1 < n && song.measures[e + 1].bpm === undefined) {
    const tempoAfterRange = tempoAt(song, e);
    const tempoBeforeRange = tempoAt(song, s - 1);
    if (tempoAfterRange !== tempoBeforeRange) {
      const k = s; // 削除後、元の e+1 の小節は s 番目になる
      measures[k] = { ...measures[k], bpm: tempoAfterRange };
    }
  }
  const indexOf = new Map(song.measures.map((m, i) => [m.id, i]));
  const survivorAfter = e + 1 < n ? song.measures[e + 1] : undefined;

  const syncPoints: SyncPoint[] = [];
  const used = new Set<string>();
  // 残る同期ポイントを先に確定させる（移動してきたポイントより優先）
  for (const p of song.syncPoints) {
    const i = indexOf.get(p.measureId);
    if (i !== undefined && (i < s || i > e)) {
      syncPoints.push(p);
      used.add(p.measureId);
    }
  }
  // 削除範囲内に複数のポイントがあるときは、残る小節に一番近い（後ろの）ポイントを基準に移す
  if (survivorAfter && !used.has(survivorAfter.id)) {
    let closest: { p: SyncPoint; i: number } | null = null;
    for (const p of song.syncPoints) {
      const i = indexOf.get(p.measureId);
      if (i === undefined || i < s || i > e) continue;
      if (!closest || i > closest.i) closest = { p, i };
    }
    if (closest) {
      let skipped = 0;
      for (let i = closest.i; i <= e; i++) skipped += durations[i];
      syncPoints.push({
        ...closest.p,
        measureId: survivorAfter.id,
        timeSec: closest.p.timeSec + skipped,
      });
    }
  }
  if (syncPoints.length === 0) syncPoints.push({ measureId: measures[0].id, timeSec: 0 });
  const order = new Map(measures.map((m, i) => [m.id, i]));
  syncPoints.sort((a, b) => (order.get(a.measureId) ?? 0) - (order.get(b.measureId) ?? 0));
  // 1小節目に引き継いだテンポは「曲の最初の BPM」にする
  return cleanTempoMarks({ ...song, measures, syncPoints });
}

/**
 * コピーした小節の先頭に、元のテンポを明示する（テンポの印が無い小節でも、
 * 貼り付け先の直前のテンポではなく、元の小節のテンポで鳴るように）
 */
export function withSourceTempo(song: Song, start: number, measures: Measure[]): Measure[] {
  if (measures.length === 0 || measures[0].bpm !== undefined) return measures;
  return [{ ...measures[0], bpm: tempoAt(song, start) }, ...measures.slice(1)];
}

/** start〜end をコピーして、その直後に挿入する（テンポも元のまま。後ろの小節のテンポは変えない） */
export function duplicateRange(song: Song, start: number, end: number): Song {
  const s = Math.min(start, end);
  const e = Math.max(start, end);
  const copies = withSourceTempo(song, s, song.measures.slice(s, e + 1).map(cloneMeasure));
  let next = insertMeasures(song, e + 1, copies);
  if (e + 1 < song.measures.length) next = keepTempoAt(next, e + 1 + copies.length, tempoAt(song, e + 1));
  return cleanTempoMarks(next);
}

/**
 * index の小節から順に上書きで貼り付ける（足りなければ末尾に追加）。小節IDは貼り付け先のものを残す。
 * コピー元のテンポが分からないときは、貼り付け先のテンポのまま。後ろの小節のテンポは変えない。
 */
export function pasteOverwrite(song: Song, index: number, clip: Measure[]): Song {
  if (clip.length === 0) return song;
  const measures = song.measures.slice();
  const start = Math.max(0, index);
  const src = clip[0].bpm === undefined ? [{ ...clip[0], bpm: tempoAt(song, start) }, ...clip.slice(1)] : clip;
  src.forEach((c, k) => {
    const i = start + k;
    const copy = structuredClone(c);
    if (i < measures.length) measures[i] = { ...copy, id: measures[i].id };
    else measures.push({ ...copy, id: cloneMeasure(c).id });
  });
  let next: Song = { ...song, measures };
  const after = start + clip.length;
  if (after < song.measures.length) next = keepTempoAt(next, after, tempoAt(song, after));
  return cleanTempoMarks(next);
}

/** index の位置に挿入で貼り付ける（後ろの小節のテンポは変えない） */
export function pasteInsert(song: Song, index: number, clip: Measure[]): Song {
  if (clip.length === 0) return song;
  const at = Math.max(0, Math.min(index, song.measures.length));
  let next = insertMeasures(song, at, clip.map(cloneMeasure));
  if (at < song.measures.length) next = keepTempoAt(next, at + clip.length, tempoAt(song, at));
  return cleanTempoMarks(next);
}

// ---------- 曲の情報 ----------

export type SongInfoPatch = Partial<Pick<Song, 'title' | 'artist' | 'bpm' | 'defaultDivision' | 'youtube'>>;

export function updateInfo(song: Song, patch: SongInfoPatch): Song {
  const next = { ...song, ...patch };
  if (!isValidDivision(next.timeSig, next.defaultDivision)) next.defaultDivision = song.defaultDivision;
  const sameYoutube =
    next.youtube === song.youtube ||
    (next.youtube !== null &&
      song.youtube !== null &&
      next.youtube.url === song.youtube.url &&
      next.youtube.videoId === song.youtube.videoId);
  const unchanged =
    next.title === song.title &&
    next.artist === song.artist &&
    next.bpm === song.bpm &&
    next.defaultDivision === song.defaultDivision &&
    sameYoutube;
  return unchanged ? song : next;
}

/**
 * 拍子を変える。各小節の分割数を移し替え、新しい拍子に収まらない音・コードは削除する。
 * dropped（削除される数）を見て、呼び出し側で確認を出すこと。
 */
export function changeTimeSig(song: Song, ts: TimeSig): { song: Song; dropped: number } {
  if (song.timeSig === ts) return { song, dropped: 0 };
  const bar = ticksPerBar(ts);
  let dropped = 0;
  const measures = song.measures.map((m) => {
    const division = mapDivision(song.timeSig, ts, m.division);
    // 短い小節は、新しい拍子でも選べる長さならそのまま、それ以外は通常の1小節に戻す
    const { lengthTicks: oldLen, ...base } = m;
    const keepLen = oldLen !== undefined && lengthOptions(ts).includes(oldLen) && oldLen < bar ? oldLen : undefined;
    const len = keepLen ?? bar;
    const events = m.events.filter((e) => {
      const ok = e.tick < len && isOnGrid(ts, division, e.tick);
      if (!ok) dropped++;
      return ok;
    });
    const chords = m.chords.filter((c) => {
      const ok = c.tick < len;
      if (!ok) dropped++;
      return ok;
    });
    return { ...base, ...(keepLen !== undefined ? { lengthTicks: keepLen } : {}), division, events, chords };
  });
  return {
    song: {
      ...song,
      timeSig: ts,
      defaultDivision: mapDivision(song.timeSig, ts, song.defaultDivision),
      measures,
    },
    dropped,
  };
}

// ---------- テンポ変更 ----------

/**
 * mi 小節目からテンポを変える（null で変更を取り消す）。
 * 直前と同じテンポを指定したときは、変更の印を付けない（取り消す）。
 */
export function setMeasureTempo(song: Song, mi: number, bpm: number | null): Song {
  const m = song.measures[mi];
  if (!m) return song;
  const rounded = bpm === null || !Number.isFinite(bpm) ? 0 : roundBpm(Math.min(999, bpm));
  const value = rounded > 0 ? rounded : undefined;
  const before = tempoAt(song, mi - 1);
  const next = value === undefined || value === before ? undefined : value;
  if (m.bpm === next) return song;
  const { bpm: _old, ...rest } = m;
  return withMeasure(song, mi, () => (next === undefined ? rest : { ...rest, bpm: next }));
}

/** 曲の最初のテンポを変える（1小節目にテンポの印があれば、それも置き換える） */
export function setStartTempo(song: Song, bpm: number): Song {
  if (!Number.isFinite(bpm) || bpm <= 0) return song;
  const value = roundBpm(Math.min(999, bpm));
  const first = song.measures[0];
  if (song.bpm === value && first?.bpm === undefined) return song;
  let measures = song.measures;
  if (first?.bpm !== undefined) {
    const { bpm: _old, ...rest } = first;
    measures = [rest, ...song.measures.slice(1)];
  }
  return cleanTempoMarks({ ...song, bpm: value, measures });
}

// ---------- 曲ごとのコードの押さえ方 ----------

export function voicingFor(song: Song, chordName: string): StringCell[] | null {
  const name = chordName.trim();
  return song.voicings?.find((v) => v.chordName === name)?.strings ?? null;
}

/** 登録（同じコード名があれば置き換え） */
export function setVoicing(song: Song, chordName: string, strings: StringCell[]): Song {
  const name = chordName.trim();
  if (!name || isAllEmpty(strings)) return song;
  const list = song.voicings ?? [];
  const i = list.findIndex((v) => v.chordName === name);
  if (i >= 0 && sameStrings(list[i].strings, strings)) return song;
  const next = list.slice();
  const entry = { chordName: name, strings: strings.slice(0, 6) };
  if (i >= 0) next[i] = entry;
  else next.push(entry);
  return { ...song, voicings: next };
}

export function removeVoicing(song: Song, chordName: string): Song {
  const name = chordName.trim();
  const list = song.voicings ?? [];
  const next = list.filter((v) => v.chordName !== name);
  return next.length === list.length ? song : { ...song, voicings: next };
}

/**
 * (mi, tick) にコードがあり、この曲の押さえ方が登録済みで、
 * そのマスが空いていて（音も休符も無い）マス目の上なら、押さえ方を TAB に入れる。
 */
export function applyVoicingAt(song: Song, mi: number, tick: number): Song {
  const m = song.measures[mi];
  if (!m || eventAt(m, tick) || !isOnGrid(song.timeSig, m.division, tick)) return song;
  const chord = m.chords.find((c) => c.tick === tick);
  const strings = chord ? voicingFor(song, chord.name) : null;
  return strings ? setColumn(song, mi, tick, strings) : song;
}

/** 曲中のすべてのコード位置に、登録済みの押さえ方を入れる（空いているマスだけ） */
export function fillVoicings(song: Song): { song: Song; filled: number } {
  let next = song;
  let filled = 0;
  song.measures.forEach((m, mi) => {
    for (const c of m.chords) {
      const after = applyVoicingAt(next, mi, c.tick);
      if (after !== next) filled++;
      next = after;
    }
  });
  return { song: next, filled };
}

/** 曲中に出てくるコード名（重複なし・出現順） */
export function usedChordNames(song: Song): string[] {
  const seen = new Set<string>();
  for (const m of song.measures) for (const c of m.chords) seen.add(c.name);
  return [...seen];
}
