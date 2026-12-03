import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA, FutureSchemaError, migrateSong, needsMigration } from './migrate';
import { createSong } from './song';
import { tempoList } from './tempo';
import type { Song } from './types';
import { parseBackupText } from './validate';

function v1Song(extra: Partial<Song> = {}): Song {
  const s = createSong({ bpm: 120 }, 6);
  return { ...s, schemaVersion: 1, ...extra };
}

describe('migrateSong', () => {
  it('新しく作った曲は今の版で、変換しない（同じオブジェクト）', () => {
    const s = createSong();
    expect(s.schemaVersion).toBe(CURRENT_SCHEMA);
    expect(needsMigration(s)).toBe(false);
    expect(migrateSong(s)).toBe(s);
  });

  it('v1 → 今の版: 版だけ上がり、中身（小節・テンポ）は変わらない', () => {
    const s = v1Song();
    expect(needsMigration(s)).toBe(true);
    const out = migrateSong(s);
    expect(out.schemaVersion).toBe(CURRENT_SCHEMA);
    expect(out.measures).toBe(s.measures);
    expect(out.bpm).toBe(120);
  });

  it('v1 の「同期ポイントごとのテンポ」を小節のテンポ変更に直す（意味は同じ）', () => {
    const base = v1Song();
    const ids = base.measures.map((m) => m.id);
    const legacy = {
      ...base,
      syncPoints: [
        { measureId: ids[0], timeSec: 0 },
        { measureId: ids[2], timeSec: 4, bpm: 60 },
        { measureId: ids[4], timeSec: 12 },
      ],
    } as Song;
    const out = migrateSong(legacy);
    expect(tempoList(out)).toEqual([120, 120, 60, 60, 120, 120]);
    expect(out.syncPoints.every((p) => !('bpm' in p))).toBe(true);
  });

  it('何度通しても同じ（2回目は同じオブジェクト）', () => {
    const once = migrateSong(v1Song());
    expect(migrateSong(once)).toBe(once);
  });

  it('入力を書き換えない', () => {
    const s = Object.freeze(v1Song());
    expect(() => migrateSong(s)).not.toThrow();
    expect(s.schemaVersion).toBe(1);
  });

  it('このアプリより新しい版のデータは分かりやすいエラー', () => {
    const s = { ...createSong(), schemaVersion: CURRENT_SCHEMA + 1 };
    expect(() => migrateSong(s)).toThrow(FutureSchemaError);
  });
});

describe('バックアップ読み込みでの形式の更新', () => {
  it('v1 の曲を読み込むと今の版になる', () => {
    const raw = { app: 'tab-sync', format: 1, exportedAt: '2026-01-01T00:00:00Z', songs: [v1Song()] };
    const out = parseBackupText(JSON.stringify(raw)).songs[0];
    expect(out.schemaVersion).toBe(CURRENT_SCHEMA);
  });

  it('新しい版の曲を含むバックアップは、アプリの更新を促すメッセージで断る', () => {
    const raw = {
      app: 'tab-sync',
      format: 1,
      exportedAt: '2026-01-01T00:00:00Z',
      songs: [{ ...createSong(), schemaVersion: CURRENT_SCHEMA + 5 }],
    };
    expect(() => parseBackupText(JSON.stringify(raw))).toThrow(/新しいバージョンのアプリ/);
  });
});
