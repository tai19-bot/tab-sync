import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA } from '../src/model/migrate';
import { createSong } from '../src/model/song';
import type { Song } from '../src/model/types';
import type { SyncEntry, SyncEvent } from '../src/share/protocol';
import worker from './index';
import type { DurableObjectId, DurableObjectNamespace, DurableObjectStub } from './liveShare';
import {
  type ShareLimiter,
  type ShareStore,
  generateShareId,
  generateToken,
  MAX_BODY_BYTES,
  MAX_ID_ATTEMPTS,
  sha256Hex,
} from './share';
import { type SyncEnv, handleSync, isSyncPath, websocketToken } from './sync';
import {
  type StoredEntry,
  type SyncMeta,
  type SyncObjectState,
  type SyncStorage,
  MAX_SONG_HISTORY,
  MAX_SYNC_ENTRIES,
  MAX_SYNC_SOCKETS,
  SyncSpace,
  SyncSpaceCore,
  TOKEN_HASH_HEADER,
  TRASH_RETENTION_MS,
} from './syncSpace';

const ORIGIN = 'https://tab-sync.example.workers.dev';
const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// 偽物

/** Durable Object のストレージの偽物（値は本物と同じく複製して出し入れする） */
class MemoryStorage implements SyncStorage {
  readonly data = new Map<string, unknown>();
  /** get / list されたキー（軽い確認で目録を読んでいないことを確かめる） */
  readonly reads: string[] = [];
  failing = false;
  async get<T>(key: string): Promise<T | undefined> {
    if (this.failing) throw new Error('storage down');
    this.reads.push(key);
    const v = this.data.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put(entries: Record<string, unknown>): Promise<void> {
    if (this.failing) throw new Error('storage down');
    expect(Object.keys(entries).length).toBeLessThanOrEqual(128);
    for (const [k, v] of Object.entries(entries)) this.data.set(k, structuredClone(v));
  }
  async delete(keys: string[]): Promise<number> {
    expect(keys.length).toBeLessThanOrEqual(128);
    let n = 0;
    for (const k of keys) if (this.data.delete(k)) n++;
    return n;
  }
  async deleteAll(): Promise<void> {
    this.data.clear();
  }
  async list<T>({ prefix }: { prefix: string }): Promise<Map<string, T>> {
    if (this.failing) throw new Error('storage down');
    this.reads.push(`list:${prefix}`);
    const out = new Map<string, T>();
    for (const k of [...this.data.keys()].filter((k) => k.startsWith(prefix)).sort()) {
      out.set(k, structuredClone(this.data.get(k)) as T);
    }
    return out;
  }
}

/** つないでいる端末の偽物 */
class FakeSocket {
  sent: string[] = [];
  send(t: string) {
    this.sent.push(t);
  }
  close() {}
}

interface FakeObject {
  storage: MemoryStorage;
  object: SyncSpace;
  sockets: FakeSocket[];
}

/** 名前ごとに Durable Object（本物の SyncSpace クラス）を1つ作る偽の namespace */
class FakeNamespace implements DurableObjectNamespace {
  readonly objects = new Map<string, FakeObject>();
  /** Durable Object に届いたリクエスト */
  readonly requests: Request[] = [];
  /** これが 0 より大きい間は、どの id を頼まれても collideWith のグループにつなぐ（id の重なりを再現する） */
  collide = 0;
  collideWith = '';
  /** true なら WebSocket（Hibernation API）を持つ偽物にする */
  constructor(private readonly withSockets = false) {}

