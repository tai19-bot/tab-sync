/**
 * 共有: 固定リンク（完成版）を作る・止める / 共有リンクで見る（見るだけ）/ 自分のアプリに追加 / リンクから追加 /
 * 連動共有（2台の端末: オーナーの変更が相手に反映・編集もできる共有で相手の変更が戻ってくる・閲覧のみへの切り替え・停止）。
 * サーバーはテスト内の偽物（helpers の fakeShareApi / fakeLiveApi）で置き換える。
 */
import type { Browser, Page, TestInfo } from '@playwright/test';
import {
  closePad,
  createSongViaUI,
  expect,
  fakeLiveApi,
  fakeShareApi,
  fretsIn,
  preparePage,
  syncNow,
  type StoredLive,
  makeBackup,
  openApp,
  pressFret,
  richSong,
  tapCell,
  test,
  waitSaved,
  type StoredShare as Stored,
} from './helpers';

function sharedFixture(title: string) {
  return makeBackup([richSong(title, { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' })]).songs[0];
}

test('固定リンク（完成版）: 作ったあとに曲を直しても、リンク先は変わらない・止められる', async ({ page }) => {
  const store = new Map<string, Stored>();
  await fakeShareApi(page, store);
  await openApp(page);
  await createSongViaUI(page, { title: '完成版の曲' });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');
  await waitSaved(page);

  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有する' }).click();
  const sheet = page.getByRole('dialog', { name: '共有' });
  await sheet.getByRole('button', { name: '今の内容で固定リンクを作る' }).click();
  await expect(sheet.locator('.snapshot-row')).toHaveCount(1);
  expect(store.size).toBe(1);
  const [shareId] = [...store.keys()];
  const fixed = JSON.stringify(store.get(shareId)!.song);

  // 直しても、固定リンクの内容は変わらない（サーバーへ送らない）
  await page.keyboard.press('Escape');
  await tapCell(page, 0, 1, 5);
  await pressFret(page, '5');
  await waitSaved(page);
  await page.waitForTimeout(2500);
  expect(JSON.stringify(store.get(shareId)!.song)).toBe(fixed);

  // 曲一覧に「固定リンクあり」
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  await expect(page.locator('.song-card', { hasText: '完成版の曲' }).locator('.share-pill')).toHaveText('固定リンクあり');

  // 固定リンクを止める
  await page.locator('.song-card', { hasText: '完成版の曲' }).locator('.song-card-main').click();
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有（固定リンクあり）' }).click();
  page.once('dialog', (d) => void d.accept());
  await sheet.locator('.snapshot-row').getByRole('button', { name: '止める' }).click();
  await expect(sheet.locator('.snapshot-row')).toHaveCount(0);
  expect(store.size).toBe(0);
});

test('共有リンクで見る（見るだけ）→ 自分のアプリに追加すると編集できる', async ({ page }) => {
  const store = new Map<string, Stored>();
  const now = Date.now();
  store.set('abcDEF123', { song: sharedFixture('届いた曲'), token: 't', createdAt: now, updatedAt: now });
  const original = JSON.stringify(store.get('abcDEF123')!.song);
  await fakeShareApi(page, store);

  await page.goto('/s/abcDEF123');
  const songPage = page.locator('.song-page.is-shared');
  await expect(songPage).toBeVisible();
  await expect(page.locator('.header-title-main')).toHaveText('届いた曲');
  await expect(page.locator('.seg[data-mi="0"]').first()).toBeVisible();

  // 見るだけ: 曲のメニュー・小節の ⋯・同期ボタン・入力パッドが無い。マスをタップしても入力にならない
  await expect(page.getByRole('button', { name: '曲のメニュー' })).toHaveCount(0);
  await expect(page.locator('.bar-menu')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '同期', exact: true })).toHaveCount(0);
  await tapCell(page, 1, 0, 2);
  await expect(page.locator('.pad')).toHaveCount(0);
  await expect(page.locator('.video-toggle')).toBeVisible();

  // TAB音で再生できる
  await page.getByRole('button', { name: 'TAB音' }).click();
  await page.locator('.play-btn').click();
  await expect(page.locator('.play-btn')).toHaveText('■ 停止');
  await page.locator('.play-btn').click();

  // 自分のアプリに追加 → 自分の曲（編集できる）として開く
  await page.getByRole('button', { name: '自分のアプリに追加' }).click();
  await expect(page).toHaveURL(/\/#\/song\//);
  await expect(page.locator('.song-page.is-shared')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '曲のメニュー' })).toBeVisible();
  await expect(page.locator('.header-title-main')).toHaveText('届いた曲');
  await expect(page.locator('.save-saved')).toHaveCount(1); // 狭い画面では表示されないため、存在だけ確かめる

  // 編集しても共有元（サーバー）は変わらない
  await tapCell(page, 4, 0, 5);
  await pressFret(page, '7');
  await expect(page.locator('.save-saved')).toHaveCount(1); // 狭い画面では表示されないため、存在だけ確かめる
  await closePad(page);
  expect(JSON.stringify(store.get('abcDEF123')!.song)).toBe(original);

  // 同じリンクをもう一度開くと「追加済み」
  await page.goto('/s/abcDEF123');
  await expect(page.getByRole('button', { name: '追加済みの曲を開く' })).toBeVisible();
  await page.getByRole('button', { name: '追加済みの曲を開く' }).click();
  await expect(page).toHaveURL(/\/#\/song\//);
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  await expect(page.locator('.song-card', { hasText: '届いた曲' })).toHaveCount(1);
});

test('曲一覧の「リンクから追加」で共有リンクを開ける・無いリンクはエラー表示', async ({ page }) => {
  const store = new Map<string, Stored>();
  const now = Date.now();
  store.set('linkSong01', { song: sharedFixture('リンクの曲'), token: 't', createdAt: now, updatedAt: now });
  await fakeShareApi(page, store);
  await openApp(page);

  await page.getByRole('button', { name: 'リンクから追加' }).click();
  const sheet = page.getByRole('dialog', { name: 'リンクから追加' });
  const box = sheet.getByRole('textbox', { name: '共有リンク' });
  await box.fill('こんにちは');
  await expect(sheet.getByText('共有リンクの形ではありません')).toBeVisible();
  await expect(sheet.getByRole('button', { name: '開く' })).toBeDisabled();
  await box.fill('https://tab-sync.example.workers.dev/s/linkSong01');
  await sheet.getByRole('button', { name: '開く' }).click();
  await expect(page).toHaveURL(/\/s\/linkSong01$/);
  await expect(page.locator('.header-title-main')).toHaveText('リンクの曲');

  // ← で曲一覧に戻れる
  await page.getByRole('button', { name: 'TAB Sync の曲一覧へ' }).click();
  await expect(page.locator('.fab')).toBeVisible();

  // 止められた（無い）共有リンク
  await page.goto('/s/nothing999');
  await expect(page.getByRole('alert')).toContainText('見つかりません');
});

/** 2台目の端末（別のブラウザのコンテキスト = 保存場所も別） */
async function secondDevice(browser: Browser, testInfo: TestInfo, store: Map<string, StoredLive>): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: { width: 393, height: 852 } });
  await preparePage(ctx);
  await fakeLiveApi(ctx, store);
  return ctx.newPage();
}

