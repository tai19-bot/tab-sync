import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA } from '../src/model/migrate';
import { createSong } from '../src/model/song';
import type { Song } from '../src/model/types';
import worker from './index';
import { type LiveEnv, handleLive } from './live';
import {
  type DurableObjectId,
  type DurableObjectNamespace,
  type DurableObjectStub,
  type LiveAccess,
  type LiveMeta,
  type LiveStorage,
  LiveShare,
  LiveShareCore,
  MAX_HISTORY,
} from './liveShare';
import {
  type ShareLimiter,
  type ShareStore,
  generateShareId,
  generateToken,
  MAX_BODY_BYTES,
  MAX_ID_ATTEMPTS,
  MAX_MEASURES,
  sha256Hex,
} from './share';

const ORIGIN = 'https://tab-sync.example.workers.dev';

// ---------------------------------------------------------------------------
// 偽物

/** Durable Object のストレージの偽物（値は本物と同じく複製して出し入れする） */
class MemoryStorage implements LiveStorage {
  readonly data = new Map<string, unknown>();
  /** get されたキー（軽い確認で曲を読んでいないことを確かめる） */
  readonly reads: string[] = [];
  failing = false;
  async get<T>(key: string): Promise<T | undefined> {
    if (this.failing) throw new Error('storage down');
    this.reads.push(key);
    const v = this.data.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put(entries: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(entries)) this.data.set(k, structuredClone(v));
  }
  async delete(keys: string[]): Promise<number> {
    let n = 0;
    for (const k of keys) if (this.data.delete(k)) n++;
    return n;
  }
  async deleteAll(): Promise<void> {
    this.data.clear();
  }
}

/** 名前ごとに Durable Object（本物の LiveShare クラス）を1つ作る偽の namespace */
class FakeNamespace implements DurableObjectNamespace {
  readonly objects = new Map<string, { storage: MemoryStorage; object: LiveShare }>();
  /** Durable Object に届いたリクエストの数 */
  calls = 0;
  /** これが 0 より大きい間は、どの id を頼まれても collideWith の共有につなぐ（id の重なりを再現する） */
  collide = 0;
  collideWith = '';

  idFromName(name: string): DurableObjectId {
    return { toString: () => name };
  }

  get(id: DurableObjectId): DurableObjectStub {
    let name = id.toString();
    if (this.collide > 0) {
      this.collide--;
      name = this.collideWith;
    }
    const { object } = this.entry(name);
    return {
      fetch: (r: Request) => {
        this.calls++;
        return object.fetch(r);
      },
    };
  }

  entry(name: string): { storage: MemoryStorage; object: LiveShare } {
    let e = this.objects.get(name);
    if (!e) {
      const storage = new MemoryStorage();
      e = { storage, object: new LiveShare({ storage }, {}) };
      this.objects.set(name, e);
    }
    return e;
  }

  /** データを持っている（作成済みで、止められていない）共有の数 */
  get liveCount(): number {
    return [...this.objects.values()].filter((e) => e.storage.data.size > 0).length;
  }
}

class FakeLimiter implements ShareLimiter {
  readonly keys: string[] = [];
  constructor(private readonly allow: boolean) {}
  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    this.keys.push(key);
    return { success: this.allow };
  }
}

type TestEnv = LiveEnv & { LIVE: FakeNamespace };

function makeEnv(limiter?: ShareLimiter): TestEnv {
  return { LIVE: new FakeNamespace(), LIVE_LIMITER: limiter };
}

// ---------------------------------------------------------------------------
// 道具

interface ReqOptions {
  body?: unknown;
  token?: string;
  headers?: Record<string, string>;
}

function req(method: string, path: string, opts: ReqOptions = {}): Request {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token !== undefined) headers.Authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.body !== undefined) {
    body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    headers['Content-Type'] ??= 'application/json';
  }
  return new Request(ORIGIN + path, { method, headers, body });
}

function song(init: Parameters<typeof createSong>[0] = {}, measures = 4): Song {
  return createSong({ title: 'テストの曲', artist: 'だれか', ...init }, measures);
}

interface Created {
  id: string;
  ownerToken: string;
  url: string;
  version: number;
  access: LiveAccess;
  updatedAt: number;
}

interface State {
  id: string;
  version: number;
  access: LiveAccess;
  updatedAt: number;
  song?: Song;
}

async function create(env: LiveEnv, access: LiveAccess = 'view', s: Song = song()): Promise<Created> {
  const res = await handleLive(req('POST', '/api/live', { body: { song: s, access } }), env);
  expect(res.status).toBe(201);
  return (await res.json()) as Created;
}

function put(env: LiveEnv, id: string, s: Song, baseVersion: number, token?: string): Promise<Response> {
  return handleLive(req('PUT', `/api/live/${id}`, { token, body: { song: s, baseVersion } }), env);
}

async function getState(env: LiveEnv, id: string, since?: number): Promise<State> {
  const res = await handleLive(req('GET', `/api/live/${id}${since === undefined ? '' : `?since=${since}`}`), env);
  expect(res.status).toBe(200);
  return (await res.json()) as State;
}

function storageOf(env: TestEnv, id: string): MemoryStorage {
  const e = env.LIVE.objects.get(id);
  if (!e) throw new Error('no object');
  return e.storage;
}

function metaOf(env: TestEnv, id: string): LiveMeta {
  const m = storageOf(env, id).data.get('meta');
  if (!m) throw new Error('no meta');
  return m as LiveMeta;
}

const songKeys = (env: TestEnv, id: string): string[] =>
  [...storageOf(env, id).data.keys()].filter((k) => k.startsWith('song:')).sort();

async function errorOf(res: Response): Promise<string> {
  const body = (await res.json()) as { error?: unknown };
  expect(typeof body.error).toBe('string');
  return body.error as string;
}

function expectCommonHeaders(res: Response): void {
  expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
}

const NOT_FOUND = '共有された曲が見つかりません（共有が止められたか、リンクが違います）。';

