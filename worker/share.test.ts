import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA } from '../src/model/migrate';
import { createSong } from '../src/model/song';
import type { Song } from '../src/model/types';
import worker from './index';
import {
  type ApiEnv,
  type ShareLimiter,
  type ShareRecord,
  type ShareStore,
  generateShareId,
  generateToken,
  handleApi,
  MAX_BODY_BYTES,
  MAX_MEASURES,
  sha256Hex,
  timingSafeEqual,
} from './share';

const ORIGIN = 'https://tab-sync.example.workers.dev';

/** メモリ上の偽 KV */
class FakeKV implements ShareStore {
  readonly data = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.data.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.data.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}

/** 呼ばれた key を記録する偽の回数制限 */
class FakeLimiter implements ShareLimiter {
  readonly keys: string[] = [];
  constructor(private readonly allow: boolean) {}
  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    this.keys.push(key);
    return { success: this.allow };
  }
}

function makeEnv(limiter?: ShareLimiter): ApiEnv & { SHARES: FakeKV } {
  return { SHARES: new FakeKV(), SHARE_LIMITER: limiter };
}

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

async function create(env: ApiEnv, s: Song = song()): Promise<{ id: string; token: string; url: string }> {
  const res = await handleApi(req('POST', '/api/shares', { body: { song: s } }), env);
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; token: string; url: string };
}

function stored(env: { SHARES: FakeKV }, id: string): ShareRecord {
  const text = env.SHARES.data.get(`share:${id}`);
  if (text === undefined) throw new Error('not stored');
  return JSON.parse(text) as ShareRecord;
}

async function errorOf(res: Response): Promise<string> {
  const body = (await res.json()) as { error?: unknown };
  expect(typeof body.error).toBe('string');
  return body.error as string;
}

function expectCommonHeaders(res: Response): void {
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
}

describe('共有API: 作成と取得', () => {
  it('作成 → 取得: 曲の id は共有の id に置き換わり、token は返さない・保存しない', async () => {
    const env = makeEnv();
    const original = song();
    const res = await handleApi(req('POST', '/api/shares', { body: { song: original } }), env);
    expect(res.status).toBe(201);
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expectCommonHeaders(res);
    const created = (await res.json()) as { id: string; token: string; url: string };
    expect(created.id).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);
    expect(created.url).toBe(`${ORIGIN}/s/${created.id}`);

    // KV には token そのものではなく SHA-256 だけを保存する
    const raw = env.SHARES.data.get(`share:${created.id}`)!;
    expect(raw).not.toContain(created.token);
    expect(raw).not.toContain(original.id);
    const rec = stored(env, created.id);
    expect(rec.tokenHash).toBe(await sha256Hex(created.token));
    expect(rec.song.id).toBe(created.id);
    expect(rec.createdAt).toBe(rec.updatedAt);

    const got = await handleApi(req('GET', `/api/shares/${created.id}`), env);
    expect(got.status).toBe(200);
    expectCommonHeaders(got);
    const text = await got.text();
    expect(text).not.toContain(created.token);
    expect(text).not.toContain(rec.tokenHash);
    expect(text).not.toContain(original.id);
    const body = JSON.parse(text) as Record<string, unknown> & { song: Song };
    expect(Object.keys(body).sort()).toEqual(['createdAt', 'id', 'song', 'updatedAt']);
    expect(body.id).toBe(created.id);
    expect(body.song.id).toBe(created.id);
    expect(body.song.title).toBe('テストの曲');
    expect(body.song.measures.map((m) => m.id)).toEqual(original.measures.map((m) => m.id));
    expect(body.createdAt).toBe(rec.createdAt);
  });

  it('作成ごとに別の id と token になる', async () => {
    const env = makeEnv();
    const a = await create(env);
    const b = await create(env);
    expect(a.id).not.toBe(b.id);
    expect(a.token).not.toBe(b.token);
    expect(env.SHARES.data.size).toBe(2);
  });

  it('存在しない id・形の違う id は 404', async () => {
    const env = makeEnv();
    const missing = await handleApi(req('GET', `/api/shares/${generateShareId()}`), env);
    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toMatch(/見つかりません/);
    expect((await handleApi(req('GET', '/api/shares/short'), env)).status).toBe(404);
    expect((await handleApi(req('GET', '/api/shares/abc$def!ghi%'), env)).status).toBe(404);
  });
});