test('連動共有: 編集もできる共有で、お互いの変更が反映される・閲覧のみに切り替え・停止', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const store = new Map<string, StoredLive>();
  await fakeLiveApi(page, store);

  // オーナー（1台目）: 曲を作って「編集もできる」連動リンクを作る
  await openApp(page);
  await createSongViaUI(page, { title: '連動する曲' });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');
  await waitSaved(page);
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有する' }).click();
  const sheet = page.getByRole('dialog', { name: '共有' });
  await sheet.getByRole('button', { name: '編集もできる' }).click();
  await sheet.getByRole('button', { name: '連動リンクを作る' }).click();
  const url = await sheet.getByRole('textbox', { name: '共有リンク' }).inputValue();
  expect(url).toMatch(/\/l\/live[0-9a-z]+$/);
  const shareId = url.split('/l/')[1];
  await page.keyboard.press('Escape');
  await closePad(page);

  // 相手（2台目）: リンクを開いて「自分のアプリに追加（連動）」
  const other = await secondDevice(browser, testInfo, store);
  await other.goto(`/l/${shareId}`);
  await expect(other.locator('.shared-bar')).toContainText('編集もできる連動共有');
  await other.getByRole('button', { name: '自分のアプリに追加（連動）' }).click();
  await expect(other).toHaveURL(/\/#\/song\//);
  await expect.poll(() => fretsIn(other, 0)).toEqual([{ cell: 0, string: 5, text: '3' }]);

  // 相手が直す → サーバーへ送られ、オーナーの曲にも入る
  await tapCell(other, 1, 0, 4);
  await pressFret(other, '7');
  await expect.poll(() => store.get(shareId)!.version, { timeout: 10_000 }).toBe(2);
  await syncNow(page);
  await expect.poll(() => fretsIn(page, 1), { timeout: 10_000 }).toEqual([{ cell: 0, string: 4, text: '7' }]);

  // オーナーが直す → 相手の曲にも入る（相手の変更は残ったまま）
  await openPadAndInput(page, 2, '5');
  await expect.poll(() => store.get(shareId)!.version, { timeout: 10_000 }).toBe(3);
  await syncNow(other);
  await expect.poll(() => fretsIn(other, 2), { timeout: 10_000 }).toEqual([{ cell: 0, string: 5, text: '5' }]);
  expect(await fretsIn(other, 1)).toEqual([{ cell: 0, string: 4, text: '7' }]);

  // 閲覧のみに切り替える → 相手は見るだけになる
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有（連動共有中）' }).click();
  await sheet.getByRole('button', { name: '閲覧のみ' }).click();
  await expect.poll(() => store.get(shareId)!.access).toBe('view');
  await page.keyboard.press('Escape');
  await syncNow(other);
  await expect(other.locator('.header-title-sub')).toContainText('閲覧のみ', { timeout: 10_000 });
  await expect(other.locator('.pad')).toHaveCount(0);
  await expect(other.locator('.bar-menu')).toHaveCount(0);

  // オーナーが連動共有をやめる → 相手の曲は残り、ふつうの曲になる
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有（連動共有中）' }).click();
  page.once('dialog', (d) => void d.accept());
  await sheet.getByRole('button', { name: '連動共有をやめる' }).click();
  await expect(sheet.getByRole('button', { name: '連動リンクを作る' })).toBeVisible();
  expect(store.has(shareId)).toBe(false);
  await syncNow(other);
  await expect(other.locator('.header-title-sub')).not.toContainText('閲覧のみ', { timeout: 10_000 });
  await expect(other.locator('.pad-collapsed, .pad')).not.toHaveCount(0);
  expect(await fretsIn(other, 2)).toEqual([{ cell: 0, string: 5, text: '5' }]);
  await other.context().close();
});

