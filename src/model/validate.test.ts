import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA } from './migrate';
import { createSong } from './song';
import { tempoList } from './tempo';
import type { Measure, PaletteShape, Song, TabEvent } from './types';
import { backupSchema, normalizeSong, paletteShapeSchema, parseBackupText, reassignSongId, songSchema } from './validate';

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const n = (tick: number, s0: number | 'x' | null = 1): TabEvent => ({
  tick,
  type: 'notes',
  strings: [s0, null, null, null, null, null],
});
const r = (tick: number): TabEvent => ({ tick, type: 'rest' });

function measure(id: string, partial: Partial<Measure> = {}): Measure {
  return { id, division: 4, chords: [], events: [], ...partial };
}

function makeSong(over: Partial<Song> = {}): Song {
  const measures = over.measures ?? [measure('m0'), measure('m1')];
  return {
    id: 'song-1',
    schemaVersion: CURRENT_SCHEMA,
    title: 'Title',
    artist: 'Artist',
    timeSig: '4/4',
    bpm: 120,
    defaultDivision: 4,
    youtube: { url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
    syncPoints: [{ measureId: measures[0].id, timeSec: 1.25 }],
    measures,
    createdAt: 1000,
    updatedAt: 2000,
    ...over,
  };
}

const palette: PaletteShape[] = [
  { id: 'p1', label: 'C', chordName: 'C', strings: [0, 1, 0, 2, 3, null] },
  { id: 'p2', label: 'mute', strings: ['x', 'x', 'x', 'x', 'x', 'x'] },
];

function backup(songs: unknown[], extra: Record<string, unknown> = {}) {
  return JSON.stringify({ app: 'tab-sync', format: 1, exportedAt: '2026-12-03T00:00:00.000Z', songs, ...extra });
}

const FORMAT_ERR = /^このアプリのバックアップ形式ではありません/;

describe('schemas', () => {
  it('accept songs produced by createSong', () => {
    expect(songSchema.safeParse(createSong({ title: 'x', timeSig: '6/8' })).success).toBe(true);
  });
  it('accept palette shapes and reject wrong lengths', () => {
    expect(paletteShapeSchema.safeParse(palette[0]).success).toBe(true);
    expect(paletteShapeSchema.safeParse({ ...palette[0], strings: [0, 1, 0] }).success).toBe(false);
  });
  it('backupSchema requires the app marker and format 1', () => {
    const ok = JSON.parse(backup([makeSong()]));
    expect(backupSchema.safeParse(ok).success).toBe(true);
    expect(backupSchema.safeParse({ ...ok, app: 'other' }).success).toBe(false);
    expect(backupSchema.safeParse({ ...ok, format: 2 }).success).toBe(false);
  });
});

describe('parseBackupText', () => {
  it('reads a valid backup with palette', () => {
    const s = makeSong({ measures: [measure('m0', { events: [n(0, 3), r(4)], chords: [{ tick: 0, name: 'C' }] })] });
    const out = parseBackupText(backup([s, makeSong({ id: 'song-2' })], { palette }));
    expect(out.songs).toHaveLength(2);
    expect(out.songs[0]).toEqual(s);
    expect(out.songs[1].id).toBe('song-2');
    expect(out.palette).toEqual(palette);
  });

  it('defaults palette to [] when missing', () => {
    expect(parseBackupText(backup([makeSong()])).palette).toEqual([]);
  });

  it('accepts a backup with no songs', () => {
    expect(parseBackupText(backup([]))).toEqual({ songs: [], palette: [] });
  });

  it('reads a single-song JSON', () => {
    const s = makeSong();
    const out = parseBackupText(JSON.stringify(s));
    expect(out).toEqual({ songs: [s], palette: [] });
  });

  it('round-trips a song created by the app', () => {
    const s = createSong({ title: 'Round', bpm: 97, timeSig: '3/4' }, 3);
    expect(parseBackupText(JSON.stringify(s)).songs[0]).toEqual(s);
  });

  it('strips unknown keys', () => {
    const out = parseBackupText(JSON.stringify({ ...makeSong(), hacked: true }));
    expect('hacked' in out.songs[0]).toBe(false);
  });

  it.each([[''], ['{'], ['not json'], ["{'a':1}"], ['[1,2,']])('throws the JSON error for %j', (text) => {
    expect(() => parseBackupText(text)).toThrow(
      'JSONとして読み込めませんでした。ファイルが壊れていないか確認してください。',
    );
  });

  it.each([['null'], ['42'], ['"text"'], ['[]'], ['{}'], ['{"app":"other"}']])(
    'throws the Japanese format error for wrong shape %s',
    (text) => {
      expect(() => parseBackupText(text)).toThrow(FORMAT_ERR);
    },
  );

  it('names the offending path in the format error', () => {
    expect(() => parseBackupText('{}')).toThrow(/\(app: /);
    const bad = makeSong({ bpm: -1 });
    expect(() => parseBackupText(backup([bad]))).toThrow(/songs\.0\.bpm/);
  });

  it.each([
    ['schemaVersion 0', { schemaVersion: 0 }],
    ['unknown time signature', { timeSig: '5/4' }],
    ['bpm over 999', { bpm: 1000 }],
    ['no measures', { measures: [] }],
    ['fret 25', { measures: [measure('m0', { events: [n(0, 25)] })] }],
    ['negative fret', { measures: [measure('m0', { events: [n(0, -1)] })] }],
    ['tick 16', { measures: [measure('m0', { events: [n(16)] })] }],
    ['fractional tick', { measures: [measure('m0', { events: [n(1.5)] })] }],
    ['5 strings', { measures: [measure('m0', { events: [{ tick: 0, type: 'notes', strings: [1, null, null, null, null] }] })] }],
    ['unknown event type', { measures: [measure('m0', { events: [{ tick: 0, type: 'slide' } as unknown as TabEvent] })] }],
    ['empty measure id', { measures: [measure('')] }],
  ])('rejects a song with %s', (_label, over) => {
    const s = { ...makeSong(), ...over };
    expect(() => parseBackupText(JSON.stringify(s))).toThrow(FORMAT_ERR);
    expect(() => parseBackupText(backup([s]))).toThrow(FORMAT_ERR);
  });

  it('rejects a backup with an invalid palette entry', () => {
    expect(() => parseBackupText(backup([makeSong()], { palette: [{ id: 'p', label: 'x', strings: [] }] }))).toThrow(
      FORMAT_ERR,
    );
  });

  describe('normalization', () => {
    it('drops off-grid and duplicate-tick events and sorts them', () => {
      const s = makeSong({
        measures: [measure('m0', { division: 4, events: [n(8), n(0, 5), n(2), r(4), n(4, 7), n(14)] })],
      });
      const out = parseBackupText(backup([s])).songs[0];
      // tick 2/14 off the 4-tick grid; second event at tick 4 is a duplicate (first one wins)
      expect(out.measures[0].events).toEqual([n(0, 5), r(4), n(8)]);
    });

    it('drops events and chords past the bar end in 3/4, plus blank chord names; sorts chords', () => {
      const s = makeSong({
        timeSig: '3/4',
        defaultDivision: 3,
        measures: [
          measure('m0', {
            division: 12,
            events: [n(12), n(15), n(11), n(4)],
            chords: [
              { tick: 13, name: 'G' },
              { tick: 8, name: 'C' },
              { tick: 0, name: '   ' },
              { tick: 4, name: 'Am' },
            ],
          }),
        ],
      });
      const m = parseBackupText(JSON.stringify(s)).songs[0].measures[0];
      expect(m.events.map((e) => e.tick)).toEqual([4, 11]);
      expect(m.chords).toEqual([
        { tick: 4, name: 'Am' },
        { tick: 8, name: 'C' },
      ]);
    });

    it('replaces an invalid division with the default and filters events against it', () => {
      const s = makeSong({ measures: [measure('m0', { division: 3, events: [n(0), n(5), n(8)] })] });
      const m = parseBackupText(JSON.stringify(s)).songs[0].measures[0];
      expect(m.division).toBe(4);
      expect(m.events.map((e) => e.tick)).toEqual([0, 8]);
    });

    it('replaces an invalid defaultDivision', () => {
      expect(parseBackupText(JSON.stringify(makeSong({ defaultDivision: 5 }))).songs[0].defaultDivision).toBe(4);
      const s68 = makeSong({ timeSig: '6/8', defaultDivision: 4, measures: [measure('m0', { division: 2 })] });
      expect(parseBackupText(JSON.stringify(s68)).songs[0].defaultDivision).toBe(2);
    });

    it('drops sync points that point to missing measures', () => {
      const s = makeSong({
        syncPoints: [
          { measureId: 'ghost', timeSec: 5 },
          { measureId: 'm1', timeSec: 3 },
        ],
      });
      expect(parseBackupText(JSON.stringify(s)).songs[0].syncPoints).toEqual([{ measureId: 'm1', timeSec: 3 }]);
    });

    it('falls back to a 0 s point on the first measure when no sync point is usable', () => {
      for (const syncPoints of [[], [{ measureId: 'ghost', timeSec: 5 }]]) {
        const out = parseBackupText(JSON.stringify(makeSong({ syncPoints }))).songs[0];
        expect(out.syncPoints).toEqual([{ measureId: 'm0', timeSec: 0 }]);
      }
    });
  });
});

describe('tempo changes (Measure.bpm)', () => {
  it('a measure bpm round-trips through a backup and a single-song JSON', () => {
    const s = makeSong({ measures: [measure('m0'), measure('m1', { bpm: 97.3 }), measure('m2', { bpm: 120 })] });
    expect(parseBackupText(backup([s])).songs[0]).toEqual(s);
    expect(parseBackupText(JSON.stringify(s)).songs[0]).toEqual(s);
  });

  it.each([
    ['0', 0],
    ['negative', -60],
    ['over 999', 1000],
    ['a string', '90'],
  ])('rejects a measure bpm that is %s', (_label, bpm) => {
    const s = { ...makeSong(), measures: [measure('m0'), { ...measure('m1'), bpm }] };
    expect(() => parseBackupText(JSON.stringify(s))).toThrow(FORMAT_ERR);
    expect(() => parseBackupText(backup([s]))).toThrow(/measures\.1\.bpm/);
  });
});

describe('legacy per-sync-point bpm (old format)', () => {
  /** Old JSON: the tempo override lived on the sync point. */
  function legacy(syncPoints: { measureId: string; timeSec: number; bpm?: number }[], measures: Measure[]) {
    // 古い形式（同期ポイントごとのテンポ）は形式 v1 のデータ
    return { ...makeSong({ measures }), schemaVersion: 1, syncPoints };
  }

  it('moves a sync point bpm to the bpm of its measure and strips it from the sync point', () => {
    const raw = legacy(
      [
        { measureId: 'm0', timeSec: 1.25 },
        { measureId: 'm2', timeSec: 9, bpm: 90 },
      ],
      [measure('m0'), measure('m1'), measure('m2'), measure('m3')],
    );
    for (const text of [JSON.stringify(raw), backup([raw])]) {
      const out = parseBackupText(text).songs[0];
      expect(out.measures.map((m) => m.bpm)).toEqual([undefined, undefined, 90, undefined]);
      expect(out.syncPoints).toEqual([
        { measureId: 'm0', timeSec: 1.25 },
        { measureId: 'm2', timeSec: 9 },
      ]);
      for (const p of out.syncPoints) expect('bpm' in p).toBe(false);
    }
  });

  it('migrates several points, including one on the first measure', () => {
    const raw = legacy(
      [
        { measureId: 'm0', timeSec: 0, bpm: 100 },
        { measureId: 'm1', timeSec: 2 },
        { measureId: 'm3', timeSec: 9, bpm: 75.5 },
      ],
      [measure('m0'), measure('m1'), measure('m2'), measure('m3')],
    );
    const out = parseBackupText(JSON.stringify(raw)).songs[0];
    // 最初のポイントのテンポは曲の最初の BPM に、テンポ指定の無いポイント（m1）は元の曲の BPM に戻る
    expect(out.bpm).toBe(100);
    expect(out.measures.map((m) => m.bpm)).toEqual([undefined, 120, undefined, 75.5]);
    expect(tempoList(out)).toEqual([100, 120, 120, 75.5]);
    expect(out.syncPoints.every((p) => !('bpm' in p))).toBe(true);
  });

  it('does not overwrite a bpm the measure already has', () => {
    const raw = legacy(
      [
        { measureId: 'm0', timeSec: 0 },
        { measureId: 'm1', timeSec: 3, bpm: 90 },
      ],
      [measure('m0'), measure('m1', { bpm: 100 })],
    );
    const out = parseBackupText(JSON.stringify(raw)).songs[0];
    expect(out.measures[1].bpm).toBe(100);
    expect(out.syncPoints).toEqual([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm1', timeSec: 3 },
    ]);
  });

  it('a legacy bpm on a point whose measure is missing is dropped with the point', () => {
    const raw = legacy(
      [
        { measureId: 'ghost', timeSec: 5, bpm: 60 },
        { measureId: 'm1', timeSec: 3 },
      ],
      [measure('m0'), measure('m1')],
    );
    const out = parseBackupText(JSON.stringify(raw)).songs[0];
    expect(out.measures.map((m) => m.bpm)).toEqual([undefined, undefined]);
    expect(out.syncPoints).toEqual([{ measureId: 'm1', timeSec: 3 }]);
  });

  it('still rejects an out-of-range legacy bpm', () => {
    const raw = legacy([{ measureId: 'm0', timeSec: 0, bpm: 0 }], [measure('m0')]);
    expect(() => parseBackupText(JSON.stringify(raw))).toThrow(FORMAT_ERR);
  });

  it('normalizeSong migrates directly and does not mutate a frozen legacy input', () => {
    const raw = deepFreeze(
      legacy(
        [
          { measureId: 'm0', timeSec: 0 },
          { measureId: 'm1', timeSec: 3, bpm: 90 },
        ],
        [measure('m0'), measure('m1')],
      ),
    );
    const snapshot = structuredClone(raw);
    const out = normalizeSong(raw as Song);
    expect(out.measures[1].bpm).toBe(90);
    expect(out.syncPoints).toEqual([
      { measureId: 'm0', timeSec: 0 },
      { measureId: 'm1', timeSec: 3 },
    ]);
    expect(raw).toEqual(snapshot);
  });

  // 不具合（移行の意味のずれ）: 旧形式の同期ポイントの bpm は「そのポイントから次の同期ポイントまで」の
  // 区間テンポで、bpm の無い次のポイントからは曲の BPM に戻っていた（旧 syncMap.test: bars 4-5 back to 120）。
  // 移行は bpm を小節の印にするだけなので、次のポイント以降も 60 のまま続き、読み込んだ旧データの
  // 小節の長さ（＝同期・再生の位置）が変わる。期待: 次のポイントの小節に曲の BPM（120）の印が付く。
  it('a legacy override ends at the next sync point (that point returns to the song bpm)', () => {
    const raw = legacy(
      [
        { measureId: 'm0', timeSec: 0 },
        { measureId: 'm2', timeSec: 4, bpm: 60 },
        { measureId: 'm4', timeSec: 12 },
      ],
      Array.from({ length: 6 }, (_, i) => measure(`m${i}`)),
    );
    const out = parseBackupText(JSON.stringify(raw)).songs[0];
    expect(tempoList(out)).toEqual([120, 120, 60, 60, 120, 120]);
  });
});

describe('normalizeSong (direct)', () => {
  it('drops non-finite sync point times', () => {
    const s = makeSong({
      syncPoints: [
        { measureId: 'm0', timeSec: Number.NaN },
        { measureId: 'm1', timeSec: Number.POSITIVE_INFINITY },
      ],
    });
    expect(normalizeSong(s).syncPoints).toEqual([{ measureId: 'm0', timeSec: 0 }]);
  });

  it('does not mutate its input', () => {
    const s = deepFreeze(
      makeSong({ measures: [measure('m0', { division: 3, events: [n(8), n(2), n(0)], chords: [{ tick: 8, name: 'G' }, { tick: 0, name: 'C' }] })] }),
    );
    const snapshot = structuredClone(s);
    expect(() => normalizeSong(s)).not.toThrow();
    expect(s).toEqual(snapshot);
  });

  it('leaves an already-normal song deep-equal', () => {
    const s = makeSong({ measures: [measure('m0', { events: [n(0), r(4)], chords: [{ tick: 0, name: 'C' }] }), measure('m1')] });
    expect(normalizeSong(s)).toEqual(s);
  });
});

describe('reassignSongId', () => {
  it('only changes the id', () => {
    const s = makeSong();
    const out = reassignSongId(s);
    expect(out.id).not.toBe(s.id);
    expect({ ...out, id: s.id }).toEqual(s);
  });
});

describe('形式の版', () => {
  it('このアプリより新しい版の曲は、アプリの更新を促すメッセージで断る', () => {
    const s = { ...makeSong(), schemaVersion: CURRENT_SCHEMA + 1 };
    expect(() => parseBackupText(JSON.stringify(s))).toThrow(/新しいバージョンのアプリ/);
    expect(() => parseBackupText(backup([s]))).toThrow(/新しいバージョンのアプリ/);
  });
});
