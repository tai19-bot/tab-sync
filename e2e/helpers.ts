/**
 * E2E テストの共通部品。
 * - test: YouTube / Google への通信を止め、Web Share を無効にした page を渡す（毎回まっさらなブラウザ）
 * - 曲の作成・読み込み、TAB のマスのタップ、カーソル位置の読み取り
 * - auditTapTargets: ボタン同士の重なり・間隔の検査（iPhone の押し間違い対策）
 */
import { test as base, expect, type BrowserContext, type Page, type WebSocketRoute } from '@playwright/test';

export { expect };

/** 外部の動画・広告などへの通信（テストを不安定にする）を止める */
export const EXTERNAL_RE = /youtube\.com|ytimg\.com|googlevideo\.com|google\.com/;

export async function blockExternal(target: Page | BrowserContext): Promise<void> {
  await target.route(EXTERNAL_RE, (r) => r.abort());
}

/**
 * Web Share を使えなくする（Windows の Edge は共有ダイアログを出せてしまうため）。
 * アプリは <a download> によるダウンロードに切り替わる。
 */
export async function disableWebShare(target: Page | BrowserContext): Promise<void> {
  await target.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'canShare', { value: undefined, configurable: true });
    Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true });
  });
}

export async function preparePage(target: Page | BrowserContext): Promise<void> {
  await blockExternal(target);
  await disableWebShare(target);
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await preparePage(page);
    await use(page);
  },
});

// ---------------------------------------------------------------- 画面の操作

/** 曲一覧を開く（読み込み完了まで待つ） */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.fab')).toBeVisible();
}

export interface NewSong {
  title?: string;
  bpm?: number;
  url?: string;
}

/** 「＋ 新しい曲」から曲を作って開く（8小節） */
export async function createSongViaUI(page: Page, opts: NewSong = {}): Promise<void> {
  await page.locator('.fab').click();
  const sheet = page.getByRole('dialog', { name: '新しい曲' });
  await expect(sheet).toBeVisible();
  await page.locator('#f-title').fill(opts.title ?? 'E2E テスト曲');
  if (opts.bpm !== undefined) await page.locator('#f-bpm').fill(String(opts.bpm));
  if (opts.url) await page.locator('#f-url').fill(opts.url);
  await sheet.getByRole('button', { name: '作成して開く' }).click();
  await expect(page.locator('.seg[data-mi="0"]').first()).toBeVisible();
}

/** 曲の小節数（DOM 上の小節番号の種類） */
export async function measureCount(page: Page): Promise<number> {
  return page.evaluate(() => new Set([...document.querySelectorAll<HTMLElement>('.seg')].map((s) => s.dataset.mi)).size);
}

/** 曲を n 小節にする（増やすだけ。＋8 / ＋4 / ＋1 を使う） */
export async function growToMeasures(page: Page, n: number): Promise<void> {
  for (let guard = 0; guard < 50; guard++) {
    const cur = await measureCount(page);
    if (cur >= n) return;
    const d = n - cur;
    const label = d >= 8 ? '＋8小節' : d >= 4 ? '＋4小節' : '＋1小節';
    await page.getByRole('button', { name: label }).click();
    await expect.poll(() => measureCount(page)).toBeGreaterThan(cur);
  }
}

/** 保存が終わるまで待つ（ヘッダーの「保存済み」） */
export async function waitSaved(page: Page): Promise<void> {
  await expect(page.locator('.header-title-sub .save-saved')).toBeVisible();
}

/**
 * TAB のマスをタップする（実際のマウス操作。pointerdown の位置でマスが決まる）。
 * @param cell その小節（断片）の中の何マス目か（0始まり）
 * @param string 0 = 1弦（一番上）… 5 = 6弦（一番下）
 */
export async function tapCell(page: Page, mi: number, cell: number, string: number): Promise<void> {
  const strings = page.locator(`.seg[data-mi="${mi}"] .seg-strings`).first();
  await strings.scrollIntoViewIfNeeded();
  const steps = (await strings.locator('.grid-line').count()) + 1;
  const box = (await strings.boundingBox())!;
  const x = box.x + ((cell + 0.5) * box.width) / steps;
  const y = box.y + ((string + 0.5) * box.height) / 6;
  await page.mouse.click(x, y);
}