// ---------------------------------------------------------------------------

describe('連動共有: 作成と取得', () => {
  it('作成 → 201。合言葉は SHA-256 だけを保存し、曲の id は共有の id に置き換わる', async () => {
    const env = makeEnv();
    const original = song();
    const res = await handleLive(req('POST', '/api/live', { body: { song: original, access: 'view' } }), env);
    expect(res.status).toBe(201);
    expectCommonHeaders(res);
    const created = (await res.json()) as Created;
    expect(Object.keys(created).sort()).toEqual(['access', 'id', 'ownerToken', 'updatedAt', 'url', 'version']);
    expect(created.id).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(created.ownerToken).toMatch(/^[0-9a-f]{64}$/);
    expect(created.url).toBe(`${ORIGIN}/l/${created.id}`);
    expect(res.headers.get('Location')).toBe(created.url);
    expect(created.version).toBe(1);
    expect(created.access).toBe('view');
    expect(typeof created.updatedAt).toBe('number');

    const meta = metaOf(env, created.id);
    expect(meta.ownerTokenHash).toBe(await sha256Hex(created.ownerToken));
    expect(meta).toMatchObject({ id: created.id, version: 1, access: 'view', updatedBy: 'owner', history: [] });
    expect(meta.createdAt).toBe(created.updatedAt);
    const raw = JSON.stringify([...storageOf(env, created.id).data]);
    expect(raw).not.toContain(created.ownerToken);
    expect(raw).not.toContain(original.id);
    expect(songKeys(env, created.id)).toEqual(['song:1']);
    expect((storageOf(env, created.id).data.get('song:1') as Song).id).toBe(created.id);
  });

  it('取得 → 200 { id, version, access, updatedAt, song }（合言葉・ハッシュは出さない）', async () => {
    const env = makeEnv();
    const original = song();
    const created = await create(env, 'edit', original);
    const res = await handleLive(req('GET', `/api/live/${created.id}`), env);
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    const text = await res.text();
    expect(text).not.toContain(created.ownerToken);
    expect(text).not.toContain(metaOf(env, created.id).ownerTokenHash);
    expect(text).not.toContain(original.id);
    const body = JSON.parse(text) as State;
    expect(Object.keys(body).sort()).toEqual(['access', 'id', 'song', 'updatedAt', 'version']);
    expect(body).toMatchObject({ id: created.id, version: 1, access: 'edit', updatedAt: created.updatedAt });
    expect(body.song?.id).toBe(created.id);
    expect(body.song?.title).toBe('テストの曲');
    expect(body.song?.measures.map((m) => m.id)).toEqual(original.measures.map((m) => m.id));
  });

  it('since が今の版なら song を省く（meta だけを読む）。違う・形が違う since なら song 付き', async () => {
    const env = makeEnv();
    const { id, ownerToken } = await create(env);
    const storage = storageOf(env, id);

    storage.reads.length = 0;
    const same = await getState(env, id, 1);
    expect(Object.keys(same).sort()).toEqual(['access', 'id', 'updatedAt', 'version']);
    expect(same.version).toBe(1);
    expect(storage.reads).toEqual(['meta']);

    for (const since of ['0', '2', 'abc', '1.0', '-1', '']) {
      const res = await handleLive(req('GET', `/api/live/${id}?since=${since}`), env);
      expect(res.status, since).toBe(200);
      expect(((await res.json()) as State).song, since).toBeDefined();
    }

    // 更新されたら、前の版を since にすると新しい曲が返る
    expect((await put(env, id, song({ title: '二番' }), 1, ownerToken)).status).toBe(200);
    const after = await getState(env, id, 1);
    expect(after.version).toBe(2);
    expect(after.song?.title).toBe('二番');
    expect(Object.keys(await getState(env, id, 2))).not.toContain('song');
  });

  it('access は作成時に選べる。省略すると view、それ以外の値は 400', async () => {
    const env = makeEnv();
    expect((await create(env, 'edit')).access).toBe('edit');
    const omitted = await handleLive(req('POST', '/api/live', { body: { song: song() } }), env);
    expect(omitted.status).toBe(201);
    expect(((await omitted.json()) as Created).access).toBe('view');
    expect(env.LIVE.liveCount).toBe(2);

    for (const access of ['admin', '', null, 1]) {
      const res = await handleLive(req('POST', '/api/live', { body: { song: song(), access } }), env);
      expect(res.status, String(access)).toBe(400);
      expect(await errorOf(res)).toMatch(/access/);
    }
    expect(env.LIVE.liveCount).toBe(2);
  });

  it('作成ごとに別の id・合言葉になる', async () => {
    const env = makeEnv();
    const a = await create(env);
    const b = await create(env);
    expect(a.id).not.toBe(b.id);
    expect(a.ownerToken).not.toBe(b.ownerToken);
  });

  it('存在しない id は 404（共有が見つかりません）。形の違う id は Durable Object に聞かずに 404', async () => {
    const env = makeEnv();
    const missing = await handleLive(req('GET', `/api/live/${generateShareId()}`), env);
    expect(missing.status).toBe(404);
    expectCommonHeaders(missing);
    expect(await errorOf(missing)).toBe(NOT_FOUND);
    expect(env.LIVE.liveCount).toBe(0); // 読んだだけでは何も保存しない

    const calls = env.LIVE.calls;
    for (const bad of ['short', 'abc$def!ghi%', 'abcdefghijklm']) {
      const res = await handleLive(req('GET', `/api/live/${bad}`), env);
      expect(res.status, bad).toBe(404);
      expect(await errorOf(res)).toBe(NOT_FOUND);
    }
    expect(env.LIVE.calls).toBe(calls);
  });
});