test('連動共有: 直したら、相手の画面にすぐ反映される（即時反映）', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const store = new Map<string, StoredLive>();
  await fakeLiveApi(page, store);

  await openApp(page);
  await createSongViaUI(page, { title: 'すぐ反映される曲' });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');
  await waitSaved(page);
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有する' }).click();
  const sheet = page.getByRole('dialog', { name: '共有' });
  await sheet.getByRole('button', { name: '編集もできる' }).click();
  await sheet.getByRole('button', { name: '連動リンクを作る' }).click();
  const shareId = (await sheet.getByRole('textbox', { name: '共有リンク' }).inputValue()).split('/l/')[1];
  await page.keyboard.press('Escape');
  await closePad(page);

  // 見るだけの画面（/l/<id>）と、追加した相手の画面の両方に、定期的な確認（10秒）を待たずに届く
  const viewer = await secondDevice(browser, testInfo, store);
  await viewer.goto(`/l/${shareId}`);
  await expect.poll(() => fretsIn(viewer, 0)).toEqual([{ cell: 0, string: 5, text: '3' }]);
  const other = await secondDevice(browser, testInfo, store);
  await other.goto(`/l/${shareId}`);
  await other.getByRole('button', { name: '自分のアプリに追加（連動）' }).click();
  await expect(other).toHaveURL(/\/#\/song\//);
  await expect.poll(() => fretsIn(other, 0)).toEqual([{ cell: 0, string: 5, text: '3' }]);

  // 相手が直す → オーナーと見るだけの画面に、すぐ入る
  await tapCell(other, 1, 0, 4);
  await pressFret(other, '7');
  await expect.poll(() => store.get(shareId)!.version, { timeout: 5_000 }).toBe(2);
  await expect.poll(() => fretsIn(page, 1), { timeout: 4_000 }).toEqual([{ cell: 0, string: 4, text: '7' }]);
  await expect.poll(() => fretsIn(viewer, 1), { timeout: 4_000 }).toEqual([{ cell: 0, string: 4, text: '7' }]);

  // オーナーが直す → 相手にすぐ入る
  await openPadAndInput(page, 2, '5');
  await expect.poll(() => store.get(shareId)!.version, { timeout: 5_000 }).toBe(3);
  await expect.poll(() => fretsIn(other, 2), { timeout: 4_000 }).toEqual([{ cell: 0, string: 5, text: '5' }]);

  // 閲覧のみに切り替え → 相手はすぐ見るだけになる
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有（連動共有中）' }).click();
  await sheet.getByRole('button', { name: '閲覧のみ' }).click();
  await expect(other.locator('.header-title-sub')).toContainText('閲覧のみ', { timeout: 4_000 });
  await viewer.context().close();
  await other.context().close();
});

