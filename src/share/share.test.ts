import { describe, expect, it } from 'vitest';
import { FutureSchemaError } from '../model/migrate';
import { createSong } from '../model/song';
import { copyAsMySong, parseSharedSong } from '../model/validate';
import { parseRoute } from '../ui/router';
import { parseShareLink } from './api';

describe('parseShareLink', () => {
  it('固定リンク（/s/）と連動リンク（/l/）から種類と id を取り出す', () => {
    expect(parseShareLink('https://tab-sync.tai-apps.workers.dev/s/AbC123xyz789')).toEqual({ kind: 'snapshot', id: 'AbC123xyz789' });
    expect(parseShareLink('https://tab-sync.tai-apps.workers.dev/l/AbC123xyz789')).toEqual({ kind: 'live', id: 'AbC123xyz789' });
    expect(parseShareLink('  https://x.dev/s/AbC123xyz789/  ')?.id).toBe('AbC123xyz789');
    expect(parseShareLink('https://x.dev/l/AbC123xyz789?from=line#top')).toEqual({ kind: 'live', id: 'AbC123xyz789' });
    expect(parseShareLink('「曲」のTAB譜 https://x.dev/s/AbC123xyz789')?.id).toBe('AbC123xyz789');
  });
  it('共有リンクでないものは null', () => {
    expect(parseShareLink('')).toBeNull();
    expect(parseShareLink('こんにちは')).toBeNull();
    expect(parseShareLink('AbC123xyz789')).toBeNull();
    expect(parseShareLink('https://x.dev/song/AbC123xyz789')).toBeNull();
    expect(parseShareLink('https://x.dev/s/ab')).toBeNull();
    expect(parseShareLink('https://x.dev/s/abc-def-ghi')).toBeNull();
  });
});

describe('parseRoute', () => {
  it('/s/<id> は固定リンク、/l/<id> は連動リンクの画面', () => {
    expect(parseRoute('/s/AbC123', '')).toEqual({ name: 'shared', id: 'AbC123' });
    expect(parseRoute('/l/AbC123', '')).toEqual({ name: 'live', id: 'AbC123' });
    expect(parseRoute('/s/AbC123/', '#/song/x')).toEqual({ name: 'shared', id: 'AbC123' });
  });
  it('# の画面は今まで通り', () => {
    expect(parseRoute('/', '#/song/abc%20d')).toEqual({ name: 'song', id: 'abc d' });
    expect(parseRoute('/', '#/')).toEqual({ name: 'list' });
    expect(parseRoute('/', '')).toEqual({ name: 'list' });
    expect(parseRoute('/s/', '')).toEqual({ name: 'list' });
  });
});

describe('parseSharedSong / copyAsMySong', () => {
  it('正しい曲はそのまま扱える形にする', () => {
    const song = createSong({ title: '共有曲' });
    const parsed = parseSharedSong(JSON.parse(JSON.stringify(song)));
    expect(parsed.title).toBe('共有曲');
    expect(parsed.measures).toHaveLength(song.measures.length);
  });
  it('壊れたデータは日本語のエラー', () => {
    expect(() => parseSharedSong({ title: 1 })).toThrow('壊れている');
    expect(() => parseSharedSong(null)).toThrow('壊れている');
  });
  it('新しい版のアプリの曲は FutureSchemaError', () => {
    const song = { ...createSong(), schemaVersion: 999 };
    expect(() => parseSharedSong(song)).toThrow(FutureSchemaError);
  });
  it('自分の曲にするときは新しい id・今の時刻。中身は同じで、元の曲とは別物', () => {
    const shared = { ...createSong({ title: '元' }), createdAt: 1, updatedAt: 2 };
    const mine = copyAsMySong(shared);
    expect(mine.id).not.toBe(shared.id);
    expect(mine.title).toBe('元');
    expect(mine.createdAt).toBeGreaterThan(2);
    expect(mine.measures).toEqual(shared.measures);
    mine.measures[0].events.push({ tick: 0, type: 'rest' });
    expect(shared.measures[0].events).toHaveLength(0);
  });
});