describe('連動共有: 作成時の検証', () => {
  it('形の正しくない曲・song なし・JSON でない・小節0個は 400（共有は作られない）', async () => {
    const env = makeEnv();
    const bad = await handleLive(req('POST', '/api/live', { body: { song: { ...song(), timeSig: '5/4' }, access: 'view' } }), env);
    expect(bad.status).toBe(400);
    expect(await errorOf(bad)).toMatch(/曲のデータの形が正しくありません.*timeSig/);
    const noSong = await handleLive(req('POST', '/api/live', { body: { access: 'view' } }), env);
    expect(noSong.status).toBe(400);
    expect(await errorOf(noSong)).toMatch(/song/);
    const notJson = await handleLive(req('POST', '/api/live', { body: '{not json' }), env);
    expect(notJson.status).toBe(400);
    expect(await errorOf(notJson)).toMatch(/JSON/);
    const empty = await handleLive(req('POST', '/api/live', { body: { song: { ...song(), measures: [] } } }), env);
    expect(empty.status).toBe(400);
    const noBody = await handleLive(req('POST', '/api/live'), env);
    expect(noBody.status).toBe(400);
    const tooMany = await handleLive(req('POST', '/api/live', { body: { song: song({}, MAX_MEASURES + 1) } }), env);
    expect(tooMany.status).toBe(400);
    expect(await errorOf(tooMany)).toMatch(/小節が多すぎます/);
    expect(env.LIVE.calls).toBe(0);
  });

  it('本文が 512KB を超えると 413（実際の長さでも Content-Length でも）', async () => {
    const env = makeEnv();
    const big = JSON.stringify({ song: song({ title: 'あ'.repeat(Math.ceil(MAX_BODY_BYTES / 3) + 10) }), access: 'view' });
    expect(big.length).toBeLessThan(MAX_BODY_BYTES);
    const res = await handleLive(req('POST', '/api/live', { body: big }), env);
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toMatch(/大きすぎます/);
    const declared = await handleLive(
      req('POST', '/api/live', { body: { song: song() }, headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) } }),
      env,
    );
    expect(declared.status).toBe(413);
    expect(env.LIVE.calls).toBe(0);
  });

  it('古い形式の曲は今の形式にしてから保存する', async () => {
    const env = makeEnv();
    const base = song({ bpm: 120 }, 4);
    const v1 = {
      ...base,
      schemaVersion: 1,
      syncPoints: [
        { measureId: base.measures[0].id, timeSec: 0 },
        { measureId: base.measures[2].id, timeSec: 4, bpm: 90 },
      ],
    };
    const { id } = await create(env, 'view', v1 as Song);
    const stored = storageOf(env, id).data.get('song:1') as Song;
    expect(stored.schemaVersion).toBe(CURRENT_SCHEMA);
    expect(stored.measures[2].bpm).toBe(90);
  });
});