  get calls(): number {
    return this.requests.length;
  }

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
        this.requests.push(r.clone());
        return object.fetch(r);
      },
    };
  }

  entry(name: string): FakeObject {
    let e = this.objects.get(name);
    if (!e) {
      const storage = new MemoryStorage();
      const sockets: FakeSocket[] = [];
      const state: SyncObjectState = this.withSockets
        ? { storage, acceptWebSocket: () => {}, getWebSockets: () => sockets as unknown as WebSocket[] }
        : { storage };
      e = { storage, object: new SyncSpace(state, {}), sockets };
      this.objects.set(name, e);
    }
    return e;
  }

  /** データを持っている（作成済みの）グループの数 */
  get spaceCount(): number {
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

type TestEnv = SyncEnv & { SYNC: FakeNamespace };

function makeEnv(limiter?: ShareLimiter, withSockets = false): TestEnv {
  return { SYNC: new FakeNamespace(withSockets), SYNC_LIMITER: limiter };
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

function song(init: Parameters<typeof createSong>[0] = {}, measures = 2): Song {
  return createSong({ title: 'テストの曲', artist: 'だれか', ...init }, measures);
}

interface Created {
  id: string;
  token: string;
}

interface Status {
  spaceVersion: number;
  songId: string;
  version: number;
  updatedAt: number;
}

interface Index {
  spaceVersion: number;
  entries?: SyncEntry[];
}

type SongBody = SyncEntry & { song: Song };

async function create(env: SyncEnv): Promise<Created> {
  const res = await handleSync(req('POST', '/api/sync'), env);
  expect(res.status).toBe(201);
  return (await res.json()) as Created;
}

const songPath = (space: Created, songId: string, suffix = '') => `/api/sync/${space.id}/songs/${songId}${suffix}`;

function put(env: SyncEnv, space: Created, s: Song, baseVersion: number, token = space.token): Promise<Response> {
  return handleSync(req('PUT', songPath(space, s.id), { token, body: { song: s, baseVersion } }), env);
}

async function putOk(env: SyncEnv, space: Created, s: Song, baseVersion: number): Promise<Status> {
  const res = await put(env, space, s, baseVersion);
  expect(res.status).toBe(200);
  return (await res.json()) as Status;
}

function del(env: SyncEnv, space: Created, songId: string, mode: string | null, token = space.token): Promise<Response> {
  return handleSync(req('DELETE', songPath(space, songId, mode === null ? '' : `?mode=${mode}`), { token }), env);
}

function restore(env: SyncEnv, space: Created, songId: string, token = space.token): Promise<Response> {
  return handleSync(req('POST', songPath(space, songId, '/restore'), { token }), env);
}

async function getIndex(env: SyncEnv, space: Created, since?: number): Promise<Index> {
  const res = await handleSync(
    req('GET', `/api/sync/${space.id}${since === undefined ? '' : `?since=${since}`}`, { token: space.token }),
    env,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Index;
}

async function getSong(env: SyncEnv, space: Created, songId: string): Promise<Response> {
  return handleSync(req('GET', songPath(space, songId), { token: space.token }), env);
}

function storageOf(env: TestEnv, id: string): MemoryStorage {
  const e = env.SYNC.objects.get(id);
  if (!e) throw new Error('no object');
  return e.storage;
}

function metaOf(env: TestEnv, id: string): SyncMeta {
  const m = storageOf(env, id).data.get('meta');
  if (!m) throw new Error('no meta');
  return m as SyncMeta;
}

const keysOf = (env: TestEnv, id: string, prefix = ''): string[] =>
  [...storageOf(env, id).data.keys()].filter((k) => k.startsWith(prefix)).sort();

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

const SPACE_NOT_FOUND = '同期グループが見つかりません（つなぐリンクが違うか、同期グループが無くなりました）。';
const SONG_NOT_FOUND = 'その曲は同期されていません（同期をやめたか、ごみ箱から消えました）。';

// ---------------------------------------------------------------------------

describe('同期: 作成', () => {
  it('POST /api/sync → 201 { id, token }。合言葉は SHA-256 だけを保存し、版は 1 から', async () => {
    const env = makeEnv();
    const res = await handleSync(req('POST', '/api/sync'), env);
    expect(res.status).toBe(201);
    expectCommonHeaders(res);
    const created = (await res.json()) as Created;
    expect(Object.keys(created).sort()).toEqual(['id', 'token']);
    expect(created.id).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);

    const meta = metaOf(env, created.id);
    expect(meta).toEqual({
      id: created.id,
      tokenHash: await sha256Hex(created.token),
      createdAt: expect.any(Number),
      spaceVersion: 1,
      trash: {},
    });
    expect(JSON.stringify([...storageOf(env, created.id).data])).not.toContain(created.token);
    expect(await getIndex(env, created)).toEqual({ spaceVersion: 1, entries: [] });
  });

  it('作成ごとに別の id・合言葉になる。本文は要らない（あっても読まない）', async () => {
    const env = makeEnv();
    const a = await create(env);
    const b = await create(env);
    expect(a.id).not.toBe(b.id);
    expect(a.token).not.toBe(b.token);
    const withBody = await handleSync(req('POST', '/api/sync', { body: '{not json' }), env);
    expect(withBody.status).toBe(201);
    expect(env.SYNC.spaceCount).toBe(3);
  });

  it('作った id のグループが既にあれば別の id で作り直す（先にあるグループは書き換えない）。何度も重なれば 500', async () => {
    const env = makeEnv();
    const taken = await create(env);
    const before = metaOf(env, taken.id);
    env.SYNC.collideWith = taken.id;
    env.SYNC.collide = 2;
    const created = await create(env);
    expect(env.SYNC.collide).toBe(0);
    expect(created.id).not.toBe(taken.id);
    expect(metaOf(env, taken.id)).toEqual(before);
    expect(metaOf(env, created.id).tokenHash).toBe(await sha256Hex(created.token));

    env.SYNC.collide = MAX_ID_ATTEMPTS;
    const res = await handleSync(req('POST', '/api/sync'), env);
    expect(res.status).toBe(500);
    expect(await errorOf(res)).toMatch(/同期グループを作れませんでした/);
    expect(metaOf(env, taken.id)).toEqual(before);
    // 古い合言葉のまま使える
    expect((await getIndex(env, taken)).spaceVersion).toBe(1);
  });
});

describe('同期: 合言葉', () => {
  it('合言葉なしは（グループの有無に関係なく）401 + WWW-Authenticate', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    await putOk(env, space, s, 0);
    const ids = [space.id, generateShareId(), 'bad-id'];
    for (const id of ids) {
      const target = { id, token: space.token };
      const requests = [
        req('GET', `/api/sync/${id}`),
        req('GET', `/api/sync/${id}?since=1`),
        req('GET', songPath(target, s.id)),
        req('PUT', songPath(target, s.id), { body: { song: s, baseVersion: 1 } }),
        req('DELETE', songPath(target, s.id, '?mode=trash')),
        req('POST', songPath(target, s.id, '/restore')),
        req('GET', `/api/sync/${id}`, { headers: { Authorization: 'Basic abc' } }),
      ];
      for (const r of requests) {
        const res = await handleSync(r, env);
        expect(res.status, `${r.method} ${r.url}`).toBe(401);
        expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
        expectCommonHeaders(res);
        expect(await errorOf(res)).toMatch(/合言葉.*ありません/);
      }
    }
    expect(metaOf(env, space.id).spaceVersion).toBe(2);
  });

  it('合言葉違い・グループなし・形の違う id は、どれも同じ 404（見分けられない）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const other = await create(env);
    const s = song();
    await putOk(env, space, s, 0);
    const targets: Created[] = [
      { id: space.id, token: generateToken() }, // 合言葉違い
      { id: space.id, token: other.token }, // 別のグループの合言葉
      { id: space.id, token: 'abc' }, // 形の違う合言葉
      { id: space.id, token: (await sha256Hex(space.token)) }, // ハッシュそのものを送っても通らない
      { id: generateShareId(), token: space.token }, // グループなし
      { id: 'bad$id', token: space.token }, // 形の違う id
    ];
    for (const t of targets) {
      const requests = [
        req('GET', `/api/sync/${t.id}`, { token: t.token }),
        req('GET', `/api/sync/${t.id}?since=2`, { token: t.token }),
        req('GET', songPath(t, s.id), { token: t.token }),
        req('PUT', songPath(t, s.id), { token: t.token, body: { song: s, baseVersion: 1 } }),
        req('PUT', songPath(t, s.id), { token: t.token, body: '{not json' }),
        req('DELETE', songPath(t, s.id, '?mode=unlink'), { token: t.token }),
        req('DELETE', songPath(t, s.id, '?mode=bad'), { token: t.token }),
        req('POST', songPath(t, s.id, '/restore'), { token: t.token }),
      ];
      for (const r of requests) {
        const res = await handleSync(r, env);
        expect(res.status, `${t.id} ${t.token} ${r.method} ${r.url}`).toBe(404);
        expectCommonHeaders(res);
        expect(await errorOf(res)).toBe(SPACE_NOT_FOUND);
      }
    }
    // 何も変わらず、無いグループのストレージにも何も書かない
    expect(metaOf(env, space.id).spaceVersion).toBe(2);
    expect((await getSong(env, space, s.id)).status).toBe(200);
    expect(env.SYNC.spaceCount).toBe(2);
  });

  it('形の違う id は Durable Object に聞かずに 404', async () => {
    const env = makeEnv();
    const token = generateToken();
    for (const bad of ['short', 'abc$def!ghi%', 'abcdefghijklm']) {
      const res = await handleSync(req('GET', `/api/sync/${bad}`, { token }), env);
      expect(res.status, bad).toBe(404);
      expect(await errorOf(res)).toBe(SPACE_NOT_FOUND);
    }
    expect(env.SYNC.calls).toBe(0);
  });
});

