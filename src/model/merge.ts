/**
 * 曲の 3-way マージ（純粋関数）。
 *
 * 2人が同じ共有曲を編集し、端末ごとに定期的に同期するときに使う。
 *   base   = 最後に同期したときのサーバーの曲
 *   local  = この端末の今の曲（同期後に編集あり）
 *   remote = サーバーの最新の曲（同期後に別の端末が更新）
 * 結果はこの端末に表示し、サーバーへ送る。
 *
 * 規則:
 * - ID・作成日時は local のもの。更新日時は local / remote の新しい方。
 * - 曲の項目（曲名・BPM・拍子…など、小節・同期ポイント・押さえ方以外のすべて）は項目ごとに:
 *   片方だけ変えた → その値 / 両方が同じ値に変えた → その値 / 両方が違う値に変えた → local（衝突 +1）
 * - 小節（ID）・同期ポイント（小節ID）・押さえ方（コード名）は、キーごとに同じ規則で追加・削除・変更をまとめる。
 *   両方が同じ小節を変えたときは、小節の項目（division・lengthTicks・bpm・section・chords・events…）ごとに
 *   同じ規則で決める（chords・events は配列まるごとで比べる）。ぶつかった項目は local、衝突は小節1つにつき +1。
 *   分割数と音の位置の食い違いなどは、最後の normalizeSong で直す。
 *   片方が削除・もう片方が中身を変更 → 変更した方を残す（衝突 +1。消えると戻せないため）。
 * - 並び順は mergeKeyed のコメントを参照。
 * - 存在しない小節を指す同期ポイントは捨てる（誰かが追加・変更したものなら衝突 +1）。
 * - 最後にテンポの印を整理し（cleanTempoMarks。意味は変えない）、normalizeSong を通す。
 *
 * 比較はキーの順番によらない（別の端末で JSON.parse したデータはキー順が違うことがある）。
 * 値が undefined のプロパティと、プロパティが無いことは同じとみなす。
 */
import { cleanTempoMarks } from './tempo';
import type { Measure, Song } from './types';
import { normalizeSong } from './validate';

export interface MergeResult {
  song: Song;
  /** 両方が同じ箇所を違う内容に変えた数（曲の項目・小節（項目がいくつぶつかっても1）・同期ポイント・押さえ方・並び順ごとに1） */
  conflicts: number;
}

/** キーの順番によらない深い比較（JSON で表せる値用）。undefined のプロパティ = プロパティ無し */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra).filter((k) => ra[k] !== undefined);
  const kb = Object.keys(rb).filter((k) => rb[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(ra[k], rb[k]));
}

/** ID・作成日時・更新日時以外が同じ（＝編集されていない） */
export function sameSongContent(a: Song, b: Song): boolean {
  const skip = { id: undefined, createdAt: undefined, updatedAt: undefined };
  return deepEqual({ ...a, ...skip }, { ...b, ...skip });
}

// ---------- 1つの値の 3-way ----------

interface Merged<T> {
  /** undefined = 無い（削除された・どちらにも無い） */
  value: T | undefined;
  conflict: boolean;
}

/**
 * 1つの値の 3-way マージ。undefined = その側に無い。
 * keepModified: 片方が削除・もう片方が変更のとき、変更した方を残す（コレクションの要素用）。
 * false なら常に local を取る（曲の項目用）。
 */
function merge3<T>(b: T | undefined, l: T | undefined, r: T | undefined, keepModified: boolean): Merged<T> {
  if (deepEqual(l, r)) return { value: l, conflict: false };
  if (deepEqual(b, l)) return { value: r, conflict: false };
  if (deepEqual(b, r)) return { value: l, conflict: false };
  if (keepModified && l === undefined) return { value: r, conflict: true };
  return { value: l, conflict: true };
}