describe('連動共有: 更新（PUT）', () => {
  it('持ち主は（view でも）合言葉付きで更新できる。前の版は以前の版として残る', async () => {
    const env = makeEnv();
    const created = await create(env, 'view');
    const res = await put(env, created.id, { ...song({ title: '持ち主の変更' }), id: 'local-song-id' }, 1, created.ownerToken);
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    const body = (await res.json()) as State;
    expect(body).toEqual({ id: created.id, version: 2, access: 'view', updatedAt: expect.any(Number) });
    expect(body.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);

    const meta = metaOf(env, created.id);
    expect(meta).toMatchObject({ version: 2, updatedBy: 'owner', updatedAt: body.updatedAt });
    expect(meta.history).toEqual([{ version: 1, savedAt: created.updatedAt, by: 'owner' }]);
    expect(songKeys(env, created.id)).toEqual(['song:1', 'song:2']);
    const got = await getState(env, created.id);
    expect(got.song?.title).toBe('持ち主の変更');
    expect(got.song?.id).toBe(created.id); // 端末内の id は保存しない
  });

  it('access が edit なら、合言葉なしでも（リンクを知っている人が）更新できる', async () => {
    const env = makeEnv();
    const { id, ownerToken } = await create(env, 'edit');
    const res = await put(env, id, song({ title: '編集者の変更' }), 1);
    expect(res.status).toBe(200);
    expect(((await res.json()) as State).version).toBe(2);
    expect(metaOf(env, id).updatedBy).toBe('editor');
    expect((await put(env, id, song({ title: '持ち主の変更' }), 2, ownerToken)).status).toBe(200);
    expect(metaOf(env, id).history.map((h) => [h.version, h.by])).toEqual([
      [2, 'editor'],
      [1, 'owner'],
    ]);
  });

  it('view の共有は合言葉なしでは 403（閲覧のみ）。合言葉が違えば edit でも 403', async () => {
    const env = makeEnv();
    const viewOnly = await create(env, 'view');
    const editable = await create(env, 'edit');
    const s = song({ title: '書き換え' });

    const noToken = await put(env, viewOnly.id, s, 1);
    expect(noToken.status).toBe(403);
    expect(await errorOf(noToken)).toBe('この共有は閲覧のみです。編集はできません。');

    for (const target of [viewOnly, editable]) {
      for (const token of [generateToken(), 'abc', target === viewOnly ? editable.ownerToken : viewOnly.ownerToken]) {
        const res = await put(env, target.id, s, 1, token);
        expect(res.status, token).toBe(403);
        expect(await errorOf(res)).toMatch(/トークン.*違います/);
      }
      expect(metaOf(env, target.id).version).toBe(1);
      expect(songKeys(env, target.id)).toEqual(['song:1']);
    }
  });

  it('baseVersion が今の版と違えば 409。今の状態（曲を含む）を返し、内容は変えない', async () => {
    const env = makeEnv();
    const { id, ownerToken } = await create(env, 'edit');
    const first = await put(env, id, song({ title: '先の更新' }), 1, ownerToken);
    const firstBody = (await first.json()) as State;

    const late = await put(env, id, song({ title: '遅れた更新' }), 1);
    expect(late.status).toBe(409);
    expectCommonHeaders(late);
    const body = (await late.json()) as State & { error: string };
    expect(Object.keys(body).sort()).toEqual(['access', 'error', 'id', 'song', 'updatedAt', 'version']);
    expect(body.error).toBe('ほかの人が先に更新しました。');
    expect(body).toMatchObject({ id, version: 2, access: 'edit', updatedAt: firstBody.updatedAt });
    expect(body.song?.title).toBe('先の更新');
    expect(body.song?.id).toBe(id);

    // 未来の版をもとにしても 409
    expect((await put(env, id, song(), 5, ownerToken)).status).toBe(409);
    expect(metaOf(env, id).version).toBe(2);
    expect((await getState(env, id)).song?.title).toBe('先の更新');

    // 取り込んで送り直せば通る
    expect((await put(env, id, song({ title: '取り込み後' }), body.version)).status).toBe(200);
    expect(metaOf(env, id).version).toBe(3);
  });

  it('同じ版をもとにした更新が同時に来ても、通るのは1つだけ（残りは 409）', async () => {
    const env = makeEnv();
    const { id, ownerToken } = await create(env, 'edit');
    const results = await Promise.all([
      put(env, id, song({ title: 'A' }), 1, ownerToken),
      put(env, id, song({ title: 'B' }), 1),
      put(env, id, song({ title: 'C' }), 1),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(metaOf(env, id).version).toBe(2);
    expect(metaOf(env, id).history).toHaveLength(1);
  });

  it('確認の順番: 共有なし 404 → 権限 403 → 本文（413 / 400）', async () => {
    const env = makeEnv();
    const big = JSON.stringify({ song: song({ title: 'あ'.repeat(Math.ceil(MAX_BODY_BYTES / 3) + 10) }), baseVersion: 1 });
    const missing = generateShareId();
    const r404a = await handleLive(req('PUT', `/api/live/${missing}`, { body: big }), env);
    expect(r404a.status).toBe(404);
    const r404b = await handleLive(req('PUT', `/api/live/${missing}`, { body: '{x', token: generateToken() }), env);
    expect(r404b.status).toBe(404);

    const viewOnly = await create(env, 'view');
    const r403a = await handleLive(req('PUT', `/api/live/${viewOnly.id}`, { body: big }), env);
    expect(r403a.status).toBe(403);
    const r403b = await handleLive(req('PUT', `/api/live/${viewOnly.id}`, { body: '{x', token: generateToken() }), env);
    expect(r403b.status).toBe(403);

    const t = viewOnly.ownerToken;
    const tooLarge = await handleLive(req('PUT', `/api/live/${viewOnly.id}`, { body: big, token: t }), env);
    expect(tooLarge.status).toBe(413);
    expect(await errorOf(tooLarge)).toMatch(/大きすぎます/);
    const declared = await handleLive(
      req('PUT', `/api/live/${viewOnly.id}`, {
        body: { song: song(), baseVersion: 1 },
        token: t,
        headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
      }),
      env,
    );
    expect(declared.status).toBe(413);
    expect(metaOf(env, viewOnly.id).version).toBe(1);
  });

  it('本文の検証: JSON でない・song なし・形の違う曲・baseVersion なしは 400', async () => {
    const env = makeEnv();
    const { id, ownerToken } = await create(env, 'edit');
    const cases: [unknown, RegExp][] = [
      ['{not json', /JSON/],
      [{ baseVersion: 1 }, /song/],
      [{ song: { ...song(), bpm: -1 }, baseVersion: 1 }, /曲のデータの形が正しくありません/],
      [{ song: song() }, /baseVersion/],
      [{ song: song(), baseVersion: '1' }, /baseVersion/],
      [{ song: song(), baseVersion: 0 }, /baseVersion/],
      [{ song: song(), baseVersion: 1.5 }, /baseVersion/],
    ];
    for (const [body, message] of cases) {
      for (const token of [ownerToken, undefined]) {
        const res = await handleLive(req('PUT', `/api/live/${id}`, { body, token }), env);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(await errorOf(res)).toMatch(message);
      }
    }
    expect(metaOf(env, id).version).toBe(1);
  });
});

describe('連動共有: 以前の版', () => {
  it('一覧は新しい順で今の版を含まない。1件ずつ曲を取り出せる', async () => {
    const env = makeEnv();
    const created = await create(env, 'edit', song({ title: '版1' }));
    const r2 = (await (await put(env, created.id, song({ title: '版2' }), 1)).json()) as State;
    await put(env, created.id, song({ title: '版3' }), 2, created.ownerToken);

    const list = await handleLive(req('GET', `/api/live/${created.id}/history`, { token: created.ownerToken }), env);
    expect(list.status).toBe(200);
    expectCommonHeaders(list);
    expect(await list.json()).toEqual({
      items: [
        { version: 2, savedAt: r2.updatedAt, by: 'editor' },
        { version: 1, savedAt: created.updatedAt, by: 'owner' },
      ],
    });

    const item = await handleLive(req('GET', `/api/live/${created.id}/history/2`, { token: created.ownerToken }), env);
    expect(item.status).toBe(200);
    expectCommonHeaders(item);
    const body = (await item.json()) as { version: number; savedAt: number; by: string; song: Song };
    expect(Object.keys(body).sort()).toEqual(['by', 'savedAt', 'song', 'version']);
    expect(body).toMatchObject({ version: 2, savedAt: r2.updatedAt, by: 'editor' });
    expect(body.song.title).toBe('版2');
    expect(body.song.id).toBe(created.id);

    const one = await handleLive(req('GET', `/api/live/${created.id}/history/1`, { token: created.ownerToken }), env);
    expect(((await one.json()) as { song: Song }).song.title).toBe('版1');

    // 今の版・無い版・形の違う版は 404
    for (const v of ['3', '4', '0', 'abc', '01', '1e3']) {
      const res = await handleLive(req('GET', `/api/live/${created.id}/history/${v}`, { token: created.ownerToken }), env);
      expect(res.status, v).toBe(404);
      expect(await errorOf(res)).toMatch(/その版は見つかりません/);
    }
  });

  it(`残すのは新しい方から ${MAX_HISTORY} 件まで（古い版の曲は消える）`, async () => {
    const env = makeEnv();
    const created = await create(env, 'edit', song({ title: 'v1' }));
    const savedAt = new Map<number, number>([[1, created.updatedAt]]);
    const total = MAX_HISTORY + 6; // 版 1〜36
    for (let v = 2; v <= total; v++) {
      // 偶数の版は持ち主、奇数の版は編集者が保存する
      const res = await put(env, created.id, song({ title: `v${v}` }), v - 1, v % 2 === 0 ? created.ownerToken : undefined);
      expect(res.status).toBe(200);
      savedAt.set(v, ((await res.json()) as State).updatedAt);
    }
    const res = await handleLive(req('GET', `/api/live/${created.id}/history`, { token: created.ownerToken }), env);
    const { items } = (await res.json()) as { items: { version: number; savedAt: number; by: string }[] };
    expect(items).toHaveLength(MAX_HISTORY);
    expect(items.map((i) => i.version)).toEqual(Array.from({ length: MAX_HISTORY }, (_, i) => total - 1 - i));
    for (const i of items) {
      expect(i.by).toBe(i.version === 1 || i.version % 2 === 0 ? 'owner' : 'editor');
      expect(i.savedAt).toBe(savedAt.get(i.version));
    }
    // 今の版 + 以前の版 30 件だけが残る
    const keys = songKeys(env, created.id);
    expect(keys).toHaveLength(MAX_HISTORY + 1);
    const oldest = total - MAX_HISTORY; // 6
    expect(keys).not.toContain(`song:${oldest - 1}`);
    expect(keys).toContain(`song:${oldest}`);

    const gone = await handleLive(req('GET', `/api/live/${created.id}/history/${oldest - 1}`, { token: created.ownerToken }), env);
    expect(gone.status).toBe(404);
    const kept = await handleLive(req('GET', `/api/live/${created.id}/history/${oldest}`, { token: created.ownerToken }), env);
    expect(((await kept.json()) as { song: Song }).song.title).toBe(`v${oldest}`);
  });

  it('持ち主だけ: 合言葉なしは 401（WWW-Authenticate）、違えば 403、共有が無ければ 404', async () => {
    const env = makeEnv();
    const created = await create(env, 'edit');
    await put(env, created.id, song(), 1);
    for (const path of [`/api/live/${created.id}/history`, `/api/live/${created.id}/history/1`]) {
      const none = await handleLive(req('GET', path), env);
      expect(none.status, path).toBe(401);
      expect(none.headers.get('WWW-Authenticate')).toBe('Bearer');
      expect(await errorOf(none)).toMatch(/トークン.*ありません/);
      for (const token of [generateToken(), 'abc']) {
        const wrong = await handleLive(req('GET', path, { token }), env);
        expect(wrong.status, path).toBe(403);
        expect(await errorOf(wrong)).toMatch(/トークン.*違います/);
      }
    }
    const missing = generateShareId();
    expect((await handleLive(req('GET', `/api/live/${missing}/history`, { token: generateToken() }), env)).status).toBe(404);
    expect((await handleLive(req('GET', `/api/live/${missing}/history/1`, { token: generateToken() }), env)).status).toBe(404);
    expect((await handleLive(req('GET', '/api/live/bad-id/history', { token: generateToken() }), env)).status).toBe(404);
  });
});

describe('連動共有: 権限の変更（PATCH）', () => {
  it('持ち主は access を変えられる（版・更新日時は変わらない）。変えた権限がすぐ効く', async () => {
    const env = makeEnv();
    const created = await create(env, 'view');
    expect((await put(env, created.id, song(), 1)).status).toBe(403);

    const res = await handleLive(req('PATCH', `/api/live/${created.id}`, { token: created.ownerToken, body: { access: 'edit' } }), env);
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    expect(await res.json()).toEqual({ id: created.id, version: 1, access: 'edit', updatedAt: created.updatedAt });
    expect(metaOf(env, created.id).access).toBe('edit');
    expect((await getState(env, created.id, 1)).access).toBe('edit');
    expect((await put(env, created.id, song(), 1)).status).toBe(200);

    const back = await handleLive(req('PATCH', `/api/live/${created.id}`, { token: created.ownerToken, body: { access: 'view' } }), env);
    expect(await back.json()).toMatchObject({ version: 2, access: 'view' });
    const refused = await put(env, created.id, song(), 2);
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatch(/閲覧のみ/);

    // 同じ値にしても 200
    const same = await handleLive(req('PATCH', `/api/live/${created.id}`, { token: created.ownerToken, body: { access: 'view' } }), env);
    expect(same.status).toBe(200);
  });

  it('合言葉なし 401 / 違う 403 / 共有なし 404 / access が正しくない 400', async () => {
    const env = makeEnv();
    const created = await create(env, 'edit');
    const path = `/api/live/${created.id}`;
    const none = await handleLive(req('PATCH', path, { body: { access: 'view' } }), env);
    expect(none.status).toBe(401);
    expect(none.headers.get('WWW-Authenticate')).toBe('Bearer');
    const wrong = await handleLive(req('PATCH', path, { token: generateToken(), body: { access: 'view' } }), env);
    expect(wrong.status).toBe(403);
    const missing = await handleLive(
      req('PATCH', `/api/live/${generateShareId()}`, { token: created.ownerToken, body: { access: 'view' } }),
      env,
    );
    expect(missing.status).toBe(404);
    for (const body of [{ access: 'admin' }, {}, '{x', [], 'null']) {
      const res = await handleLive(req('PATCH', path, { token: created.ownerToken, body }), env);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(metaOf(env, created.id).access).toBe('edit');
  });
});

describe('連動共有: 停止（DELETE）', () => {
  it('持ち主が止めると 204。データはすべて消え、以後はどの操作も 404', async () => {
    const env = makeEnv();
    const created = await create(env, 'edit');
    await put(env, created.id, song(), 1);
    const path = `/api/live/${created.id}`;

    const none = await handleLive(req('DELETE', path), env);
    expect(none.status).toBe(401);
    expect(none.headers.get('WWW-Authenticate')).toBe('Bearer');
    const wrong = await handleLive(req('DELETE', path, { token: generateToken() }), env);
    expect(wrong.status).toBe(403);
    expect(metaOf(env, created.id).version).toBe(2);

    const res = await handleLive(req('DELETE', path, { token: created.ownerToken }), env);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(storageOf(env, created.id).data.size).toBe(0);

    const got = await handleLive(req('GET', path), env);
    expect(got.status).toBe(404);
    expect(await errorOf(got)).toBe(NOT_FOUND);
    expect((await handleLive(req('GET', `${path}?since=2`), env)).status).toBe(404);
    expect((await put(env, created.id, song(), 2)).status).toBe(404);
    expect((await put(env, created.id, song(), 2, created.ownerToken)).status).toBe(404);
    expect((await handleLive(req('PATCH', path, { token: created.ownerToken, body: { access: 'view' } }), env)).status).toBe(404);
    expect((await handleLive(req('GET', `${path}/history`, { token: created.ownerToken }), env)).status).toBe(404);
    expect((await handleLive(req('DELETE', path, { token: created.ownerToken }), env)).status).toBe(404);
    expect(storageOf(env, created.id).data.size).toBe(0);
  });
});

describe('連動共有: 経路・メソッド・Origin・回数制限', () => {
  it('対応していないメソッドは 405（Allow 付き）', async () => {
    const env = makeEnv();
    const { id, ownerToken } = await create(env);
    const cases: [string, string, string][] = [
      ['GET', '/api/live', 'POST'],
      ['PUT', '/api/live', 'POST'],
      ['POST', `/api/live/${id}`, 'GET, PUT, PATCH, DELETE'],
      ['OPTIONS', `/api/live/${id}`, 'GET, PUT, PATCH, DELETE'],
      ['HEAD', `/api/live/${id}`, 'GET, PUT, PATCH, DELETE'],
      ['DELETE', `/api/live/${id}/history`, 'GET'],
      ['POST', `/api/live/${id}/history/1`, 'GET'],
    ];
    for (const [method, path, allow] of cases) {
      const res = await handleLive(req(method, path, { token: ownerToken }), env);
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.get('Allow')).toBe(allow);
      if (method !== 'HEAD') expect(await errorOf(res)).toMatch(/メソッド/);
    }
    expect(metaOf(env, id).version).toBe(1);
  });

  it('知らない /api/live の経路は 404 JSON', async () => {
    const env = makeEnv();
    const id = generateShareId();
    for (const path of ['/api/live/', `/api/live/${id}/`, `/api/live/${id}/extra`, `/api/live/${id}/history/`, `/api/live/${id}/history/1/x`]) {
      const res = await handleLive(req('GET', path), env);
      expect(res.status, path).toBe(404);
      expectCommonHeaders(res);
      expect(await errorOf(res)).toBe('そのAPIはありません。');
    }
    expect(env.LIVE.calls).toBe(0);
  });

  it('別のサイト（Origin が違う）からの書き込みは 403。読み取り・同じ Origin・Origin なしは通す', async () => {
    const env = makeEnv();
    const evil = { Origin: 'https://evil.example' };
    for (const origin of [evil, { Origin: 'null' }]) {
      const post = await handleLive(req('POST', '/api/live', { body: { song: song(), access: 'edit' }, headers: origin }), env);
      expect(post.status).toBe(403);
      expect(await errorOf(post)).toMatch(/別のサイト/);
    }
    expect(env.LIVE.calls).toBe(0);

    const same = await handleLive(req('POST', '/api/live', { body: { song: song(), access: 'edit' }, headers: { Origin: ORIGIN } }), env);
    expect(same.status).toBe(201);
    const { id, ownerToken } = (await same.json()) as Created;

    const writes = [
      req('PUT', `/api/live/${id}`, { body: { song: song(), baseVersion: 1 }, headers: evil }),
      req('PUT', `/api/live/${id}`, { token: ownerToken, body: { song: song(), baseVersion: 1 }, headers: evil }),
      req('PATCH', `/api/live/${id}`, { token: ownerToken, body: { access: 'view' }, headers: evil }),
      req('DELETE', `/api/live/${id}`, { token: ownerToken, headers: evil }),
    ];
    for (const r of writes) {
      const res = await handleLive(r, env);
      expect(res.status, r.method).toBe(403);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
    expect(metaOf(env, id)).toMatchObject({ version: 1, access: 'edit' });

    const get = await handleLive(req('GET', `/api/live/${id}`, { headers: evil }), env);
    expect(get.status).toBe(200);
    expect(get.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const history = await handleLive(req('GET', `/api/live/${id}/history`, { token: ownerToken, headers: evil }), env);
    expect(history.status).toBe(200);
    const ok = await handleLive(
      req('PUT', `/api/live/${id}`, { body: { song: song(), baseVersion: 1 }, headers: { Origin: ORIGIN } }),
      env,
    );
    expect(ok.status).toBe(200);
  });

  it('書き込み（作成・更新・権限・停止）だけ IP ごとに回数制限（LIVE_LIMITER）。超えたら 429', async () => {
    const ip = { 'CF-Connecting-IP': '203.0.113.7' };
    const counting = new FakeLimiter(true);
    const env = makeEnv(counting);
    const { id, ownerToken } = await create(env, 'edit');
    await handleLive(req('GET', `/api/live/${id}`), env);
    await handleLive(req('GET', `/api/live/${id}?since=1`), env);
    await handleLive(req('GET', `/api/live/${id}/history`, { token: ownerToken }), env);
    expect(counting.keys).toEqual(['unknown']); // POST の1回だけ
    await handleLive(req('PUT', `/api/live/${id}`, { body: { song: song(), baseVersion: 1 }, headers: ip }), env);
    await handleLive(req('PATCH', `/api/live/${id}`, { token: ownerToken, body: { access: 'edit' }, headers: ip }), env);
    expect(counting.keys).toEqual(['unknown', '203.0.113.7', '203.0.113.7']);

    const blocked = new FakeLimiter(false);
    const env2: TestEnv = { LIVE: env.LIVE, LIVE_LIMITER: blocked };
    const calls = env.LIVE.calls;
    const writes = [
      req('POST', '/api/live', { body: { song: song(), access: 'view' }, headers: ip }),
      req('PUT', `/api/live/${id}`, { body: { song: song(), baseVersion: 2 }, headers: ip }),
      req('PATCH', `/api/live/${id}`, { token: ownerToken, body: { access: 'view' }, headers: ip }),
      req('DELETE', `/api/live/${id}`, { token: ownerToken, headers: ip }),
    ];
    for (const r of writes) {
      const res = await handleLive(r, env2);
      expect(res.status, r.method).toBe(429);
      expect(res.headers.get('Retry-After')).toBe('60');
      expect(await errorOf(res)).toMatch(/少し待って/);
    }
    expect(blocked.keys).toEqual(Array(4).fill('203.0.113.7'));
    expect(env.LIVE.calls).toBe(calls); // Durable Object まで届かない
    expect(metaOf(env, id)).toMatchObject({ version: 2, access: 'edit' });

    // 読み取りは制限しない
    expect((await handleLive(req('GET', `/api/live/${id}`), env2)).status).toBe(200);
    expect((await handleLive(req('GET', `/api/live/${id}/history/1`, { token: ownerToken }), env2)).status).toBe(200);
  });

  it('作った id の共有が既にあれば（Durable Object が断る）別の id で作り直す。何度も重なれば 500', async () => {
    const env = makeEnv();
    const taken = await create(env, 'view', song({ title: '先にある共有' }));
    const takenMeta = metaOf(env, taken.id);

    env.LIVE.collideWith = taken.id;
    env.LIVE.collide = 2;
    const created = await create(env, 'edit', song({ title: '新しい共有' }));
    expect(env.LIVE.collide).toBe(0);
    expect(created.id).not.toBe(taken.id);
    expect((await getState(env, created.id)).song?.title).toBe('新しい共有');
    // 先にある共有は書き換わらない
    expect(metaOf(env, taken.id)).toEqual(takenMeta);
    expect((await getState(env, taken.id)).song?.title).toBe('先にある共有');

    env.LIVE.collide = MAX_ID_ATTEMPTS;
    const res = await handleLive(req('POST', '/api/live', { body: { song: song(), access: 'view' } }), env);
    expect(res.status).toBe(500);
    expect(await errorOf(res)).toMatch(/共有リンクを作れませんでした/);
    expect(metaOf(env, taken.id)).toEqual(takenMeta);
  });

  it('Durable Object・ストレージが失敗したら 500 JSON（中身は出さない）', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const down: LiveEnv = {
        LIVE: {
          idFromName: (name) => ({ toString: () => name }),
          get: () => ({ fetch: () => Promise.reject(new Error('object down')) }),
        },
      };
      const res = await handleLive(req('GET', `/api/live/${generateShareId()}`), down);
      expect(res.status).toBe(500);
      expectCommonHeaders(res);
      expect(await errorOf(res)).not.toContain('object down');

      const env = makeEnv();
      const { id } = await create(env);
      storageOf(env, id).failing = true;
      const failed = await handleLive(req('GET', `/api/live/${id}`), env);
      expect(failed.status).toBe(500);
      expect(await errorOf(failed)).not.toContain('storage down');
      // 失敗の後も、次の指示は処理できる（順番待ちが詰まらない）
      storageOf(env, id).failing = false;
      expect((await getState(env, id)).version).toBe(1);
    } finally {
      console.error = original;
    }
  });
});

describe('Durable Object（LiveShare / LiveShareCore）', () => {
  it('同じ共有への2回目の作成は断る（409）。中身は変わらない', async () => {
    const storage = new MemoryStorage();
    const core = new LiveShareCore(storage, () => 1000);
    const s = song();
    const first = await core.run({ op: 'init', id: 'abcdefghijkl', song: s, access: 'view', ownerTokenHash: 'a'.repeat(64) });
    expect(first).toEqual({ status: 201, body: { id: 'abcdefghijkl', version: 1, access: 'view', updatedAt: 1000 } });
    const before = structuredClone([...storage.data]);
    const again = await core.run({ op: 'init', id: 'abcdefghijkl', song: song(), access: 'edit', ownerTokenHash: 'b'.repeat(64) });
    expect(again.status).toBe(409);
    expect([...storage.data]).toEqual(before);
  });

  it('時計が戻っても更新日時は前の版より前にならない', async () => {
    const storage = new MemoryStorage();
    let now = 5000;
    const core = new LiveShareCore(storage, () => now);
    await core.run({ op: 'init', id: 'abcdefghijkl', song: song(), access: 'edit', ownerTokenHash: 'a'.repeat(64) });
    now = 4000;
    const res = await core.run({ op: 'put', tokenHash: null, body: { text: JSON.stringify({ song: song(), baseVersion: 1 }) } });
    expect(res).toEqual({ status: 200, body: { id: 'abcdefghijkl', version: 2, access: 'edit', updatedAt: 5000 } });
  });

  it('LiveShare.fetch: JSON でない指示は 400 JSON', async () => {
    const object = new LiveShare({ storage: new MemoryStorage() }, {});
    const res = await object.fetch(new Request('https://live-share.internal/', { method: 'POST', body: 'nope' }));
    expect(res.status).toBe(400);
    expectCommonHeaders(res);
  });
});

describe('Worker の入口', () => {
  it('/api/live は連動共有、/api/shares はスナップショット共有、それ以外は静的ファイル（ASSETS）', async () => {
    const seen: string[] = [];
    const kv = new Map<string, string>();
    const shares: ShareStore = {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    };
    const shareLimiter = new FakeLimiter(false);
    const env = {
      ...makeEnv(),
      SHARES: shares,
      // スナップショット共有の回数制限は、連動共有には使わない
      SHARE_LIMITER: shareLimiter,
      // 同期（/api/sync）はここでは使わない（worker/sync.test.ts で確かめる）
      SYNC: {
        idFromName: () => {
          throw new Error('unused');
        },
        get: () => {
          throw new Error('unused');
        },
      },
      ASSETS: {
        fetch: async (r: Request) => {
          seen.push(new URL(r.url).pathname);
          return new Response('asset');
        },
      },
    };

    const created = await worker.fetch(req('POST', '/api/live', { body: { song: song(), access: 'view' } }), env, {});
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as Created;
    const got = await worker.fetch(req('GET', `/api/live/${id}`), env, {});
    expect(got.status).toBe(200);
    expect(((await got.json()) as State).version).toBe(1);
    expect(shareLimiter.keys).toEqual([]);

    const snapshot = await worker.fetch(req('POST', '/api/shares', { body: { song: song() } }), env, {});
    expect(snapshot.status).toBe(429); // /api/shares は SHARE_LIMITER を使う
    expect(shareLimiter.keys).toEqual(['unknown']);
    const notLive = await worker.fetch(req('GET', '/api/lively'), env, {});
    expect(notLive.status).toBe(404);

    const asset = await worker.fetch(req('GET', `/l/${id}`), env, {});
    expect(await asset.text()).toBe('asset');
    expect(seen).toEqual([`/l/${id}`]);
  });
});

describe('即時反映（WebSocket）', () => {
  /** つないでいる画面の偽物 */
  class FakeSocket {
    sent: string[] = [];
    closed: number | null = null;
    send(t: string) {
      this.sent.push(t);
    }
    close(code: number) {
      this.closed = code;
    }
  }

  function objectWithSockets() {
    const storage = new MemoryStorage();
    const sockets = [new FakeSocket(), new FakeSocket()];
    const state = {
      storage,
      acceptWebSocket: () => {},
      getWebSockets: () => sockets as unknown as WebSocket[],
    };
    return { object: new LiveShare(state, {}), sockets };
  }
  const command = (c: unknown) =>
    new Request('https://live-share.internal/', { method: 'POST', body: JSON.stringify(c) });
  const events = (s: FakeSocket) => s.sent.map((t) => JSON.parse(t));

  it('更新・権限の変更のたびに、つないでいる画面すべてに新しい版を知らせる', async () => {
    const { object, sockets } = objectWithSockets();
    const hash = await sha256Hex('t'.repeat(43));
    await object.fetch(command({ op: 'init', id: 'abcdefghijkl', song: song(), access: 'edit', ownerTokenHash: hash }));
    expect(sockets[0].sent).toEqual([]); // 作っただけでは送らない
    await object.fetch(command({ op: 'put', tokenHash: null, body: { text: JSON.stringify({ song: song(), baseVersion: 1 }) } }));
    await object.fetch(command({ op: 'patch', tokenHash: hash, body: { text: JSON.stringify({ access: 'view' }) } }));
    for (const s of sockets) {
      expect(events(s)).toEqual([
        { type: 'changed', version: 2, access: 'edit' },
        { type: 'changed', version: 2, access: 'view' },
      ]);
    }
  });

  it('先に更新されていた（409）・権限が同じ・閲覧のみで断った、は知らせない', async () => {
    const { object, sockets } = objectWithSockets();
    const hash = await sha256Hex('t'.repeat(43));
    await object.fetch(command({ op: 'init', id: 'abcdefghijkl', song: song(), access: 'view', ownerTokenHash: hash }));
    const res = await object.fetch(command({ op: 'put', tokenHash: null, body: { text: JSON.stringify({ song: song(), baseVersion: 1 }) } }));
    expect(res.status).toBe(403);
    await object.fetch(command({ op: 'patch', tokenHash: hash, body: { text: JSON.stringify({ access: 'view' }) } }));
    await object.fetch(command({ op: 'put', tokenHash: hash, body: { text: JSON.stringify({ song: song(), baseVersion: 1 }) } }));
    const conflict = await object.fetch(command({ op: 'put', tokenHash: hash, body: { text: JSON.stringify({ song: song(), baseVersion: 1 }) } }));
    expect(conflict.status).toBe(409);
    expect(events(sockets[0])).toEqual([{ type: 'changed', version: 2, access: 'view' }]);
  });

  it('止めたら gone を送って閉じる', async () => {
    const { object, sockets } = objectWithSockets();
    const hash = await sha256Hex('t'.repeat(43));
    await object.fetch(command({ op: 'init', id: 'abcdefghijkl', song: song(), access: 'view', ownerTokenHash: hash }));
    await object.fetch(command({ op: 'delete', tokenHash: hash }));
    expect(events(sockets[1])).toEqual([{ type: 'gone' }]);
    expect(sockets[1].closed).toBe(1000);
  });

  const wsReq = (path: string, headers: Record<string, string> = { Upgrade: 'websocket' }) =>
    req('GET', path, { headers });

  it('WebSocket でない GET は 426、別のサイトからは 403、形の違う id は 404', async () => {
    const env = makeEnv();
    const { id } = await create(env);
    expect((await handleLive(wsReq(`/api/live/${id}/ws`, {}), env)).status).toBe(426);
    expect((await handleLive(wsReq(`/api/live/${id}/ws`, { Upgrade: 'websocket', Origin: 'https://evil.example' }), env)).status).toBe(403);
    expect((await handleLive(wsReq('/api/live/bad!/ws'), env)).status).toBe(404);
    expect((await handleLive(req('POST', `/api/live/${id}/ws`), env)).status).toBe(405);
  });

  it('Durable Object に渡す。無い共有は 404、WebSocket の無い環境は 501', async () => {
    const env = makeEnv();
    expect((await handleLive(wsReq(`/api/live/${generateShareId()}/ws`), env)).status).toBe(404);
    const { id } = await create(env);
    const res = await handleLive(wsReq(`/api/live/${id}/ws`), env);
    expect(res.status).toBe(501); // テストの偽物には WebSocket が無い
  });
});
