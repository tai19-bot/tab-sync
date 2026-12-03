import { describe, expect, it } from 'vitest';
import { createSong } from '../model/song';
import type { SyncEntry } from '../share/protocol';
import { parseRoute } from '../ui/router';
import {
  adoptDecision,
  parseSyncHash,
  parseSyncLink,
  planIndex,
  syncLinkUrl,
  trashEntries,
  type PlanInput,
  type SongSyncState,
} from './devicePlan';

const TOKEN = 'a'.repeat(64);

const entry = (songId: string, version: number, deletedAt?: number): SyncEntry => ({
  songId,
  version,
  updatedAt: 1000 + version,
  title: songId,
  ...(deletedAt !== undefined ? { deletedAt } : {}),
});

const st = (version: number): SongSyncState => ({ version, syncedAt: 1 });

function plan(p: Partial<PlanInput>) {
  return planIndex({
    entries: [],
    states: {},
    localIds: new Set(),
    dirty: new Set(),
    busy: new Set(),
    ...p,
  });
}

describe('つなぐリンク', () => {
  it('作ったリンクから id と合言葉を取り出せる（合言葉は # の後ろ）', () => {
    const url = syncLinkUrl('https://tab-sync.tai-apps.workers.dev', 'AbC123xyz789', TOKEN);
    expect(url).toBe(`https://tab-sync.tai-apps.workers.dev/sync#AbC123xyz789.${TOKEN}`);
    expect(parseSyncLink(url)).toEqual({ id: 'AbC123xyz789', token: TOKEN });
    expect(parseSyncLink(`  同期リンク ${url}  `)).toEqual({ id: 'AbC123xyz789', token: TOKEN });
    expect(parseSyncHash(`#AbC123xyz789.${TOKEN}`)).toEqual({ id: 'AbC123xyz789', token: TOKEN });
  });
  it('形の違うものは null（途中で切れたリンク・共有リンク・空）', () => {
    expect(parseSyncLink('')).toBeNull();
    expect(parseSyncLink('https://x.dev/sync#AbC123xyz789')).toBeNull();
    expect(parseSyncLink('https://x.dev/sync#AbC123xyz789.abc')).toBeNull();
    expect(parseSyncLink(`https://x.dev/l/AbC123xyz789.${TOKEN}`)).toBeNull();
    expect(parseSyncHash('')).toBeNull();
  });
  it('/sync は同期の画面', () => {
    expect(parseRoute('/sync', `#AbC123xyz789.${TOKEN}`)).toEqual({ name: 'sync' });
    expect(parseRoute('/sync/', '')).toEqual({ name: 'sync' });
  });
});

describe('planIndex（目録との突き合わせ）', () => {
  it('ほかの端末でごみ箱へ入れた曲: 変更が無ければこの端末から消す', () => {
    expect(plan({ entries: [entry('a', 2, 99)], states: { a: st(2) }, localIds: new Set(['a']) })).toEqual([
      { type: 'removeLocal', songId: 'a' },
    ]);
  });
  it('ごみ箱へ入れられても、この端末に送っていない変更があれば消さずに送る（直すほうを優先）', () => {
    expect(
      plan({ entries: [entry('a', 2, 99)], states: { a: st(2) }, localIds: new Set(['a']), dirty: new Set(['a']) }),
    ).toEqual([{ type: 'keepEdited', songId: 'a' }]);
  });
  it('同期していない曲がごみ箱にあっても、この端末の曲には触らない', () => {
    expect(plan({ entries: [entry('a', 2, 99)], localIds: new Set(['a']) })).toEqual([]);
  });
  it('目録から消えた曲（ほかの端末で同期をやめた）は、同期の記録だけ消す（曲を消す指示は出さない）', () => {
    const actions = plan({ entries: [entry('b', 1)], states: { a: st(3), b: st(1) }, localIds: new Set(['a', 'b']) });
    expect(actions).toEqual([{ type: 'forget', songId: 'a' }]);
    expect(actions.some((x) => x.type === 'removeLocal')).toBe(false);
  });
  it('空の目録でも、この端末の曲を消す指示は出さない', () => {
    const actions = plan({ entries: [], states: { a: st(1), b: st(2) }, localIds: new Set(['a', 'b']), dirty: new Set(['b']) });
    expect(actions.every((x) => x.type === 'forget')).toBe(true);
  });
  it('送っていない操作がある曲には触らない', () => {
    expect(
      plan({
        entries: [entry('a', 2, 99), entry('b', 1)],
        states: { a: st(2), c: st(1) },
        localIds: new Set(['a', 'b', 'c']),
        busy: new Set(['a', 'b', 'c']),
      }),
    ).toEqual([]);
  });
  it('ほかの端末で足された曲は受け取る。同じ id の曲がこの端末にあれば、中身を比べてつなぐ', () => {
    expect(plan({ entries: [entry('n', 1), entry('m', 4)], localIds: new Set(['m']) })).toEqual([
      { type: 'download', entry: entry('n', 1) },
      { type: 'adopt', entry: entry('m', 4) },
    ]);
  });
  it('サーバーの版が進んでいれば取り込む。同じ版で変更があれば送る。どちらも無ければ何もしない', () => {
    expect(
      plan({
        entries: [entry('a', 3), entry('b', 2), entry('c', 5)],
        states: { a: st(2), b: st(2), c: st(5) },
        localIds: new Set(['a', 'b', 'c']),
        dirty: new Set(['b']),
      }),
    ).toEqual([
      { type: 'pull', songId: 'a' },
      { type: 'push', songId: 'b' },
    ]);
  });
  it('記録だけ残って曲が無いときは、消えたままにせず入れ直す', () => {
    expect(plan({ entries: [entry('a', 2)], states: { a: st(2) } })).toEqual([{ type: 'download', entry: entry('a', 2) }]);
  });
});

describe('adoptDecision', () => {
  it('中身が同じならそのままつなぐ（id・日時の違いは見ない）', () => {
    const a = createSong({ title: '曲' });
    expect(adoptDecision(a, { ...structuredClone(a), updatedAt: a.updatedAt + 5000 })).toBe('same');
  });
  it('中身が違えば、両方を残す', () => {
    const a = createSong({ title: '曲' });
    expect(adoptDecision(a, { ...a, title: '別の曲名' })).toBe('keepBoth');
  });
});

describe('trashEntries', () => {
  it('ごみ箱の曲だけを、新しく入れた順に', () => {
    expect(trashEntries([entry('a', 1, 10), entry('b', 1), entry('c', 1, 30)]).map((e) => e.songId)).toEqual(['c', 'a']);
    expect(trashEntries(null)).toEqual([]);
  });
});
