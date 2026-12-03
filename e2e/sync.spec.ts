/**
 * 自分の端末どうしの同期（2台の端末 = 2つのブラウザのコンテキスト。サーバーはテスト内の偽物 fakeSyncApi を共有する）:
 * 同期を始める・曲を選ぶ・2台目をつなぐ・お互いの変更がすぐ反映される（定期的な確認を待たない）/
 * 削除 → ほかの端末からも消えてごみ箱へ → 戻すと両方に戻る / 同期をやめても曲は両方に残る /
 * 電波の無い間に直した曲を、ほかの端末で削除 → 直したほうが勝って曲が残る。
 */
import type { Browser, Locator, Page, TestInfo } from '@playwright/test';
import {
  closeSheet,
  createSongViaUI,
  expect,
  fakeSyncApi,
  fretsIn,
  openApp,
  openSongFromList,
  preparePage,
  pressFret,
  syncNow,
  tapCell,
  test,
  waitSaved,
  type StoredSyncSong,
  type SyncStore,
} from './helpers';

/** 2台目の端末（別のブラウザのコンテキスト = 保存場所も別） */
async function secondDevice(browser: Browser, testInfo: TestInfo, store: SyncStore): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: { width: 393, height: 852 } });
  await preparePage(ctx);
  await fakeSyncApi(ctx, store);
  return ctx.newPage();
}

/** 曲一覧の 設定 → 端末どうしの同期 */
async function openSyncSheet(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: '端末どうしの同期を開く' }).click();
  const sheet = page.getByRole('dialog', { name: '端末どうしの同期' });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** 同期を始めて、つなぐリンクを返す */