/** コード欄（小節の上の行）をタップする。slot = 何拍目か（0始まり） */
export async function tapChordRow(page: Page, mi: number, slot = 0): Promise<void> {
  const row = page.locator(`.seg[data-mi="${mi}"] .seg-chords`).first();
  await row.scrollIntoViewIfNeeded();
  const slots = Math.max(1, await row.locator('.chord-slot').count());
  const box = (await row.boundingBox())!;
  await page.mouse.click(box.x + ((slot + 0.5) * box.width) / slots, box.y + box.height / 2);
}

export interface CursorPos {
  mi: number;
  /** 小節（断片）の中の何マス目か */
  cell: number;
  /** 0 = 1弦 … 5 = 6弦 */
  string: number;
}

/** 入力カーソル（[data-cursor="1"]）の位置を、描画された位置から読み取る */
export async function cursorPos(page: Page): Promise<CursorPos | null> {
  return page.evaluate(() => {
    const cur = document.querySelector<HTMLElement>('[data-cursor="1"]');
    if (!cur) return null;
    const strings = cur.closest<HTMLElement>('.seg-strings')!;
    const seg = cur.closest<HTMLElement>('.seg')!;
    const sr = strings.getBoundingClientRect();
    const cr = cur.getBoundingClientRect();
    const steps = strings.querySelectorAll('.grid-line').length + 1;
    const cx = cr.left + cr.width / 2;
    const cy = cr.top + cr.height / 2;
    return {
      mi: Number(seg.dataset.mi),
      cell: Math.floor(((cx - sr.left) / sr.width) * steps),
      string: Math.floor(((cy - sr.top) / sr.height) * 6),
    };
  });
}

/** 小節（断片）の中のフレット数字を、[マス, 弦, 文字] の一覧で読む */
export async function fretsIn(page: Page, mi: number): Promise<{ cell: number; string: number; text: string }[]> {
  return page.evaluate((mi) => {
    const out: { cell: number; string: number; text: string }[] = [];
    document.querySelectorAll<HTMLElement>(`.seg[data-mi="${mi}"] .seg-strings`).forEach((strings) => {
      const sr = strings.getBoundingClientRect();
      const steps = strings.querySelectorAll('.grid-line').length + 1;
      strings.querySelectorAll<HTMLElement>('.fret').forEach((f) => {
        const r = f.getBoundingClientRect();
        out.push({
          cell: Math.floor(((r.left + r.width / 2 - sr.left) / sr.width) * steps),
          string: Math.floor(((r.top + r.height / 2 - sr.top) / sr.height) * 6),
          text: (f.textContent ?? '').trim(),
        });
      });
    });
    return out;
  }, mi);
}

export async function pressFret(page: Page, label: string): Promise<void> {
  await page.locator('.fret-grid .fret-btn', { hasText: new RegExp(`^${label}$`) }).click();
}

export async function closePad(page: Page): Promise<void> {
  await page.locator('.pad-handle button').click();
  await expect(page.locator('.pad-collapsed')).toBeVisible();
}

export async function openPad(page: Page): Promise<void> {
  await page.locator('.pad-collapsed button').click();
  await expect(page.locator('.fret-grid')).toBeVisible();
}