describe('同期: 曲の追加・取得・目録', () => {
  it('baseVersion 0 で新しく足す → 200 SyncSongStatus。曲の id は songId、グループの版が上がる', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song({ title: '最初の曲' });
    const res = await put(env, space, s, 0);
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    const status = (await res.json()) as Status;
    expect(status).toEqual({ spaceVersion: 2, songId: s.id, version: 1, updatedAt: expect.any(Number) });

    expect(keysOf(env, space.id)).toEqual([`entry:${s.id}`, 'meta', `song:${s.id}`]);
    const stored = storageOf(env, space.id).data.get(`entry:${s.id}`) as StoredEntry;
    expect(stored).toEqual({ songId: s.id, version: 1, updatedAt: status.updatedAt, title: '最初の曲', history: [] });
    expect((storageOf(env, space.id).data.get(`song:${s.id}`) as Song).id).toBe(s.id);

    const index = await getIndex(env, space);
    expect(index).toEqual({
      spaceVersion: 2,
      entries: [{ songId: s.id, version: 1, updatedAt: status.updatedAt, title: '最初の曲' }],
    });

    const got = await getSong(env, space, s.id);
    expect(got.status).toBe(200);
    expectCommonHeaders(got);
    const body = (await got.json()) as SongBody;
    expect(Object.keys(body).sort()).toEqual(['song', 'songId', 'title', 'updatedAt', 'version']);
    expect(body).toMatchObject({ songId: s.id, version: 1, updatedAt: status.updatedAt, title: '最初の曲' });
    expect(body.song.id).toBe(s.id);
    expect(body.song.measures.map((m) => m.id)).toEqual(s.measures.map((m) => m.id));
  });

  it('本文の曲の id が songId と違っても、保存する曲の id は songId にする', async () => {
    const env = makeEnv();
    const space = await create(env);
    const songId = crypto.randomUUID();
    const res = await handleSync(
      req('PUT', songPath(space, songId), { token: space.token, body: { song: { ...song(), id: 'other-id' }, baseVersion: 0 } }),
      env,
    );
    expect(res.status).toBe(200);
    const got = (await (await getSong(env, space, songId)).json()) as SongBody;
    expect(got.song.id).toBe(songId);
    expect(JSON.stringify([...storageOf(env, space.id).data])).not.toContain('other-id');
  });

  it('古い形式の曲は今の形式にしてから保存する', async () => {
    const env = makeEnv();
    const space = await create(env);
    const base = song({ bpm: 120 }, 4);
    const v1 = {
      ...base,
      schemaVersion: 1,
      syncPoints: [
        { measureId: base.measures[0].id, timeSec: 0 },
        { measureId: base.measures[2].id, timeSec: 4, bpm: 90 },
      ],
    };
    await putOk(env, space, v1 as Song, 0);
    const stored = storageOf(env, space.id).data.get(`song:${base.id}`) as Song;
    expect(stored.schemaVersion).toBe(CURRENT_SCHEMA);
    expect(stored.measures[2].bpm).toBe(90);
  });

  it('since が今の版なら entries を省く（meta しか読まない）。違う・形の違う since なら全件', async () => {
    const env = makeEnv();
    const space = await create(env);
    const a = song({ title: 'A' });
    const b = song({ title: 'B' });
    await putOk(env, space, a, 0);
    await putOk(env, space, b, 0);
    const storage = storageOf(env, space.id);

    storage.reads.length = 0;
    expect(await getIndex(env, space, 3)).toEqual({ spaceVersion: 3 });
    expect(storage.reads).toEqual(['meta']);

    for (const since of ['0', '1', '2', '4', 'abc', '1.0', '-1', '']) {
      const res = await handleSync(req('GET', `/api/sync/${space.id}?since=${since}`, { token: space.token }), env);
      expect(res.status, since).toBe(200);
      const body = (await res.json()) as Index;
      expect(body.spaceVersion).toBe(3);
      expect(body.entries?.map((e) => e.title).sort(), since).toEqual(['A', 'B']);
    }
  });

  it('無い曲・形の違う曲 id は 404（形の違う id は Durable Object に聞かない）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const missing = await getSong(env, space, crypto.randomUUID());
    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toBe(SONG_NOT_FOUND);

    const calls = env.SYNC.calls;
    for (const bad of ['a'.repeat(65), 'abc_def', 'abc.def', '%E3%81%82', 'a%2Fb']) {
      for (const r of [
        req('GET', songPath(space, bad), { token: space.token }),
        req('PUT', songPath(space, bad), { token: space.token, body: { song: song(), baseVersion: 0 } }),
        req('DELETE', songPath(space, bad, '?mode=trash'), { token: space.token }),
        req('POST', songPath(space, bad, '/restore'), { token: space.token }),
      ]) {
        const res = await handleSync(r, env);
        expect(res.status, `${r.method} ${bad}`).toBe(404);
        expect(await errorOf(res)).toBe(SONG_NOT_FOUND);
      }
    }
    expect(env.SYNC.calls).toBe(calls);
    expect(metaOf(env, space.id).spaceVersion).toBe(1);
  });
});