describe('共有API: 検証', () => {
  it('形の正しくない曲は 400（日本語のメッセージ）', async () => {
    const env = makeEnv();
    const bad = { ...song(), timeSig: '5/4' };
    const res = await handleApi(req('POST', '/api/shares', { body: { song: bad } }), env);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatch(/曲のデータの形が正しくありません.*timeSig/);
    expect(env.SHARES.data.size).toBe(0);
  });

  it('小節が0個の曲・song が無い本文・JSON でない本文は 400', async () => {
    const env = makeEnv();
    const empty = await handleApi(req('POST', '/api/shares', { body: { song: { ...song(), measures: [] } } }), env);
    expect(empty.status).toBe(400);
    const noSong = await handleApi(req('POST', '/api/shares', { body: { title: 'x' } }), env);
    expect(noSong.status).toBe(400);
    expect(await errorOf(noSong)).toMatch(/song/);
    const notJson = await handleApi(req('POST', '/api/shares', { body: '{not json' }), env);
    expect(notJson.status).toBe(400);
    expect(await errorOf(notJson)).toMatch(/JSON/);
    const noBody = await handleApi(req('POST', '/api/shares'), env);
    expect(noBody.status).toBe(400);
    expect(env.SHARES.data.size).toBe(0);
  });

  it(`小節が ${MAX_MEASURES} を超える曲は 400、ちょうどなら作れる`, async () => {
    const env = makeEnv();
    const over = await handleApi(
      req('POST', '/api/shares', { body: { song: song({}, MAX_MEASURES + 1) } }),
      env,
    );
    expect(over.status).toBe(400);
    expect(await errorOf(over)).toMatch(/小節が多すぎます/);
    await create(env, song({}, MAX_MEASURES));
  });

  it('本文が 512KB を超えると 413（実際の長さで判定。日本語はバイト数で数える）', async () => {
    const env = makeEnv();
    const big = { song: song({ title: 'あ'.repeat(Math.ceil(MAX_BODY_BYTES / 3) + 10) }) };
    const text = JSON.stringify(big);
    expect(text.length).toBeLessThan(MAX_BODY_BYTES); // 文字数では上限未満でも、バイト数で超える
    const res = await handleApi(req('POST', '/api/shares', { body: text }), env);
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toMatch(/大きすぎます/);
    expect(env.SHARES.data.size).toBe(0);
  });

  it('Content-Length が上限を超えていれば、本文を読まずに 413', async () => {
    const env = makeEnv();
    const r = req('POST', '/api/shares', {
      body: { song: song() },
      headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
    });
    const res = await handleApi(r, env);
    expect(res.status).toBe(413);
    expect(env.SHARES.data.size).toBe(0);
  });

  it('正規化と形式の更新を通してから保存する（v1 の曲は v2 になり、同期ポイントのテンポは小節へ移る）', async () => {
    const env = makeEnv();
    const base = song({ bpm: 120 }, 6);
    const ids = base.measures.map((m) => m.id);
    const v1 = {
      ...base,
      schemaVersion: 1,
      syncPoints: [
        { measureId: ids[0], timeSec: 0 },
        { measureId: ids[2], timeSec: 4, bpm: 90 },
      ],
      // 空のコード名は正規化で消える
      measures: base.measures.map((m, i) => (i === 1 ? { ...m, chords: [{ tick: 0, name: '  ' }] } : m)),
    };
    const { id } = await create(env, v1 as Song);
    const rec = stored(env, id);
    expect(rec.song.schemaVersion).toBe(CURRENT_SCHEMA);
    expect(rec.song.schemaVersion).toBe(2);
    expect(rec.song.syncPoints.every((p) => !('bpm' in p))).toBe(true);
    expect(rec.song.measures[2].bpm).toBe(90);
    expect(rec.song.measures[1].chords).toEqual([]);
  });

  it('このアプリより新しい形式の曲は 400', async () => {
    const env = makeEnv();
    const future = { ...song(), schemaVersion: CURRENT_SCHEMA + 1 };
    const res = await handleApi(req('POST', '/api/shares', { body: { song: future } }), env);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatch(/新しいバージョン/);
  });

  it('スキーマに無い余計な項目は保存しない', async () => {
    const env = makeEnv();
    const { id } = await create(env, { ...song(), secret: 'x'.repeat(10) } as Song);
    expect('secret' in stored(env, id).song).toBe(false);
  });
});