test('連動共有: 以前の版に戻せる', async ({ page }) => {
  const store = new Map<string, StoredLive>();
  await fakeLiveApi(page, store);
  await openApp(page);
  await createSongViaUI(page, { title: '戻す曲' });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');
  await waitSaved(page);
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有する' }).click();
  const sheet = page.getByRole('dialog', { name: '共有' });
  await sheet.getByRole('button', { name: '連動リンクを作る' }).click();
  await expect(sheet.getByRole('textbox', { name: '共有リンク' })).toBeVisible();
  const [shareId] = [...store.keys()];
  await page.keyboard.press('Escape');

  await tapCell(page, 0, 0, 5);
  await pressFret(page, '9');
  await expect.poll(() => store.get(shareId)!.version, { timeout: 10_000 }).toBe(2);
  expect(await fretsIn(page, 0)).toEqual([{ cell: 0, string: 5, text: '9' }]);

  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: '共有（連動共有中）' }).click();
  await sheet.getByRole('button', { name: '以前の版に戻す' }).click();
  page.once('dialog', (d) => void d.accept());
  await sheet.locator('.history-item').first().click();
  await expect.poll(() => store.get(shareId)!.version, { timeout: 10_000 }).toBe(3);
  await page.keyboard.press('Escape');
  await expect.poll(() => fretsIn(page, 0)).toEqual([{ cell: 0, string: 5, text: '3' }]);
});

/** パッドを開いて、小節 mi の最初のマス（6弦）に入れる */
async function openPadAndInput(page: Page, mi: number, fret: string): Promise<void> {
  await tapCell(page, mi, 0, 5);
  await pressFret(page, fret);
}