export async function openMeasureMenu(page: Page, mi: number) {
  const btn = page.getByRole('button', { name: `${mi + 1}小節目のメニュー`, exact: true });
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  const sheet = page.getByRole('dialog', { name: `${mi + 1}小節目`, exact: true });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** 開いているシートを閉じる（✕） */
export async function closeSheet(page: Page): Promise<void> {
  const sheet = page.locator('.sheet').last();
  await sheet.getByRole('button', { name: '閉じる' }).click();
  await expect(sheet).toHaveCount(0);
}

/** アニメーション（シートのせり上がりなど）が終わるまで待つ */
export async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, {
    timeout: 5_000,
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

// ---------------------------------------------------------------- バックアップ（読み込み用の曲データ）

let idSeq = 0;
const nid = () => `e2e${Date.now().toString(36)}${(idSeq++).toString(36)}`;

type Cell = number | 'x' | null;
interface FixtureMeasure {
  division?: number;
  section?: string;
  bpm?: number;
  lengthTicks?: number;
  chords?: { tick: number; name: string }[];
  events?: ({ tick: number; type: 'notes'; strings: Cell[] } | { tick: number; type: 'rest' })[];
}

export interface FixtureSong {
  title: string;
  bpm?: number;
  youtube?: { url: string; videoId: string } | null;
  measures: FixtureMeasure[];
  voicings?: { chordName: string; strings: Cell[] }[];
}

/**
 * 読み込み用のバックアップ JSON を作る。
 * schemaVersion は 1（古い形式）にしておき、アプリの変換（migrate）で今の形式にしてもらう。
 */
export function makeBackup(songs: FixtureSong[]) {
  const now = Date.now();
  return {
    app: 'tab-sync',
    format: 1,
    exportedAt: new Date(now).toISOString(),
    songs: songs.map((s, k) => {
      const measures = s.measures.map((m) => ({
        id: nid(),
        division: m.division ?? 4,
        ...(m.section ? { section: m.section } : {}),
        ...(m.bpm ? { bpm: m.bpm } : {}),
        ...(m.lengthTicks ? { lengthTicks: m.lengthTicks } : {}),
        chords: m.chords ?? [],
        events: m.events ?? [],
      }));
      return {
        id: nid(),
        schemaVersion: 1,
        title: s.title,
        artist: 'E2E',
        timeSig: '4/4',
        bpm: s.bpm ?? 120,
        defaultDivision: 4,
        youtube: s.youtube ?? null,
        syncPoints: [{ measureId: measures[0].id, timeSec: 0 }],
        measures,
        ...(s.voicings ? { voicings: s.voicings } : {}),
        createdAt: now - k * 1000,
        updatedAt: now - k * 1000,
      };
    }),
  };
}

const n = (tick: number, strings: Cell[]) => ({ tick, type: 'notes' as const, strings });

/** 画面の検査用: セクション名・テンポ変更・弱起・16分割・コード・押さえ方の登録がある曲 */
export function richSong(title: string, youtube: FixtureSong['youtube'] = null): FixtureSong {
  const measures: FixtureMeasure[] = [
    { lengthTicks: 4, section: 'イントロ', chords: [{ tick: 0, name: 'G' }], events: [n(0, [null, null, null, null, null, 3])] },
    {
      section: 'Aメロ',
      bpm: 100,
      chords: [
        { tick: 0, name: 'C' },
        { tick: 8, name: 'Am7' },
      ],
      events: [n(0, [0, 1, 0, 2, 3, null]), n(4, [null, 1, null, null, null, null]), { tick: 8, type: 'rest' }],
    },
    { division: 8, chords: [{ tick: 0, name: 'F#m7-5' }], events: [n(0, [null, null, null, 12, null, null]), n(2, [null, null, 'x', null, null, null])] },
    { division: 16, section: 'サビ', chords: [{ tick: 0, name: 'Dsus4' }], events: [n(0, [3, 3, 2, 0, null, null]), n(15, [24, null, null, null, null, null])] },
  ];
  for (let i = 0; i < 12; i++) measures.push({ chords: i % 2 ? [] : [{ tick: 0, name: 'Em' }], events: [n(0, [0, 0, 0, 2, 2, 0])] });
  return {
    title,
    youtube,
    measures,
    voicings: [
      { chordName: 'G', strings: [3, 0, 0, 0, 2, 3] },
      { chordName: 'C', strings: [0, 1, 0, 2, 3, null] },
    ],
  };
}

/** バックアップ JSON を曲一覧の（隠れた）ファイル入力から読み込む */
export async function importBackup(page: Page, backup: unknown, songTitles: string[]): Promise<void> {
  await page.locator('input[type="file"]').setInputFiles({
    name: 'e2e-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  for (const t of songTitles) await expect(page.locator('.song-card', { hasText: t })).toBeVisible();
}

export async function openSongFromList(page: Page, title: string): Promise<void> {
  await page.locator('.song-card', { hasText: title }).locator('.song-card-main').click();
  await expect(page.locator('.seg[data-mi="0"]').first()).toBeVisible();
}

// ---------------------------------------------------------------- 共有 API（/api/shares）の偽物

export interface StoredShare {
  song: unknown;
  token: string;
  createdAt: number;
  updatedAt: number;
}

/** /api/shares の偽物（メモリ上に保存する） */
export async function fakeShareApi(page: Page, store: Map<string, StoredShare>) {
  let seq = 0;
  await page.route('**/api/shares**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const id = /\/api\/shares\/([^/]+)$/.exec(url.pathname)?.[1];
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const authorized = (s: StoredShare) => req.headers()['authorization'] === `Bearer ${s.token}`;

    if (req.method() === 'POST' && !id) {
      const newId = `share${(seq++).toString().padStart(4, '0')}`;
      const now = Date.now();
      store.set(newId, { song: req.postDataJSON().song, token: `tok-${newId}`, createdAt: now, updatedAt: now });
      return json(201, { id: newId, token: `tok-${newId}`, url: `${url.origin}/s/${newId}` });
    }
    const s = id ? store.get(id) : undefined;
    if (!id || !s) return json(404, { error: '共有された曲が見つかりません。' });
    if (req.method() === 'GET') return json(200, { id, song: s.song, createdAt: s.createdAt, updatedAt: s.updatedAt });
    if (!authorized(s)) return json(403, { error: '権限がありません' });
    if (req.method() === 'PUT') {
      s.song = req.postDataJSON().song;
      s.updatedAt = Date.now();
      return json(200, { updatedAt: s.updatedAt });
    }
    if (req.method() === 'DELETE') {
      store.delete(id);
      broadcast(store, id, { type: 'gone' });
      return route.fulfill({ status: 204 });
    }
    return json(405, { error: 'method' });
  });
}

// ---------------------------------------------------------------- 連動共有 API（/api/live）の偽物

export interface StoredLive {
  song: unknown;
  version: number;
  access: 'view' | 'edit';
  ownerToken: string;
  updatedAt: number;
  history: { version: number; savedAt: number; by: 'owner' | 'editor'; song: unknown }[];
}

let liveSeq = 0;

/** 即時反映の WebSocket の偽物: store（= サーバー）ごと・共有ごとに、つないでいる画面 */
const liveSockets = new WeakMap<Map<string, StoredLive>, Map<string, Set<WebSocketRoute>>>();
function socketsOf(store: Map<string, StoredLive>, id: string): Set<WebSocketRoute> {
  let byId = liveSockets.get(store);
  if (!byId) liveSockets.set(store, (byId = new Map()));
  let set = byId.get(id);
  if (!set) byId.set(id, (set = new Set()));
  return set;
}
function broadcast(store: Map<string, StoredLive>, id: string, event: unknown): void {
  for (const ws of socketsOf(store, id)) ws.send(JSON.stringify(event));
}

/**
 * /api/live の偽物（版の番号・権限・合言葉・以前の版・先に更新されたときの 409 を本物と同じ形で返す）。
 * 同じ store を複数の端末（ブラウザのコンテキスト）に渡すと、サーバーを共有している状態になる。
 * 即時反映の WebSocket（/api/live/:id/ws）も偽物でつなぎ、更新・権限の変更・停止を知らせる。
 */
export async function fakeLiveApi(target: Page | BrowserContext, store: Map<string, StoredLive>) {
  await target.routeWebSocket(/\/api\/live\/[A-Za-z0-9]+\/ws$/, (ws) => {
    const id = new URL(ws.url()).pathname.split('/')[3];
    if (!store.has(id)) {
      void ws.close({ code: 1008, reason: 'not found' });
      return;
    }
    const set = socketsOf(store, id);
    set.add(ws);
    ws.onMessage((m) => {
      if (m === 'ping') ws.send('pong');
    });
    ws.onClose(() => set.delete(ws));
  });
  await target.route('**/api/live**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const m = /^\/api\/live(?:\/([A-Za-z0-9]+))?(\/history(?:\/(\d+))?)?$/.exec(url.pathname);
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (!m) return json(404, { error: 'not found' });
    const [, id, history, hv] = m;
    const auth = req.headers()['authorization'];

    if (req.method() === 'POST' && !id) {
      const body = req.postDataJSON();
      const newId = `live${Date.now().toString(36)}${(liveSeq++).toString(36)}`;
      // 本物と同じく、曲の id は共有の id にする
      const rec: StoredLive = { song: { ...body.song, id: newId }, version: 1, access: body.access, ownerToken: `own-${newId}`, updatedAt: Date.now(), history: [] };
      store.set(newId, rec);
      return json(201, { id: newId, ownerToken: rec.ownerToken, url: `${url.origin}/l/${newId}`, version: 1, access: rec.access, updatedAt: rec.updatedAt });
    }
    const rec = id ? store.get(id) : undefined;
    if (!id || !rec) return json(404, { error: '共有された曲が見つかりません（共有が止められたか、リンクが違います）。' });
    const isOwner = auth === `Bearer ${rec.ownerToken}`;
    const state = (withSong: boolean) => ({
      id,
      version: rec.version,
      access: rec.access,
      updatedAt: rec.updatedAt,
      ...(withSong ? { song: rec.song } : {}),
    });

    if (history) {
      if (!isOwner) return json(auth ? 403 : 401, { error: 'オーナーだけができます' });
      if (hv === undefined) return json(200, { items: rec.history.map(({ version, savedAt, by }) => ({ version, savedAt, by })) });
      const h = rec.history.find((x) => x.version === Number(hv));
      return h ? json(200, h) : json(404, { error: 'ありません' });
    }
    if (req.method() === 'GET') {
      const since = url.searchParams.get('since');
      return json(200, state(since === null || Number(since) !== rec.version));
    }
    if (req.method() === 'PUT') {
      if (auth && !isOwner) return json(403, { error: '合言葉が違います' });
      if (!isOwner && rec.access !== 'edit') return json(403, { error: 'この共有は閲覧のみです。編集はできません。' });
      const body = req.postDataJSON();
      if (body.baseVersion !== rec.version) return json(409, { error: 'ほかの人が先に更新しました。', ...state(true) });
      rec.history.unshift({ version: rec.version, savedAt: rec.updatedAt, by: isOwner ? 'owner' : 'editor', song: rec.song });
      rec.song = { ...body.song, id };
      rec.version += 1;
      rec.updatedAt = Date.now();
      broadcast(store, id, { type: 'changed', version: rec.version, access: rec.access });
      return json(200, state(false));
    }
    if (!isOwner) return json(auth ? 403 : 401, { error: 'オーナーだけができます' });
    if (req.method() === 'PATCH') {
      rec.access = req.postDataJSON().access;
      broadcast(store, id, { type: 'changed', version: rec.version, access: rec.access });
      return json(200, state(false));
    }
    if (req.method() === 'DELETE') {
      store.delete(id);
      return route.fulfill({ status: 204 });
    }
    return json(405, { error: 'method' });
  });
}

/** 連動共有の同期をすぐ行わせる（「電波が戻った」合図。ふだんは10秒ごと） */
export async function syncNow(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
}

// ---------------------------------------------------------------- 自分の端末どうしの同期 API（/api/sync）の偽物

export interface StoredSyncSong {
  songId: string;
  version: number;
  updatedAt: number;
  title: string;
  deletedAt?: number;
  song: unknown;
  /** 上書きされた以前の版（新しい順、5つまで） */
  history?: { version: number; savedAt: number; song: unknown }[];
}

export interface StoredSyncSpace {
  token: string;
  spaceVersion: number;
  songs: Map<string, StoredSyncSong>;
}

/** 偽のサーバーの中身（同期グループの id → グループ）。2台の端末に同じ Map を渡すと、サーバーを共有している状態になる */
export type SyncStore = Map<string, StoredSyncSpace>;

let syncSeq = 0;
const syncSockets = new WeakMap<SyncStore, Map<string, Set<WebSocketRoute>>>();
function syncSocketsOf(store: SyncStore, id: string): Set<WebSocketRoute> {
  let byId = syncSockets.get(store);
  if (!byId) syncSockets.set(store, (byId = new Map()));
  let set = byId.get(id);
  if (!set) byId.set(id, (set = new Set()));
  return set;
}

/**
 * /api/sync の偽物（src/share/protocol.ts の「自分の端末どうしの同期」と同じ形で返す）。
 * 合言葉が無ければ 401、グループが無い・合言葉が違えば 404、先に更新されたら 409（今の曲つき）。
 * 曲の id は経路の songId にする。目録が変わるたびに、つないでいる WebSocket へ { type: 'changed' } を送る。
 */
export async function fakeSyncApi(target: Page | BrowserContext, store: SyncStore) {
  const bump = (id: string, space: StoredSyncSpace) => {
    space.spaceVersion += 1;
    for (const ws of syncSocketsOf(store, id)) ws.send(JSON.stringify({ type: 'changed', spaceVersion: space.spaceVersion }));
  };
  const entryOf = (s: StoredSyncSong) => ({
    songId: s.songId,
    version: s.version,
    updatedAt: s.updatedAt,
    title: s.title,
    ...(s.deletedAt !== undefined ? { deletedAt: s.deletedAt } : {}),
  });

  await target.routeWebSocket(/\/api\/sync\/[A-Za-z0-9]+\/ws$/, (ws) => {
    const id = new URL(ws.url()).pathname.split('/')[3];
    if (!store.has(id)) {
      void ws.close({ code: 1008, reason: 'not found' });
      return;
    }
    const set = syncSocketsOf(store, id);
    set.add(ws);
    ws.onMessage((m) => {
      if (m === 'ping') ws.send('pong');
    });
    ws.onClose(() => set.delete(ws));
  });

  await target.route('**/api/sync**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const m = /^\/api\/sync(?:\/([A-Za-z0-9]+)(?:\/songs\/([A-Za-z0-9-]+)(\/restore|\/history(?:\/(\d+))?)?)?)?$/.exec(url.pathname);
    if (!m) return json(404, { error: 'そのAPIはありません。' });
    const [, id, songId, suffix, histVersion] = m;
    const restore = suffix === '/restore';
    const history = suffix?.startsWith('/history');
    const method = req.method();

    if (!id) {
      if (method !== 'POST') return json(405, { error: 'method' });
      const newId = `sync${Date.now().toString(36)}${(syncSeq++).toString(36)}`;
      const token = [...Array(64)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
      store.set(newId, { token, spaceVersion: 1, songs: new Map() });
      return json(201, { id: newId, token });
    }
    const auth = req.headers()['authorization'];
    if (!auth) return json(401, { error: '同期のための合言葉（トークン）がありません。' });
    const space = store.get(id);
    if (!space || auth !== `Bearer ${space.token}`)
      return json(404, { error: '同期グループが見つかりません（つなぐリンクが違うか、同期グループが無くなりました）。' });

    if (!songId) {
      if (method !== 'GET') return json(405, { error: 'method' });
      const since = url.searchParams.get('since');
      if (since !== null && Number(since) === space.spaceVersion) return json(200, { spaceVersion: space.spaceVersion });
      return json(200, { spaceVersion: space.spaceVersion, entries: [...space.songs.values()].map(entryOf) });
    }
    const cur = space.songs.get(songId);
    const notSynced = () => json(404, { error: 'その曲は同期されていません（同期をやめたか、ごみ箱から消えました）。' });
    const status = (s: StoredSyncSong) => ({ spaceVersion: space.spaceVersion, songId, version: s.version, updatedAt: s.updatedAt });

    if (history) {
      if (method !== 'GET') return json(405, { error: 'method' });
      if (!cur) return notSynced();
      const items = cur.history ?? [];
      if (histVersion === undefined) return json(200, { items: items.map(({ version, savedAt }) => ({ version, savedAt })) });
      const h = items.find((x) => x.version === Number(histVersion));
      return h ? json(200, h) : json(404, { error: 'その版は見つかりません' });
    }
    if (restore) {
      if (method !== 'POST') return json(405, { error: 'method' });
      if (!cur) return notSynced();
      if (cur.deletedAt !== undefined) {
        delete cur.deletedAt;
        bump(id, space);
      }
      return json(200, status(cur));
    }
    if (method === 'GET') return cur ? json(200, { ...entryOf(cur), song: cur.song }) : notSynced();
    if (method === 'PUT') {
      const body = req.postDataJSON() as { song: { title: string }; baseVersion: number };
      const conflict = (s: StoredSyncSong, error: string) => json(409, { error, ...entryOf(s), song: s.song });
      if (body.baseVersion === 0) {
        if (cur) return conflict(cur, 'この曲はすでに同期されています。');
        const s: StoredSyncSong = { songId, version: 1, updatedAt: Date.now(), title: body.song.title, song: { ...body.song, id: songId } };
        space.songs.set(songId, s);
        bump(id, space);
        return json(200, status(s));
      }
      if (!cur) return notSynced();
      if (body.baseVersion !== cur.version) return conflict(cur, 'ほかの端末が先に更新しました。');
      cur.history = [{ version: cur.version, savedAt: cur.updatedAt, song: cur.song }, ...(cur.history ?? [])].slice(0, 5);
      cur.version += 1;
      cur.updatedAt = Date.now();
      cur.title = body.song.title;
      cur.song = { ...body.song, id: songId };
      delete cur.deletedAt; // ごみ箱の曲を直すと戻る
      bump(id, space);
      return json(200, status(cur));
    }
    if (method === 'DELETE') {
      if (!cur) return notSynced();
      const mode = url.searchParams.get('mode');
      if (mode === 'trash') {
        if (cur.deletedAt === undefined) {
          cur.deletedAt = Date.now();
          bump(id, space);
        }
      } else if (mode === 'unlink') {
        space.songs.delete(songId);
        bump(id, space);
      } else return json(400, { error: 'mode が違います' });
      return json(200, { spaceVersion: space.spaceVersion });
    }
    return json(405, { error: 'method' });
  });
}