/** オブジェクトの項目ごとの 3-way（キーの並びは local を優先）。undefined になった項目は持たない */
function mergeFields(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
  skip: ReadonlySet<string> = new Set(),
): { fields: Record<string, unknown>; conflicts: number } {
  const fields: Record<string, unknown> = {};
  let conflicts = 0;
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base)])) {
    if (skip.has(k)) continue;
    const m = merge3(base[k], local[k], remote[k], false);
    if (m.conflict) conflicts++;
    if (m.value !== undefined) fields[k] = m.value;
  }
  return { fields, conflicts };
}

/** 両方が同じ小節を変えたとき: 小節の項目ごとに 3-way。いくつ項目がぶつかっても衝突は1 */
function mergeMeasure(b: Measure, l: Measure, r: Measure): Merged<Measure> {
  const whole = merge3(b, l, r, false);
  if (!whole.conflict) return whole; // 片方だけの変更・同じ変更は、その小節をそのまま使う
  const rec = (m: Measure) => m as unknown as Record<string, unknown>;
  const { fields, conflicts } = mergeFields(rec(b), rec(l), rec(r));
  return { value: fields as unknown as Measure, conflict: conflicts > 0 };
}

// ---------- キー付きの並び（小節・同期ポイント・押さえ方）----------

interface Indexed<T> {
  /** 並び順（同じキーが複数あれば最初のものだけ） */
  keys: string[];
  map: Map<string, T>;
}