describe('同期: 更新（PUT）と以前の版', () => {
  it('今の版をもとにした更新 → 版が上がり、上書きされた版は hist: に残る', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song({ title: '版1' });
    const first = await putOk(env, space, s, 0);
    const second = await putOk(env, space, { ...s, title: '版2' }, 1);
    expect(second).toEqual({ spaceVersion: 3, songId: s.id, version: 2, updatedAt: expect.any(Number) });
    expect(second.updatedAt).toBeGreaterThanOrEqual(first.updatedAt);

    const stored = storageOf(env, space.id).data.get(`entry:${s.id}`) as StoredEntry;
    expect(stored).toMatchObject({ version: 2, title: '版2', history: [{ version: 1, savedAt: first.updatedAt }] });
    expect((storageOf(env, space.id).data.get(`hist:${s.id}:1`) as Song).title).toBe('版1');
    const got = (await (await getSong(env, space, s.id)).json()) as SongBody;
    expect(got).toMatchObject({ version: 2, title: '版2' });
    expect(got.song.title).toBe('版2');
    // 目録には以前の版の一覧を出さない
    expect(Object.keys((await getIndex(env, space)).entries?.[0] ?? {}).sort()).toEqual(['songId', 'title', 'updatedAt', 'version']);
  });

  it(`以前の版は曲ごとに新しい方から ${MAX_SONG_HISTORY} 件まで残す（ほかの曲の版は消さない）`, async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song({ title: 'v1' });
    const other = song({ title: 'other' });
    await putOk(env, space, s, 0);
    await putOk(env, space, other, 0);
    await putOk(env, space, { ...other, title: 'other2' }, 1);
    const total = MAX_SONG_HISTORY + 4; // 版 1〜9
    for (let v = 2; v <= total; v++) await putOk(env, space, { ...s, title: `v${v}` }, v - 1);

    const kept = Array.from({ length: MAX_SONG_HISTORY }, (_, i) => total - 1 - i); // 8,7,6,5,4
    const stored = storageOf(env, space.id).data.get(`entry:${s.id}`) as StoredEntry;
    expect(stored.history.map((h) => h.version)).toEqual(kept);
    expect(keysOf(env, space.id, `hist:${s.id}:`)).toEqual(kept.map((v) => `hist:${s.id}:${v}`).sort());
    for (const v of kept) expect((storageOf(env, space.id).data.get(`hist:${s.id}:${v}`) as Song).title).toBe(`v${v}`);
    expect(keysOf(env, space.id, `hist:${other.id}:`)).toEqual([`hist:${other.id}:1`]);
  });

  it('baseVersion 0 で既にある曲 → 409 SyncSongConflictResponse（今の内容）。内容は変えない', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song({ title: '先にある曲' });
    const first = await putOk(env, space, s, 0);
    const res = await put(env, space, { ...s, title: '別の端末の曲' }, 0);
    expect(res.status).toBe(409);
    expectCommonHeaders(res);
    const body = (await res.json()) as SongBody & { error: string };
    expect(Object.keys(body).sort()).toEqual(['error', 'song', 'songId', 'title', 'updatedAt', 'version']);
    expect(body).toMatchObject({ error: 'この曲は既に同期されています。', songId: s.id, version: 1, updatedAt: first.updatedAt, title: '先にある曲' });
    expect(body.song.title).toBe('先にある曲');
    expect(metaOf(env, space.id).spaceVersion).toBe(2);
  });

  it('baseVersion が今の版と違えば 409（古い版・未来の版とも）。取り込んで送り直せば通る', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song({ title: '版1' });
    await putOk(env, space, s, 0);
    await putOk(env, space, { ...s, title: '先の更新' }, 1);
    for (const base of [1, 3, 99]) {
      const res = await put(env, space, { ...s, title: '遅れた更新' }, base);
      expect(res.status, String(base)).toBe(409);
      const body = (await res.json()) as SongBody & { error: string };
      expect(body.error).toBe('ほかの端末が先に更新しました。');
      expect(body).toMatchObject({ songId: s.id, version: 2, title: '先の更新' });
      expect(body.song.title).toBe('先の更新');
    }
    expect(metaOf(env, space.id).spaceVersion).toBe(3);
    expect(keysOf(env, space.id, 'hist:')).toEqual([`hist:${s.id}:1`]);
    expect((await putOk(env, space, { ...s, title: '取り込み後' }, 2)).version).toBe(3);
  });

  it('baseVersion > 0 で無い曲（同期をやめた曲）は 404', async () => {
    const env = makeEnv();
    const space = await create(env);
    const res = await put(env, space, song(), 3);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toBe(SONG_NOT_FOUND);
    expect(keysOf(env, space.id)).toEqual(['meta']);
    expect(metaOf(env, space.id).spaceVersion).toBe(1);
  });

  it('同じ版をもとにした更新が同時に来ても、通るのは1つだけ（残りは 409）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    const adds = await Promise.all([put(env, space, s, 0), put(env, space, s, 0), put(env, space, s, 0)]);
    expect(adds.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const updates = await Promise.all(['A', 'B', 'C'].map((t) => put(env, space, { ...s, title: t }, 1)));
    expect(updates.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(metaOf(env, space.id).spaceVersion).toBe(3);
    expect((storageOf(env, space.id).data.get(`entry:${s.id}`) as StoredEntry).history).toHaveLength(1);
  });

  it('本文の検証: JSON でない・song なし・形の違う曲・baseVersion が正しくない は 400', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    await putOk(env, space, s, 0);
    const cases: [unknown, RegExp][] = [
      ['{not json', /JSON/],
      [{ baseVersion: 1 }, /song/],
      [{ song: { ...s, bpm: -1 }, baseVersion: 1 }, /曲のデータの形が正しくありません/],
      [{ song: { ...s, measures: [] }, baseVersion: 1 }, /曲のデータの形が正しくありません/],
      [{ song: s }, /baseVersion/],
      [{ song: s, baseVersion: '1' }, /baseVersion/],
      [{ song: s, baseVersion: -1 }, /baseVersion/],
      [{ song: s, baseVersion: 1.5 }, /baseVersion/],
      [{ song: s, baseVersion: null }, /baseVersion/],
    ];
    for (const [body, message] of cases) {
      const res = await handleSync(req('PUT', songPath(space, s.id), { token: space.token, body }), env);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await errorOf(res)).toMatch(message);
    }
    expect(metaOf(env, space.id).spaceVersion).toBe(2);
  });

  it('本文が 512KB を超えると 413。ただし合言葉の確認が先（なし 401 / 違う 404）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    const big = JSON.stringify({ song: { ...s, title: 'あ'.repeat(Math.ceil(MAX_BODY_BYTES / 3) + 10) }, baseVersion: 0 });
    const path = songPath(space, s.id);
    expect((await handleSync(req('PUT', path, { body: big }), env)).status).toBe(401);
    expect((await handleSync(req('PUT', path, { body: big, token: generateToken() }), env)).status).toBe(404);
    const tooLarge = await handleSync(req('PUT', path, { body: big, token: space.token }), env);
    expect(tooLarge.status).toBe(413);
    expect(await errorOf(tooLarge)).toMatch(/大きすぎます/);
    const declared = await handleSync(
      req('PUT', path, { body: { song: s, baseVersion: 0 }, token: space.token, headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) } }),
      env,
    );
    expect(declared.status).toBe(413);
    expect(keysOf(env, space.id)).toEqual(['meta']);
  });

  it(`1つのグループに入れられるのは ${MAX_SYNC_ENTRIES} 曲まで（ごみ箱の曲を含む）。超えると 413、更新はできる`, async () => {
    const storage = new MemoryStorage();
    const core = new SyncSpaceCore(storage, () => 1000);
    const hash = 'a'.repeat(64);
    await core.run({ op: 'init', id: 'abcdefghijkl', tokenHash: hash });
    for (let i = 0; i < MAX_SYNC_ENTRIES - 1; i++) {
      const songId = `s-${i}`;
      storage.data.set(`entry:${songId}`, { songId, version: 1, updatedAt: 1, title: '', history: [] } satisfies StoredEntry);
    }
    const body = (s: Song, baseVersion: number) => ({ text: JSON.stringify({ song: s, baseVersion }) });
    const last = song();
    expect((await core.run({ op: 'put', tokenHash: hash, songId: last.id, body: body(last, 0) })).status).toBe(200);
    await core.run({ op: 'delete', tokenHash: hash, songId: last.id, mode: 'trash' });

    const over = song();
    const res = await core.run({ op: 'put', tokenHash: hash, songId: over.id, body: body(over, 0) }).catch((e: unknown) => e);
    expect(res).toMatchObject({ status: 413, message: `同期できる曲は${MAX_SYNC_ENTRIES}曲までです（ごみ箱の曲を含む）。` });
    expect(storage.data.has(`entry:${over.id}`)).toBe(false);
    // 既にある曲の更新は上限に関係なくできる
    expect((await core.run({ op: 'put', tokenHash: hash, songId: last.id, body: body(last, 1) })).status).toBe(200);
  });
});