async function startSync(page: Page): Promise<string> {
  const sheet = await openSyncSheet(page);
  await sheet.getByRole('button', { name: '同期を始める' }).click();
  const box = sheet.getByRole('textbox', { name: '同期リンク', exact: true });
  await expect(box).toBeVisible();
  await expect(sheet).toContainText('パスワードと同じように');
  const url = await box.inputValue();
  expect(url).toMatch(/\/sync#[A-Za-z0-9]+\.[0-9a-f]{64}$/);
  await closeSheet(page);
  return url;
}

/** 曲一覧の ⋯ → 「ほかの端末と同期」をオン・オフ（オフは確かめの画面で OK） */
async function setSongSync(page: Page, title: string, on: boolean): Promise<void> {
  await page.getByRole('button', { name: `${title}のメニュー` }).click();
  const sw = page.getByRole('switch', { name: 'ほかの端末と同期' });
  await expect(sw).toHaveAttribute('aria-checked', String(!on));
  if (!on) page.once('dialog', (d) => void d.accept());
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', String(on));
  await closeSheet(page);
}

const card = (page: Page, title: string) => page.locator('.song-card', { hasText: title });
const syncPill = (page: Page, title: string) => card(page, title).locator('.share-pill', { hasText: /^同期$/ });

function onlySpace(store: SyncStore) {
  expect(store.size).toBe(1);
  return [...store.values()][0];
}
function storedSong(store: SyncStore): StoredSyncSong | undefined {
  return [...onlySpace(store).songs.values()][0];
}

/** 1台目で曲を作って同期を始め、2台目をつなぐ。どちらも曲一覧を開いた状態で返す */
async function setUpTwoDevices(page: Page, browser: Browser, testInfo: TestInfo, title: string) {
  const store: SyncStore = new Map();
  await fakeSyncApi(page, store);
  await openApp(page);
  await createSongViaUI(page, { title });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');
  await waitSaved(page);
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  const link = await startSync(page);
  await setSongSync(page, title, true);
  await expect.poll(() => storedSong(store)?.version).toBe(1);

  const other = await secondDevice(browser, testInfo, store);
  await other.goto(link);
  await expect(other.getByText('パスワードと同じように')).toBeVisible();
  // 押すまではつながない
  await other.waitForTimeout(300);
  await other.getByRole('button', { name: 'この端末をつなぐ' }).click();
  await expect(card(other, title)).toBeVisible();
  await expect(other).not.toHaveURL(/#.*\./); // 合言葉入りの URL のままにしない
  return { store, other };
}

test('同期を始める → 曲を選ぶ → 2台目をつなぐ → お互いの変更がすぐ反映される', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const store: SyncStore = new Map();
  await fakeSyncApi(page, store);
  await openApp(page);
  await createSongViaUI(page, { title: '同期しない曲' });
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  await createSongViaUI(page, { title: '同期する曲' });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');
  await waitSaved(page);
  const songId = decodeURIComponent(new URL(page.url()).hash.split('/song/')[1]);
  await page.getByRole('button', { name: '曲一覧へ' }).click();

  // まだ始めていなければ、曲の「ほかの端末と同期」から始め方の画面が開く
  await page.getByRole('button', { name: '同期する曲のメニュー' }).click();
  await page.getByRole('switch', { name: 'ほかの端末と同期' }).click();
  await expect(page.getByRole('dialog', { name: '端末どうしの同期' })).toContainText('始めると「同期する曲」もほかの端末と同期します');
  await closeSheet(page);
  expect(store.size).toBe(0);

  const link = await startSync(page);
  await setSongSync(page, '同期する曲', true);
  await expect.poll(() => storedSong(store)?.songId).toBe(songId);
  await expect(syncPill(page, '同期する曲')).toBeVisible();
  await expect(syncPill(page, '同期しない曲')).toHaveCount(0);

  // 2台目: リンクを開く → 確かめの画面 → 「この端末をつなぐ」
  const other = await secondDevice(browser, testInfo, store);
  await other.goto(link);
  await expect(other.getByRole('button', { name: 'この端末をつなぐ' })).toBeVisible();
  await other.getByRole('button', { name: 'この端末をつなぐ' }).click();
  await expect(card(other, '同期する曲')).toBeVisible();
  await expect(syncPill(other, '同期する曲')).toBeVisible();
  await expect(card(other, '同期しない曲')).toHaveCount(0); // 選んだ曲だけ

  // 曲の id はどの端末でも同じ
  await openSongFromList(other, '同期する曲');
  expect(decodeURIComponent(new URL(other.url()).hash.split('/song/')[1])).toBe(songId);
  await expect.poll(() => fretsIn(other, 0)).toEqual([{ cell: 0, string: 5, text: '3' }]);
  await openSongFromList(page, '同期する曲');

  // 2台目で直す → 1台目にすぐ入る（定期的な確認は30秒ごとなので、知らせで届いている）
  await tapCell(other, 1, 0, 4);
  await pressFret(other, '7');
  await expect.poll(() => storedSong(store)?.version, { timeout: 6_000 }).toBe(2);
  await expect.poll(() => fretsIn(page, 1), { timeout: 5_000 }).toEqual([{ cell: 0, string: 4, text: '7' }]);
  await expect(page.getByRole('status')).toContainText('ほかの端末の変更を取り込みました');

  // 1台目で直す → 2台目にすぐ入る（2台目の変更も残ったまま）
  await tapCell(page, 2, 0, 5);
  await pressFret(page, '5');
  await expect.poll(() => storedSong(store)?.version, { timeout: 6_000 }).toBe(3);
  await expect.poll(() => fretsIn(other, 2), { timeout: 5_000 }).toEqual([{ cell: 0, string: 5, text: '5' }]);
  expect(await fretsIn(other, 1)).toEqual([{ cell: 0, string: 4, text: '7' }]);
  await other.context().close();
});

test('削除するとほかの端末からも消えてごみ箱へ → 戻すと両方に戻る → 同期をやめても曲は両方に残る', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const title = 'ごみ箱の曲';
  const { store, other } = await setUpTwoDevices(page, browser, testInfo, title);

  // 1台目で削除 → 確かめの文に「ほかの端末からも消える」「30日」
  let confirmText = '';
  page.once('dialog', (d) => {
    confirmText = d.message();
    void d.accept();
  });
  await page.getByRole('button', { name: `${title}のメニュー` }).click();
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await expect(card(page, title)).toHaveCount(0);
  expect(confirmText).toContain('ほかの端末からも消えます');
  expect(confirmText).toContain('30日');
  await expect.poll(() => storedSong(store)?.deletedAt).toBeDefined();

  // 2台目からもすぐ消え、ごみ箱に出る
  await expect(card(other, title)).toHaveCount(0, { timeout: 6_000 });
  const sheet = await openSyncSheet(other);
  const row = sheet.locator('.trash-row', { hasText: title });
  await expect(row).toBeVisible();

  // 戻す → 両方に戻る
  await row.getByRole('button', { name: '戻す' }).click();
  await expect.poll(() => storedSong(store)?.deletedAt).toBeUndefined();
  await expect(sheet.locator('.trash-row')).toHaveCount(0, { timeout: 6_000 });
  await closeSheet(other);
  await expect(card(other, title)).toBeVisible({ timeout: 6_000 });
  await expect(card(page, title)).toBeVisible({ timeout: 6_000 });
  await expect(syncPill(page, title)).toBeVisible();
  await openSongFromList(page, title);
  await expect.poll(() => fretsIn(page, 0)).toEqual([{ cell: 0, string: 5, text: '3' }]);
  await page.getByRole('button', { name: '曲一覧へ' }).click();

  // 2台目で同期をやめる → サーバーから外れ、どちらの端末にも曲は残る（同期の印だけ消える）
  await setSongSync(other, title, false);
  await expect.poll(() => onlySpace(store).songs.size).toBe(0);
  await expect(card(other, title)).toBeVisible();
  await expect(syncPill(other, title)).toHaveCount(0);
  await expect(syncPill(page, title)).toHaveCount(0, { timeout: 6_000 });
  await expect(card(page, title)).toBeVisible();
  await other.context().close();
});