function indexByKey<T>(list: readonly T[], keyOf: (item: T) => string): Indexed<T> {
  const keys: string[] = [];
  const map = new Map<string, T>();
  for (const item of list) {
    const k = keyOf(item);
    if (map.has(k)) continue;
    map.set(k, item);
    keys.push(k);
  }
  return { keys, map };
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/** side が base にあった要素同士の前後関係を変えたか（追加・削除だけなら false） */
function reordered(base: Indexed<unknown>, side: Indexed<unknown>): boolean {
  return !sameOrder(
    base.keys.filter((k) => side.map.has(k)),
    side.keys.filter((k) => base.map.has(k)),
  );
}

/**
 * キー付きの並びの 3-way マージ。
 *
 * 中身: キーごとに merge3（keepModified）。mergeBoth があれば、3つともにあるキーはそれで決める（小節の項目ごと）。
 *
 * 並び順の規則（決定的）:
 *  1. 基準にする側を決める。local だけが base の要素同士の前後関係を変えた（並べ替えた）なら local、
 *     それ以外は remote。両方が違う並べ替えをしたときは remote の順で、衝突 +1。
 *  2. 基準の側の順に、結果に残る要素を並べる（削除された要素は除く）。
 *  3. 基準の側に無いが結果に残る要素（もう片方で追加された要素・基準の側で削除されたが変更が残った要素）を、
 *     その要素がある側の順に1つずつ、「その側の並びで直前にあって、すでに結果にある要素」の直後に入れる。
 *     そういう要素が無ければ先頭に入れる。続けて追加された要素は、前に入れた要素の直後に入るので順番が保たれる。
 *  例: base [A,B]、local [A,X,B]、remote [A,Y,B] → [A,X,Y,B]（同じ位置への追加は local が前）
 */
function mergeKeyed<T>(
  base: readonly T[],
  local: readonly T[],
  remote: readonly T[],
  keyOf: (item: T) => string,
  mergeBoth?: (b: T, l: T, r: T) => Merged<T>,
): { items: T[]; conflicts: number } {
  const B = indexByKey(base, keyOf);
  const L = indexByKey(local, keyOf);
  const R = indexByKey(remote, keyOf);
  let conflicts = 0;

  const merged = new Map<string, T>();
  for (const k of new Set([...L.keys, ...R.keys, ...B.keys])) {
    const b = B.map.get(k);
    const l = L.map.get(k);
    const r = R.map.get(k);
    const m =
      mergeBoth && b !== undefined && l !== undefined && r !== undefined ? mergeBoth(b, l, r) : merge3(b, l, r, true);
    if (m.conflict) conflicts++;
    if (m.value !== undefined) merged.set(k, m.value);
  }

  const localMoved = reordered(B, L);
  const remoteMoved = reordered(B, R);
  if (localMoved && remoteMoved) {
    const inAll = (k: string) => B.map.has(k) && L.map.has(k) && R.map.has(k);
    if (!sameOrder(L.keys.filter(inAll), R.keys.filter(inAll))) conflicts++;
  }
  const [primary, secondary] = localMoved && !remoteMoved ? [L.keys, R.keys] : [R.keys, L.keys];

  const order = primary.filter((k) => merged.has(k));
  const placed = new Set(order);
  secondary.forEach((k, i) => {
    if (!merged.has(k) || placed.has(k)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      if (placed.has(secondary[j])) {
        at = order.indexOf(secondary[j]) + 1;
        break;
      }
    }
    order.splice(at, 0, k);
    placed.add(k);
  });
  return { items: order.map((k) => merged.get(k) as T), conflicts };
}

// ---------- 曲 ----------

/** 曲の項目ではなく、別に扱うもの */
const SPECIAL_KEYS = new Set(['id', 'createdAt', 'updatedAt', 'measures', 'syncPoints', 'voicings']);

function finish(song: Song): Song {
  return normalizeSong(cleanTempoMarks(song));
}

/** 曲の 3-way マージ。base = 最後に同期したサーバーの曲、local = この端末の曲、remote = サーバーの最新の曲 */
export function mergeSongs(base: Song, local: Song, remote: Song): MergeResult {
  const identity = {
    id: local.id,
    createdAt: local.createdAt,
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
  };
  if (sameSongContent(local, base)) return { song: finish({ ...remote, ...identity }), conflicts: 0 };
  if (sameSongContent(remote, base)) return { song: finish({ ...local, ...identity }), conflicts: 0 };

  // 曲の項目（local のキー順を優先）
  const rec = (s: Song) => s as unknown as Record<string, unknown>;
  const info = mergeFields(rec(base), rec(local), rec(remote), SPECIAL_KEYS);
  const fields = info.fields;
  let conflicts = info.conflicts;

  // 小節
  const ms = mergeKeyed(base.measures, local.measures, remote.measures, (m) => m.id, mergeMeasure);
  conflicts += ms.conflicts;
  let measures = ms.items;
  if (measures.length === 0) {
    // 両方の削除が重なって1つも残らない → local の小節をそのまま使う
    measures = local.measures;
    conflicts++;
  }

  // 同期ポイント（残った小節を指すものだけ、小節の順に）
  const sp = mergeKeyed(base.syncPoints, local.syncPoints, remote.syncPoints, (p) => p.measureId);
  conflicts += sp.conflicts;
  const measureIndex = new Map(measures.map((m, i) => [m.id, i]));
  const baseSync = indexByKey(base.syncPoints, (p) => p.measureId).map;
  const syncPoints = sp.items.filter((p) => {
    if (measureIndex.has(p.measureId)) return true;
    // 誰かが追加・変更したポイントが、もう片方の小節の削除で消える
    if (!deepEqual(p, baseSync.get(p.measureId))) conflicts++;
    return false;
  });
  syncPoints.sort((a, b) => (measureIndex.get(a.measureId) ?? 0) - (measureIndex.get(b.measureId) ?? 0));

  // 曲ごとの押さえ方（古いデータには無い）
  const vo = mergeKeyed(base.voicings ?? [], local.voicings ?? [], remote.voicings ?? [], (v) => v.chordName);
  conflicts += vo.conflicts;
  const hasVoicings = vo.items.length > 0 || local.voicings !== undefined || remote.voicings !== undefined;

  const song = {
    id: identity.id,
    ...fields,
    measures,
    syncPoints,
    ...(hasVoicings ? { voicings: vo.items } : {}),
    createdAt: identity.createdAt,
    updatedAt: identity.updatedAt,
  } as Song;
  return { song: finish(song), conflicts };
}