describe('同期: ごみ箱・戻す・同期をやめる', () => {
  it('mode=trash → deletedAt が付き（目録にも出る）、曲は読める。2回目は何もしない（版も上がらない）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song({ title: '消す曲' });
    await putOk(env, space, s, 0);
    const res = await del(env, space, s.id, 'trash');
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    expect(await res.json()).toEqual({ spaceVersion: 3 });

    const index = await getIndex(env, space);
    expect(index.entries).toEqual([{ songId: s.id, version: 1, updatedAt: expect.any(Number), title: '消す曲', deletedAt: expect.any(Number) }]);
    const deletedAt = index.entries?.[0].deletedAt;
    expect(metaOf(env, space.id).trash).toEqual({ [s.id]: deletedAt });
    const got = (await (await getSong(env, space, s.id)).json()) as SongBody;
    expect(got.deletedAt).toBe(deletedAt);
    expect(got.song.title).toBe('消す曲');

    const again = await del(env, space, s.id, 'trash');
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ spaceVersion: 3 });
    expect((await getIndex(env, space)).entries?.[0].deletedAt).toBe(deletedAt);
  });

  it('restore → deletedAt が消えて版が上がる。ごみ箱に無ければ何もしない。無い曲は 404', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    const added = await putOk(env, space, s, 0);
    const noop = await restore(env, space, s.id);
    expect(noop.status).toBe(200);
    expect(await noop.json()).toEqual({ spaceVersion: 2, songId: s.id, version: 1, updatedAt: added.updatedAt });

    await del(env, space, s.id, 'trash');
    const res = await restore(env, space, s.id);
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    expect(await res.json()).toEqual({ spaceVersion: 4, songId: s.id, version: 1, updatedAt: added.updatedAt });
    expect((await getIndex(env, space)).entries?.[0]).not.toHaveProperty('deletedAt');
    expect(metaOf(env, space.id).trash).toEqual({});

    const missing = await restore(env, space, crypto.randomUUID());
    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toBe(SONG_NOT_FOUND);
  });

  it('ごみ箱の曲を今の版をもとに更新すると、ごみ箱から戻る（消すより直すほうを優先）。baseVersion 0 は 409', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song({ title: '元' });
    await putOk(env, space, s, 0);
    await del(env, space, s.id, 'trash');

    const add = await put(env, space, s, 0);
    expect(add.status).toBe(409);
    expect(((await add.json()) as SongBody).deletedAt).toEqual(expect.any(Number));

    const stale = await put(env, space, s, 5);
    expect(stale.status).toBe(409);

    const edited = await putOk(env, space, { ...s, title: '直した' }, 1);
    expect(edited).toMatchObject({ spaceVersion: 4, version: 2 });
    const entry = (await getIndex(env, space)).entries?.[0];
    expect(entry).toEqual({ songId: s.id, version: 2, updatedAt: edited.updatedAt, title: '直した' });
    expect(metaOf(env, space.id).trash).toEqual({});
  });

  it('mode=unlink → 目録・曲・以前の版をすべて消す。以後は 404、baseVersion 0 なら足し直せる', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    const keep = song({ title: '残す曲' });
    await putOk(env, space, s, 0);
    await putOk(env, space, { ...s, title: '2' }, 1);
    await putOk(env, space, { ...s, title: '3' }, 2);
    await putOk(env, space, keep, 0);
    await del(env, space, s.id, 'trash');

    const res = await del(env, space, s.id, 'unlink');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ spaceVersion: 7 });
    expect(keysOf(env, space.id)).toEqual([`entry:${keep.id}`, 'meta', `song:${keep.id}`]);
    expect(metaOf(env, space.id).trash).toEqual({});
    expect((await getIndex(env, space)).entries?.map((e) => e.title)).toEqual(['残す曲']);

    expect((await getSong(env, space, s.id)).status).toBe(404);
    expect((await put(env, space, s, 3)).status).toBe(404);
    expect((await del(env, space, s.id, 'unlink')).status).toBe(404);
    expect((await del(env, space, s.id, 'trash')).status).toBe(404);
    expect((await restore(env, space, s.id)).status).toBe(404);
    expect((await putOk(env, space, s, 0)).version).toBe(1);
  });

  it('mode が無い・違うときは 400（何も変えない）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    await putOk(env, space, s, 0);
    for (const mode of [null, '', 'purge', 'TRASH']) {
      const res = await del(env, space, s.id, mode);
      expect(res.status, String(mode)).toBe(400);
      expect(await errorOf(res)).toMatch(/mode/);
    }
    expect(metaOf(env, space.id).spaceVersion).toBe(2);
    expect(keysOf(env, space.id)).toHaveLength(3);
  });
});