describe('共有API: 更新', () => {
  it('正しい token なら内容を更新できる（id・作成日時はそのまま）', async () => {
    const env = makeEnv();
    const s = song();
    const { id, token } = await create(env, s);
    const before = stored(env, id);
    const res = await handleApi(
      req('PUT', `/api/shares/${id}`, { token, body: { song: { ...s, title: '新しい題名' } } }),
      env,
    );
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    const body = (await res.json()) as { id: string; url: string; updatedAt: number };
    expect(body).toEqual({ id, url: `${ORIGIN}/s/${id}`, updatedAt: expect.any(Number) });
    const after = stored(env, id);
    expect(after.song.title).toBe('新しい題名');
    expect(after.song.id).toBe(id);
    expect(after.createdAt).toBe(before.createdAt);
    expect(after.updatedAt).toBe(body.updatedAt);
    expect(after.updatedAt).toBeGreaterThanOrEqual(before.updatedAt);
    expect(after.tokenHash).toBe(before.tokenHash);
  });

  it('token が無ければ 401、違えば 403（内容は変わらない）', async () => {
    const env = makeEnv();
    const s = song();
    const { id, token } = await create(env, s);
    const update = { song: { ...s, title: '書き換え' } };

    const missing = await handleApi(req('PUT', `/api/shares/${id}`, { body: update }), env);
    expect(missing.status).toBe(401);
    expect(missing.headers.get('WWW-Authenticate')).toBe('Bearer');
    expect(await errorOf(missing)).toMatch(/トークン/);

    const wrong = await handleApi(req('PUT', `/api/shares/${id}`, { token: generateToken(), body: update }), env);
    expect(wrong.status).toBe(403);

    const malformed = await handleApi(req('PUT', `/api/shares/${id}`, { token: 'abc', body: update }), env);
    expect(malformed.status).toBe(403);

    // 別の共有の token では更新できない
    const other = await create(env);
    const otherToken = await handleApi(req('PUT', `/api/shares/${id}`, { token: other.token, body: update }), env);
    expect(otherToken.status).toBe(403);

    expect(stored(env, id).song.title).toBe('テストの曲');
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it('無い共有の更新は 404、正しい token でも形の正しくない曲は 400', async () => {
    const env = makeEnv();
    const s = song();
    const missing = await handleApi(
      req('PUT', `/api/shares/${generateShareId()}`, { token: generateToken(), body: { song: s } }),
      env,
    );
    expect(missing.status).toBe(404);

    const { id, token } = await create(env, s);
    const bad = await handleApi(
      req('PUT', `/api/shares/${id}`, { token, body: { song: { ...s, bpm: -1 } } }),
      env,
    );
    expect(bad.status).toBe(400);
    expect(stored(env, id).song.bpm).toBe(s.bpm);
  });
});

describe('共有API: 削除', () => {
  it('正しい token で削除すると 204、その後の取得・削除は 404', async () => {
    const env = makeEnv();
    const { id, token } = await create(env);

    const noToken = await handleApi(req('DELETE', `/api/shares/${id}`), env);
    expect(noToken.status).toBe(401);
    const wrong = await handleApi(req('DELETE', `/api/shares/${id}`, { token: generateToken() }), env);
    expect(wrong.status).toBe(403);
    expect(env.SHARES.data.has(`share:${id}`)).toBe(true);

    const res = await handleApi(req('DELETE', `/api/shares/${id}`, { token }), env);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(env.SHARES.data.size).toBe(0);

    const got = await handleApi(req('GET', `/api/shares/${id}`), env);
    expect(got.status).toBe(404);
    expect(await errorOf(got)).toMatch(/見つかりません/);
    const again = await handleApi(req('DELETE', `/api/shares/${id}`, { token }), env);
    expect(again.status).toBe(404);
  });
});

describe('共有API: 経路・メソッド・Origin・回数制限', () => {
  it('知らない /api の経路は 404 JSON', async () => {
    const env = makeEnv();
    for (const path of ['/api', '/api/', '/api/unknown', '/api/shares/', '/api/shares/abcdefghijkl/extra']) {
      const res = await handleApi(req('GET', path), env);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
      expect(await errorOf(res)).toBeTruthy();
    }
  });

  it('対応していないメソッドは 405（Allow 付き）', async () => {
    const env = makeEnv();
    const list = await handleApi(req('GET', '/api/shares'), env);
    expect(list.status).toBe(405);
    expect(list.headers.get('Allow')).toBe('POST');
    expect(await errorOf(list)).toBeTruthy();

    const { id } = await create(env);
    for (const method of ['PATCH', 'POST', 'OPTIONS']) {
      const res = await handleApi(req(method, `/api/shares/${id}`), env);
      expect(res.status, method).toBe(405);
      expect(res.headers.get('Allow')).toBe('GET, PUT, DELETE');
    }
  });

  it('別のサイト（Origin が違う）からの書き込みは 403。同じ Origin・Origin なしは通す', async () => {
    const env = makeEnv();
    const evil = { Origin: 'https://evil.example' };
    const post = await handleApi(req('POST', '/api/shares', { body: { song: song() }, headers: evil }), env);
    expect(post.status).toBe(403);
    expect(await errorOf(post)).toMatch(/別のサイト/);
    expect(post.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(env.SHARES.data.size).toBe(0);

    const nullOrigin = await handleApi(
      req('POST', '/api/shares', { body: { song: song() }, headers: { Origin: 'null' } }),
      env,
    );
    expect(nullOrigin.status).toBe(403);

    const same = await handleApi(
      req('POST', '/api/shares', { body: { song: song() }, headers: { Origin: ORIGIN } }),
      env,
    );
    expect(same.status).toBe(201);
    const { id, token } = (await same.json()) as { id: string; token: string };

    const put = await handleApi(
      req('PUT', `/api/shares/${id}`, { token, body: { song: song() }, headers: evil }),
      env,
    );
    expect(put.status).toBe(403);
    const del = await handleApi(req('DELETE', `/api/shares/${id}`, { token, headers: evil }), env);
    expect(del.status).toBe(403);
    expect(env.SHARES.data.has(`share:${id}`)).toBe(true);

    // 読むだけなら Origin は問わない（ただし CORS ヘッダーは付けない）
    const get = await handleApi(req('GET', `/api/shares/${id}`, { headers: evil }), env);
    expect(get.status).toBe(200);
    expect(get.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('回数制限を超えたら 429（キーは CF-Connecting-IP）。読み取りは制限しない', async () => {
    const ok = new FakeLimiter(true);
    const env = makeEnv(ok);
    const { id } = await create(env);
    await handleApi(req('GET', `/api/shares/${id}`), env);
    expect(ok.keys).toEqual(['unknown']); // POST の1回だけ

    const blocked = new FakeLimiter(false);
    const env2 = makeEnv(blocked);
    const ip = { 'CF-Connecting-IP': '203.0.113.7' };
    const res = await handleApi(req('POST', '/api/shares', { body: { song: song() }, headers: ip }), env2);
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toMatch(/少し待って/);
    expect(blocked.keys).toEqual(['203.0.113.7']);
    expect(env2.SHARES.data.size).toBe(0);

    // 既にある共有の更新・削除も制限される
    const env3: ApiEnv = { SHARES: env.SHARES, SHARE_LIMITER: blocked };
    const token = generateToken();
    const put = await handleApi(req('PUT', `/api/shares/${id}`, { token, body: { song: song() }, headers: ip }), env3);
    expect(put.status).toBe(429);
    const del = await handleApi(req('DELETE', `/api/shares/${id}`, { token, headers: ip }), env3);
    expect(del.status).toBe(429);
    expect(env.SHARES.data.has(`share:${id}`)).toBe(true);
  });

  it('作った id が既にあれば作り直す。何度も重なれば 500', async () => {
    let busy = 2;
    const kv = new FakeKV();
    const env: ApiEnv = {
      SHARES: {
        get: async (key) => (busy-- > 0 ? '{}' : kv.get(key)),
        put: (key, value) => kv.put(key, value),
        delete: (key) => kv.delete(key),
      },
    };
    const { id } = await create(env);
    expect(kv.data.has(`share:${id}`)).toBe(true);
    expect(busy).toBeLessThan(0);

    const full: ApiEnv = { SHARES: { get: async () => '{}', put: async () => {}, delete: async () => {} } };
    const res = await handleApi(req('POST', '/api/shares', { body: { song: song() } }), full);
    expect(res.status).toBe(500);
    expect(await errorOf(res)).toMatch(/共有リンクを作れませんでした/);
  });

  it('KV が失敗したら 500 JSON（中身は出さない）', async () => {
    const env: ApiEnv = {
      SHARES: {
        get: () => Promise.reject(new Error('kv down')),
        put: () => Promise.reject(new Error('kv down')),
        delete: () => Promise.reject(new Error('kv down')),
      },
    };
    const original = console.error;
    console.error = () => {};
    try {
      const res = await handleApi(req('GET', `/api/shares/${generateShareId()}`), env);
      expect(res.status).toBe(500);
      expect(await errorOf(res)).not.toContain('kv down');
    } finally {
      console.error = original;
    }
  });
});

describe('Worker の入口', () => {
  it('/api は共有API、それ以外は静的ファイル（ASSETS）に回す', async () => {
    const seen: string[] = [];
    const env = {
      ...makeEnv(),
      // 連動共有（/api/live、Durable Object）はここでは使わない（worker/live.test.ts で確かめる）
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
    const asset = await worker.fetch(new Request(`${ORIGIN}/s/abc`), env, {});
    expect(await asset.text()).toBe('asset');
    const api = await worker.fetch(new Request(`${ORIGIN}/api/nothing`), env, {});
    expect(api.status).toBe(404);
    expect(seen).toEqual(['/s/abc']);
  });
});

describe('部品', () => {
  it('generateShareId は 12 文字の base62', () => {
    const ids = new Set(Array.from({ length: 200 }, generateShareId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z]{12}$/);
  });

  it('sha256Hex は標準の値と一致する', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('timingSafeEqual', () => {
    expect(timingSafeEqual('abcd', 'abcd')).toBe(true);
    expect(timingSafeEqual('abcd', 'abce')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
  });
});