test('電波の無い間に直した曲を、ほかの端末で削除しても、直したほうが勝って曲が残る', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const title = 'オフラインで直す曲';
  const { store, other } = await setUpTwoDevices(page, browser, testInfo, title);

  // 2台目: 電波が無い間に直す
  await openSongFromList(other, title);
  await other.context().setOffline(true);
  await tapCell(other, 1, 0, 4);
  await pressFret(other, '9');
  await expect(other.locator('.header-title-sub')).toContainText('オフライン', { timeout: 6_000 });

  // 1台目: その曲を削除（ごみ箱へ）
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: `${title}のメニュー` }).click();
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await expect(card(page, title)).toHaveCount(0);
  await expect.poll(() => storedSong(store)?.deletedAt).toBeDefined();

  // 2台目は電波が無いので、消されない
  await other.waitForTimeout(1500);
  expect(await fretsIn(other, 1)).toEqual([{ cell: 0, string: 4, text: '9' }]);

  // 電波が戻る → 直した内容を送り、ごみ箱から戻る。曲は消えない
  await other.context().setOffline(false);
  await syncNow(other);
  await expect.poll(() => storedSong(store)?.deletedAt, { timeout: 10_000 }).toBeUndefined();
  await expect.poll(() => storedSong(store)?.version).toBe(2);
  await expect(other.getByRole('status')).toContainText('残しました');
  expect(await fretsIn(other, 1)).toEqual([{ cell: 0, string: 4, text: '9' }]);
  await expect(other).toHaveURL(/#\/song\//);

  // 1台目にも、直した内容で戻ってくる
  await expect(card(page, title)).toBeVisible({ timeout: 6_000 });
  await openSongFromList(page, title);
  await expect.poll(() => fretsIn(page, 1)).toEqual([{ cell: 0, string: 4, text: '9' }]);
  await other.context().close();
});

test('つなぐリンクが違う・形が違うときは、つながずに知らせる', async ({ page }) => {
  const store: SyncStore = new Map();
  await fakeSyncApi(page, store);
  await openApp(page);
  await page.goto(`/sync#nothere12345.${'0'.repeat(64)}`);
  await page.getByRole('button', { name: 'この端末をつなぐ' }).click();
  await expect(page.getByRole('alert')).toContainText('同期グループが見つかりません');

  await page.goto('/sync#broken');
  await expect(page.getByRole('alert')).toContainText('同期リンクの形ではありません');
  await page.getByRole('button', { name: '曲一覧へ', exact: true }).first().click();
  await expect(page.locator('.fab')).toBeVisible();
});

test('以前の版に戻す（同期）: 選んだ版の内容になり、ほかの端末にも入る。戻す前の内容も以前の版に残る', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const { store, other } = await setUpTwoDevices(page, browser, testInfo, '版を戻す曲');

  // 1台目で2回直す（3 → 7 → 9）。サーバーには 3 と 7 の版が以前の版として残る
  await openSongFromList(page, '版を戻す曲');
  for (const f of ['7', '9']) {
    await tapCell(page, 0, 0, 5);
    await pressFret(page, f);
    await expect.poll(() => storedSong(store)?.version, { timeout: 10_000 }).toBe(f === '7' ? 2 : 3);
  }
  expect(await fretsIn(page, 0)).toEqual([{ cell: 0, string: 5, text: '9' }]);

  // 以前の版の一覧 → いちばん古い版（3 が入っていた版）に戻す
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '以前の版に戻す（同期）' }).click();
  const sheet = page.getByRole('dialog', { name: '以前の版（同期）' });
  const items = sheet.locator('.history-item');
  await expect(items).toHaveCount(2);
  page.once('dialog', (d) => void d.accept());
  await items.last().click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => fretsIn(page, 0)).toEqual([{ cell: 0, string: 5, text: '3' }]);

  // サーバーとほかの端末にも入る。戻す前の内容（9）も以前の版に残る
  await expect.poll(() => storedSong(store)?.version, { timeout: 10_000 }).toBe(4);
  expect(storedSong(store)!.history!.map((h) => h.version)).toEqual([3, 2, 1]);
  await openSongFromList(other, '版を戻す曲');
  await expect.poll(() => fretsIn(other, 0), { timeout: 10_000 }).toEqual([{ cell: 0, string: 5, text: '3' }]);
  await other.context().close();
});

test('同期リンクの QR コード: 押したときだけ表示し、隠せる', async ({ page }) => {
  const store: SyncStore = new Map();
  await fakeSyncApi(page, store);
  await openApp(page);
  const link = await startSync(page);
  const sheet = await openSyncSheet(page);
  const qr = sheet.getByRole('img', { name: '同期リンクのQRコード' });
  await expect(qr).toHaveCount(0);
  await sheet.getByRole('button', { name: 'QRコードを表示' }).click();
  await expect(qr).toBeVisible();
  // 黒いマスがある（中身のある QR になっている）
  expect((await qr.locator('path').getAttribute('d'))!.length).toBeGreaterThan(1000);
  await sheet.getByRole('button', { name: 'QRコードを隠す' }).click();
  await expect(qr).toHaveCount(0);
  // 閉じて開き直すと隠れている
  await sheet.getByRole('button', { name: 'QRコードを表示' }).click();
  await closeSheet(page);
  await openSyncSheet(page);
  await expect(qr).toHaveCount(0);
  expect(link).toContain('/sync#');
});