describe('同期: ごみ箱の自動削除（30日）', () => {
  async function setup() {
    const storage = new MemoryStorage();
    let now = 1_000_000;
    const events: SyncEvent[] = [];
    const core = new SyncSpaceCore(storage, () => now, (e) => events.push(e));
    const hash = 'a'.repeat(64);
    await core.run({ op: 'init', id: 'abcdefghijkl', tokenHash: hash });
    const add = async (s: Song) => {
      await core.run({ op: 'put', tokenHash: hash, songId: s.id, body: { text: JSON.stringify({ song: s, baseVersion: 0 }) } });
      await core.run({ op: 'put', tokenHash: hash, songId: s.id, body: { text: JSON.stringify({ song: s, baseVersion: 1 }) } });
    };
    return {
      storage,
      core,
      hash,
      events,
      add,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it('30日たったごみ箱の曲は、次の指示（軽い確認でも）のときに曲・以前の版ごと消し、版を1つだけ上げて知らせる', async () => {
    const { storage, core, hash, events, add, advance } = await setup();
    const old1 = song({ title: '古い1' });
    const old2 = song({ title: '古い2' });
    const recent = song({ title: '最近' });
    const alive = song({ title: '同期中' });
    for (const s of [old1, old2, recent, alive]) await add(s);
    await core.run({ op: 'delete', tokenHash: hash, songId: old1.id, mode: 'trash' });
    await core.run({ op: 'delete', tokenHash: hash, songId: old2.id, mode: 'trash' });
    advance(10 * DAY);
    await core.run({ op: 'delete', tokenHash: hash, songId: recent.id, mode: 'trash' });
    const version = (await core.run({ op: 'index', tokenHash: hash, since: null })).body as { spaceVersion: number };

    advance(TRASH_RETENTION_MS - 10 * DAY - 1);
    // まだ30日たっていない
    expect(await core.run({ op: 'index', tokenHash: hash, since: version.spaceVersion })).toEqual({
      status: 200,
      body: { spaceVersion: version.spaceVersion },
    });

    advance(1);
    events.length = 0;
    storage.reads.length = 0;
    const res = await core.run({ op: 'index', tokenHash: hash, since: version.spaceVersion });
    expect(res.body).toEqual({
      spaceVersion: version.spaceVersion + 1,
      entries: expect.arrayContaining([expect.objectContaining({ title: '最近' }), expect.objectContaining({ title: '同期中' })]),
    });
    expect((res.body as { entries: SyncEntry[] }).entries).toHaveLength(2);
    expect(events).toEqual([{ type: 'changed', spaceVersion: version.spaceVersion + 1 }]);
    for (const s of [old1, old2]) {
      expect([...storage.data.keys()].filter((k) => k.includes(s.id))).toEqual([]);
    }
    expect((storage.data.get('meta') as SyncMeta).trash).toEqual({ [recent.id]: expect.any(Number) });
    expect([...storage.data.keys()].filter((k) => k.includes(recent.id)).sort()).toEqual([
      `entry:${recent.id}`,
      `hist:${recent.id}:1`,
      `song:${recent.id}`,
    ]);

    // もう一度来ても何もしない
    events.length = 0;
    await core.run({ op: 'index', tokenHash: hash, since: version.spaceVersion + 1 });
    expect(events).toEqual([]);
  });

  it('ごみ箱から戻した曲・直した曲は消さない。合言葉が違う指示では消さない', async () => {
    const { storage, core, hash, add, advance } = await setup();
    const restored = song();
    const edited = song();
    const trashed = song();
    for (const s of [restored, edited, trashed]) {
      await add(s);
      await core.run({ op: 'delete', tokenHash: hash, songId: s.id, mode: 'trash' });
    }
    await core.run({ op: 'restore', tokenHash: hash, songId: restored.id });
    await core.run({ op: 'put', tokenHash: hash, songId: edited.id, body: { text: JSON.stringify({ song: edited, baseVersion: 2 }) } });
    advance(TRASH_RETENTION_MS + DAY);

    await expect(core.run({ op: 'index', tokenHash: 'b'.repeat(64), since: null })).rejects.toMatchObject({ status: 404 });
    expect(storage.data.has(`entry:${trashed.id}`)).toBe(true);

    await core.run({ op: 'check', tokenHash: hash });
    expect(storage.data.has(`entry:${trashed.id}`)).toBe(false);
    expect(storage.data.has(`entry:${restored.id}`)).toBe(true);
    expect(storage.data.has(`entry:${edited.id}`)).toBe(true);
    expect((storage.data.get('meta') as SyncMeta).trash).toEqual({});
  });

  it('多くの曲を一度に消すときも、1回の delete は 128 キーまでに分ける', async () => {
    const { storage, core, hash, advance } = await setup();
    const trash: Record<string, number> = {};
    for (let i = 0; i < 100; i++) {
      const songId = `s-${i}`;
      const history = [1, 2, 3].map((version) => ({ version, savedAt: 1 }));
      storage.data.set(`entry:${songId}`, { songId, version: 4, updatedAt: 1, title: '', deletedAt: 1, history } satisfies StoredEntry);
      storage.data.set(`song:${songId}`, {});
      for (const h of history) storage.data.set(`hist:${songId}:${h.version}`, {});
      trash[songId] = 1;
    }
    storage.data.set('meta', { ...(storage.data.get('meta') as SyncMeta), trash });
    advance(TRASH_RETENTION_MS);
    await core.run({ op: 'check', tokenHash: hash });
    expect([...storage.data.keys()]).toEqual(['meta']);
  });
});

describe('同期: 経路・メソッド・Origin・回数制限', () => {
  it('対応していないメソッドは 405（Allow 付き）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const songId = crypto.randomUUID();
    const cases: [string, string, string][] = [
      ['GET', '/api/sync', 'POST'],
      ['PUT', '/api/sync', 'POST'],
      ['POST', `/api/sync/${space.id}`, 'GET'],
      ['DELETE', `/api/sync/${space.id}`, 'GET'],
      ['POST', songPath(space, songId), 'GET, PUT, DELETE'],
      ['PATCH', songPath(space, songId), 'GET, PUT, DELETE'],
      ['HEAD', songPath(space, songId), 'GET, PUT, DELETE'],
      ['GET', songPath(space, songId, '/restore'), 'POST'],
      ['PUT', songPath(space, songId, '/restore'), 'POST'],
      ['POST', `/api/sync/${space.id}/ws`, 'GET'],
    ];
    for (const [method, path, allow] of cases) {
      const res = await handleSync(req(method, path, { token: space.token }), env);
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.get('Allow')).toBe(allow);
      if (method !== 'HEAD') expect(await errorOf(res)).toMatch(/メソッド/);
    }
    expect(metaOf(env, space.id).spaceVersion).toBe(1);
  });

  it('知らない /api/sync の経路は 404 JSON', async () => {
    const env = makeEnv();
    const id = generateShareId();
    const token = generateToken();
    for (const path of [
      '/api/sync/',
      `/api/sync/${id}/`,
      `/api/sync/${id}/songs`,
      `/api/sync/${id}/songs/`,
      `/api/sync/${id}/songs/abc/`,
      `/api/sync/${id}/songs/abc/restore/x`,
      `/api/sync/${id}/extra`,
    ]) {
      const res = await handleSync(req('GET', path, { token }), env);
      expect(res.status, path).toBe(404);
      expectCommonHeaders(res);
      expect(await errorOf(res)).toBe('そのAPIはありません。');
    }
    expect(env.SYNC.calls).toBe(0);
  });

  it('別のサイト（Origin が違う）からの書き込みは 403。読み取り・同じ Origin・Origin なしは通す', async () => {
    const env = makeEnv();
    const evil = { Origin: 'https://evil.example' };
    for (const origin of [evil, { Origin: 'null' }]) {
      const res = await handleSync(req('POST', '/api/sync', { headers: origin }), env);
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toMatch(/別のサイト/);
    }
    expect(env.SYNC.calls).toBe(0);
    const same = await handleSync(req('POST', '/api/sync', { headers: { Origin: ORIGIN } }), env);
    expect(same.status).toBe(201);
    const space = (await same.json()) as Created;
    const s = song();
    await putOk(env, space, s, 0);

    const writes = [
      req('PUT', songPath(space, s.id), { token: space.token, body: { song: s, baseVersion: 1 }, headers: evil }),
      req('DELETE', songPath(space, s.id, '?mode=trash'), { token: space.token, headers: evil }),
      req('DELETE', songPath(space, s.id, '?mode=unlink'), { token: space.token, headers: evil }),
      req('POST', songPath(space, s.id, '/restore'), { token: space.token, headers: evil }),
    ];
    for (const r of writes) {
      const res = await handleSync(r, env);
      expect(res.status, r.method).toBe(403);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
    expect(metaOf(env, space.id).spaceVersion).toBe(2);

    expect((await handleSync(req('GET', `/api/sync/${space.id}`, { token: space.token, headers: evil }), env)).status).toBe(200);
    expect((await handleSync(req('GET', songPath(space, s.id), { token: space.token, headers: evil }), env)).status).toBe(200);
    const ok = await handleSync(
      req('PUT', songPath(space, s.id), { token: space.token, body: { song: s, baseVersion: 1 }, headers: { Origin: ORIGIN } }),
      env,
    );
    expect(ok.status).toBe(200);
  });

  it('書き込み（作成・更新・ごみ箱・同期をやめる・戻す）だけ IP ごとに回数制限（SYNC_LIMITER）。超えたら 429', async () => {
    const ip = { 'CF-Connecting-IP': '203.0.113.7' };
    const counting = new FakeLimiter(true);
    const env = makeEnv(counting);
    const space = await create(env);
    const s = song();
    await handleSync(req('GET', `/api/sync/${space.id}`, { token: space.token }), env);
    await handleSync(req('GET', `/api/sync/${space.id}?since=1`, { token: space.token }), env);
    await handleSync(req('GET', songPath(space, s.id), { token: space.token }), env);
    await handleSync(req('GET', `/api/sync/${space.id}/ws`, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `tabsync, ${space.token}` } }), env);
    expect(counting.keys).toEqual(['unknown']); // POST /api/sync の1回だけ
    await handleSync(req('PUT', songPath(space, s.id), { token: space.token, body: { song: s, baseVersion: 0 }, headers: ip }), env);
    await handleSync(req('DELETE', songPath(space, s.id, '?mode=trash'), { token: space.token, headers: ip }), env);
    await handleSync(req('POST', songPath(space, s.id, '/restore'), { token: space.token, headers: ip }), env);
    expect(counting.keys).toEqual(['unknown', ...Array(3).fill('203.0.113.7')]);

    const blocked = new FakeLimiter(false);
    const env2: TestEnv = { SYNC: env.SYNC, SYNC_LIMITER: blocked };
    const calls = env.SYNC.calls;
    const writes = [
      req('POST', '/api/sync', { headers: ip }),
      req('PUT', songPath(space, s.id), { token: space.token, body: { song: s, baseVersion: 1 }, headers: ip }),
      req('DELETE', songPath(space, s.id, '?mode=unlink'), { token: space.token, headers: ip }),
      req('POST', songPath(space, s.id, '/restore'), { token: space.token, headers: ip }),
      // 合言葉が無くても、回数制限が先
      req('PUT', songPath(space, s.id), { body: { song: s, baseVersion: 1 }, headers: ip }),
    ];
    for (const r of writes) {
      const res = await handleSync(r, env2);
      expect(res.status, r.method).toBe(429);
      expect(res.headers.get('Retry-After')).toBe('60');
      expect(await errorOf(res)).toMatch(/少し待って/);
    }
    expect(blocked.keys).toEqual(Array(5).fill('203.0.113.7'));
    expect(env.SYNC.calls).toBe(calls); // Durable Object まで届かない
    expect(metaOf(env, space.id).spaceVersion).toBe(4);
    // 読み取りは制限しない
    expect((await handleSync(req('GET', `/api/sync/${space.id}`, { token: space.token }), env2)).status).toBe(200);
  });

  it('Durable Object・ストレージが失敗したら 500 JSON（中身は出さない）。次の指示は処理できる', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const down: SyncEnv = {
        SYNC: {
          idFromName: (name) => ({ toString: () => name }),
          get: () => ({ fetch: () => Promise.reject(new Error('object down')) }),
        },
      };
      const res = await handleSync(req('GET', `/api/sync/${generateShareId()}`, { token: generateToken() }), down);
      expect(res.status).toBe(500);
      expectCommonHeaders(res);
      expect(await errorOf(res)).not.toContain('object down');

      const env = makeEnv();
      const space = await create(env);
      storageOf(env, space.id).failing = true;
      const failed = await handleSync(req('GET', `/api/sync/${space.id}`, { token: space.token }), env);
      expect(failed.status).toBe(500);
      expect(await errorOf(failed)).not.toContain('storage down');
      storageOf(env, space.id).failing = false;
      expect((await getIndex(env, space)).spaceVersion).toBe(1);
    } finally {
      console.error = original;
    }
  });

  it('SyncSpace.fetch: JSON でない指示は 400 JSON。同じ id への2回目の作成は 409（中身は変わらない）', async () => {
    const storage = new MemoryStorage();
    const object = new SyncSpace({ storage }, {});
    const res = await object.fetch(new Request('https://sync-space.internal/', { method: 'POST', body: 'nope' }));
    expect(res.status).toBe(400);
    expectCommonHeaders(res);

    const core = new SyncSpaceCore(storage, () => 1000);
    expect(await core.run({ op: 'init', id: 'abcdefghijkl', tokenHash: 'a'.repeat(64) })).toEqual({ status: 201, body: { spaceVersion: 1 } });
    const before = structuredClone([...storage.data]);
    expect((await core.run({ op: 'init', id: 'abcdefghijkl', tokenHash: 'b'.repeat(64) })).status).toBe(409);
    expect([...storage.data]).toEqual(before);
  });

  it('時計が戻っても曲の更新日時は前の版より前にならない', async () => {
    const storage = new MemoryStorage();
    let now = 5000;
    const core = new SyncSpaceCore(storage, () => now);
    const hash = 'a'.repeat(64);
    await core.run({ op: 'init', id: 'abcdefghijkl', tokenHash: hash });
    const s = song();
    await core.run({ op: 'put', tokenHash: hash, songId: s.id, body: { text: JSON.stringify({ song: s, baseVersion: 0 }) } });
    now = 4000;
    const res = await core.run({ op: 'put', tokenHash: hash, songId: s.id, body: { text: JSON.stringify({ song: s, baseVersion: 1 }) } });
    expect(res.body).toMatchObject({ version: 2, updatedAt: 5000 });
  });
});

