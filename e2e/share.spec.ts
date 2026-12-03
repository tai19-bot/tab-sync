/**
 * リンクで共有: 共有リンクを作る・内容を反映する・やめる / 共有リンクで見る（見るだけ）/ 自分のアプリに追加 / リンクから追加。
 * サーバー（/api/shares）はテスト内の偽物（helpers の fakeShareApi）で置き換える。
 */
import {
  closePad,
  createSongViaUI,
  expect,
  fakeShareApi,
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

test('共有リンクを作り、編集を反映し、共有をやめる', async ({ page }) => {
  const store = new Map<string, Stored>();
  await fakeShareApi(page, store);
  await openApp(page);
  await createSongViaUI(page, { title: '共有する曲' });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');
  await waitSaved(page);

  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: 'リンクで共有する' }).click();
  const sheet = page.getByRole('dialog', { name: 'リンクで共有' });
  await sheet.getByRole('button', { name: '共有リンクを作る' }).click();

  const urlBox = sheet.getByRole('textbox', { name: '共有リンク' });
  await expect(urlBox).toHaveValue(/\/s\/share0000$/);
  await expect(sheet.getByText('リンク先は最新の内容です')).toBeVisible();
  expect(store.size).toBe(1);
  expect((store.get('share0000')!.song as { title: string }).title).toBe('共有する曲');

  // 編集すると「まだ反映されていない」と出て、反映できる
  await page.keyboard.press('Escape');
  await tapCell(page, 0, 1, 5);
  await pressFret(page, '5');
  await waitSaved(page);
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: 'リンクで共有（共有中）' }).click();
  await expect(sheet.getByText('まだリンク先に反映されていません')).toBeVisible();
  const before = store.get('share0000')!.updatedAt;
  await sheet.getByRole('button', { name: '反映する' }).click();
  await expect(sheet.getByText('リンク先は最新の内容です')).toBeVisible();
  expect(store.get('share0000')!.updatedAt).toBeGreaterThanOrEqual(before);
  const sharedEvents = (store.get('share0000')!.song as { measures: { events: unknown[] }[] }).measures[0].events;
  expect(sharedEvents.length).toBe(2);

  // 曲一覧に「共有中」
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  await expect(page.locator('.song-card', { hasText: '共有する曲' }).locator('.share-pill')).toHaveText('共有中');

  // 共有をやめる
  await page.locator('.song-card', { hasText: '共有する曲' }).locator('.song-card-main').click();
  await page.getByRole('button', { name: '曲のメニュー' }).click();
  await page.getByRole('button', { name: 'リンクで共有（共有中）' }).click();
  page.once('dialog', (d) => void d.accept());
  await sheet.getByRole('button', { name: '共有をやめる' }).click();
  await expect(sheet.getByRole('button', { name: '共有リンクを作る' })).toBeVisible();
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
