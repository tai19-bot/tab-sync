/**
 * バックアップ: 設定 → 全曲を書き出す（ダウンロード）→ 別のブラウザ（まっさらな保存領域）で読み込む
 */
import { readFile } from 'node:fs/promises';
import { createSongViaUI, expect, openApp, preparePage, pressFret, tapCell, test, waitSaved } from './helpers';

test('全曲を書き出して、別のブラウザで読み込むと曲が戻る', async ({ page, browser }, testInfo) => {
  // ブラウザを2つ使うので、ほかのテストと並列で動くと60秒近くかかることがある
  test.setTimeout(120_000);
  await openApp(page);
  // 書き出し前は「まだバックアップがありません」の案内が出る
  await createSongViaUI(page, { title: 'バックアップ曲A' });
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '5');
  await waitSaved(page);
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  await createSongViaUI(page, { title: 'バックアップ曲B' });
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  await expect(page.locator('.song-card')).toHaveCount(2);
  await expect(page.locator('.notice')).toContainText('まだバックアップがありません');

  // 設定 → 全曲を書き出す
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定' });
  await expect(settings).toBeVisible();
  await expect(settings).toContainText('最終バックアップ: なし');
  const downloadPromise = page.waitForEvent('download');
  await settings.getByRole('button', { name: '全曲を書き出す' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^tab-sync-backup-\d{8}-\d{4}\.json$/);
  const file = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(file);

  const json = JSON.parse(await readFile(file, 'utf8'));
  expect(json.app).toBe('tab-sync');
  expect(json.songs.map((s: { title: string }) => s.title).sort()).toEqual(['バックアップ曲A', 'バックアップ曲B']);

  // 書き出したので最終バックアップが記録され、一覧の案内も消える
  await expect(settings).not.toContainText('最終バックアップ: なし');
  await settings.getByRole('button', { name: '閉じる' }).click();
  await expect(page.locator('.notice')).toHaveCount(0);

  // 別のブラウザ（保存領域が空）で読み込む
  const ctx2 = await browser.newContext({ viewport: page.viewportSize()! });
  await preparePage(ctx2);
  const page2 = await ctx2.newPage();
  try {
    await openApp(page2);
    await expect(page2.locator('.empty')).toContainText('まだ曲がありません');
    await page2.locator('input[type="file"]').setInputFiles(file);
    await expect(page2.locator('.toast')).toContainText('2曲を読み込みました');
    await expect(page2.locator('.song-card')).toHaveCount(2);
    await expect(page2.locator('.song-card', { hasText: 'バックアップ曲A' })).toBeVisible();

    // 中身（入れたフレット）も戻っている
    await page2.locator('.song-card', { hasText: 'バックアップ曲A' }).locator('.song-card-main').click();
    await expect(page2.locator('.seg[data-mi="0"] .fret')).toHaveText('5');

    // 再読み込みしても残る（IndexedDB に保存されている）
    await page2.reload();
    await expect(page2.locator('.header-title-main')).toHaveText('バックアップ曲A');
    await expect(page2.locator('.seg[data-mi="0"] .fret')).toHaveText('5');
  } finally {
    await ctx2.close();
  }
});