describe('Worker の入口', () => {
  it('/api/sync は同期、/api/live は連動共有、それ以外の /api は共有、ほかは静的ファイル', async () => {
    const seen: string[] = [];
    const kv = new Map<string, string>();
    const shares: ShareStore = {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    };
    const env = {
      ...makeEnv(),
      SHARES: shares,
      SHARE_LIMITER: new FakeLimiter(false),
      LIVE: {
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
    const created = await worker.fetch(req('POST', '/api/sync'), env, {});
    expect(created.status).toBe(201); // SHARE_LIMITER（拒否）は使わない
    const space = (await created.json()) as Created;
    const got = await worker.fetch(req('GET', `/api/sync/${space.id}`, { token: space.token }), env, {});
    expect(await got.json()).toEqual({ spaceVersion: 1, entries: [] });
    const notSync = await worker.fetch(req('GET', '/api/syncs'), env, {});
    expect(notSync.status).toBe(404);
    expect(env.SYNC.calls).toBe(2);
    const asset = await worker.fetch(req('GET', '/sync'), env, {});
    expect(await asset.text()).toBe('asset');
    expect(seen).toEqual(['/sync']);
  });

  it('isSyncPath', () => {
    expect(isSyncPath('/api/sync')).toBe(true);
    expect(isSyncPath('/api/sync/abc')).toBe(true);
    expect(isSyncPath('/api/syncs')).toBe(false);
    expect(isSyncPath('/sync')).toBe(false);
  });
});

describe('即時反映（WebSocket）', () => {
  const events = (s: FakeSocket) => s.sent.map((t) => JSON.parse(t) as SyncEvent);

  function wsReq(id: string, protocol: string | null, extra: Record<string, string> = {}): Request {
    const headers: Record<string, string> = { Upgrade: 'websocket', ...extra };
    if (protocol !== null) headers['Sec-WebSocket-Protocol'] = protocol;
    return req('GET', `/api/sync/${id}/ws`, { headers });
  }

  it('目録が変わるたび（追加・更新・ごみ箱・戻す・同期をやめる）に、つないでいる端末すべてに新しい版を知らせる', async () => {
    const env = makeEnv(undefined, true);
    const space = await create(env);
    const { sockets } = env.SYNC.entry(space.id);
    sockets.push(new FakeSocket(), new FakeSocket());
    const s = song();
    await putOk(env, space, s, 0); // 2
    await putOk(env, space, s, 1); // 3
    await del(env, space, s.id, 'trash'); // 4
    await restore(env, space, s.id); // 5
    await del(env, space, s.id, 'unlink'); // 6
    for (const socket of sockets) {
      expect(events(socket)).toEqual([2, 3, 4, 5, 6].map((spaceVersion) => ({ type: 'changed', spaceVersion })));
    }
  });

  it('変わらなかったとき（409・404・400・2回目のごみ箱・ごみ箱に無い曲を戻す・読み取り）は知らせない', async () => {
    const env = makeEnv(undefined, true);
    const space = await create(env);
    const { sockets } = env.SYNC.entry(space.id);
    sockets.push(new FakeSocket());
    const s = song();
    await putOk(env, space, s, 0);
    sockets[0].sent.length = 0;
    expect((await put(env, space, s, 0)).status).toBe(409);
    expect((await put(env, space, s, 7)).status).toBe(409);
    expect((await put(env, space, song(), 3)).status).toBe(404);
    expect((await del(env, space, s.id, 'bad')).status).toBe(400);
    expect((await restore(env, space, s.id)).status).toBe(200);
    await getIndex(env, space);
    await getSong(env, space, s.id);
    expect((await del(env, space, s.id, 'trash')).status).toBe(200);
    expect((await del(env, space, s.id, 'trash')).status).toBe(200);
    expect(events(sockets[0])).toEqual([{ type: 'changed', spaceVersion: 3 }]);
  });

  it('WebSocket でない GET は 426、別のサイトからは 403、POST は 405', async () => {
    const env = makeEnv();
    const space = await create(env);
    const plain = await handleSync(req('GET', `/api/sync/${space.id}/ws`, { token: space.token }), env);
    expect(plain.status).toBe(426);
    expect(plain.headers.get('Upgrade')).toBe('websocket');
    const evil = await handleSync(wsReq(space.id, `tabsync, ${space.token}`, { Origin: 'https://evil.example' }), env);
    expect(evil.status).toBe(403);
    expect((await handleSync(req('POST', `/api/sync/${space.id}/ws`), env)).status).toBe(405);
  });

  it('合言葉は Sec-WebSocket-Protocol: tabsync, <token>。無ければ 401、違う・グループなし・形の違う id は 404', async () => {
    const env = makeEnv();
    const space = await create(env);
    for (const protocol of [null, '', 'tabsync', space.token, `other, ${space.token}`]) {
      const res = await handleSync(wsReq(space.id, protocol), env);
      expect(res.status, String(protocol)).toBe(401);
      expect(await errorOf(res)).toMatch(/合言葉.*ありません/);
    }
    // Authorization では WebSocket はつながない
    expect((await handleSync(wsReq(space.id, null, { Authorization: `Bearer ${space.token}` }), env)).status).toBe(401);

    for (const [id, protocol] of [
      [space.id, `tabsync, ${generateToken()}`],
      [space.id, 'tabsync, abc'],
      [generateShareId(), `tabsync, ${space.token}`],
      ['bad$id', `tabsync, ${space.token}`],
    ]) {
      const res = await handleSync(wsReq(id, protocol), env);
      expect(res.status, `${id} ${protocol}`).toBe(404);
      expect(await errorOf(res)).toBe(SPACE_NOT_FOUND);
    }
    // 外から合言葉のハッシュのヘッダーを付けても使われない
    const forged = await handleSync(
      wsReq(space.id, `tabsync, ${generateToken()}`, { [TOKEN_HASH_HEADER]: metaOf(env, space.id).tokenHash }),
      env,
    );
    expect(forged.status).toBe(404);
  });

  it('Durable Object には合言葉そのものではなくハッシュを渡す。WebSocket の無い環境は 501', async () => {
    const env = makeEnv();
    const space = await create(env);
    const res = await handleSync(wsReq(space.id, `tabsync, ${space.token}`, { [TOKEN_HASH_HEADER]: 'forged' }), env);
    expect(res.status).toBe(501); // テストの偽物には WebSocket が無い
    const forwarded = env.SYNC.requests.at(-1);
    expect(forwarded?.headers.get(TOKEN_HASH_HEADER)).toBe(await sha256Hex(space.token));
    expect(forwarded?.headers.get('Sec-WebSocket-Protocol')).toBe('tabsync');
    expect(forwarded?.headers.get('Upgrade')).toBe('websocket');
    expect([...(forwarded?.headers.entries() ?? [])].join()).not.toContain(space.token);
  });

  it(`同時につなげるのは ${MAX_SYNC_SOCKETS} まで（超えると 503）`, async () => {
    const env = makeEnv(undefined, true);
    const space = await create(env);
    const { sockets } = env.SYNC.entry(space.id);
    for (let i = 0; i < MAX_SYNC_SOCKETS; i++) sockets.push(new FakeSocket());
    const res = await handleSync(wsReq(space.id, `tabsync, ${space.token}`), env);
    expect(res.status).toBe(503);
    expect(await errorOf(res)).toMatch(/多すぎます/);
  });

  it('自動応答の無い環境では "ping" に "pong" を返す', () => {
    const object = new SyncSpace({ storage: new MemoryStorage() }, {});
    const socket = new FakeSocket();
    object.webSocketMessage(socket as unknown as WebSocket, 'ping');
    object.webSocketMessage(socket as unknown as WebSocket, 'hello');
    expect(socket.sent).toEqual(['pong']);
  });

  it('websocketToken: tabsync と合言葉を取り出す', () => {
    const t = generateToken();
    const of = (p: string) => websocketToken(new Request(ORIGIN, { headers: { 'Sec-WebSocket-Protocol': p } }));
    expect(of(`tabsync, ${t}`)).toBe(t);
    expect(of(`${t},tabsync`)).toBe(t);
    expect(of(` tabsync ,  ${t} `)).toBe(t);
    expect(of('tabsync')).toBeNull();
    expect(of(t)).toBeNull();
    expect(websocketToken(new Request(ORIGIN))).toBeNull();
  });
});

describe('同期: 以前の版', () => {
  it('上書きされた版を新しい順に一覧でき、中身を読める（最大5つ）', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    await putOk(env, space, { ...s, title: 'v1' }, 0);
    for (let v = 1; v <= 6; v++) await putOk(env, space, { ...s, title: `v${v + 1}` }, v);
    const list = await handleSync(req('GET', songPath(space, s.id, '/history'), { token: space.token }), env);
    expect(list.status).toBe(200);
    const { items } = (await list.json()) as { items: { version: number; savedAt: number }[] };
    expect(items.map((i) => i.version)).toEqual([6, 5, 4, 3, 2]);
    const one = await handleSync(req('GET', songPath(space, s.id, '/history/4'), { token: space.token }), env);
    expect(one.status).toBe(200);
    const body = (await one.json()) as { version: number; song: Song };
    expect(body.version).toBe(4);
    expect(body.song.title).toBe('v4');
    expect(body.song.id).toBe(s.id);
  });

  it('残っていない版・形の違う版は 404、合言葉なしは 401、違う合言葉は 404、GET 以外は 405', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    await putOk(env, space, s, 0);
    await putOk(env, space, { ...s, title: '2' }, 1);
    const get = (path: string, token?: string) => handleSync(req('GET', songPath(space, s.id, path), { token }), env);
    expect((await get('/history/9', space.token)).status).toBe(404);
    expect((await get('/history/abc', space.token)).status).toBe(404);
    expect((await get('/history')).status).toBe(401);
    expect((await get('/history', 'x'.repeat(43))).status).toBe(404);
    expect((await handleSync(req('POST', songPath(space, s.id, '/history'), { token: space.token }), env)).status).toBe(405);
    const unknown = await handleSync(req('GET', songPath(space, 'no-such-song', '/history'), { token: space.token }), env);
    expect(unknown.status).toBe(404);
  });

  it('まだ上書きされていない曲は空の一覧', async () => {
    const env = makeEnv();
    const space = await create(env);
    const s = song();
    await putOk(env, space, s, 0);
    const res = await handleSync(req('GET', songPath(space, s.id, '/history'), { token: space.token }), env);
    expect(await res.json()).toEqual({ items: [] });
  });
});
