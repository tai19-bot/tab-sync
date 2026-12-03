/**
 * TAB音（内蔵の音源）の再生: 開始・停止、再生位置の小節が進む、再生中のシンプル表示（is-focus / 詰めた表示）
 */
import { closePad, createSongViaUI, expect, openApp, pressFret, tapCell, test } from './helpers';

test('TAB音の再生: 小節が進み、再生中は表示がシンプルになり、停止で元に戻る', async ({ page }) => {
  await openApp(page);
  await createSongViaUI(page, { title: '再生テスト', bpm: 120 });

  // 音を少し入れておく（2・1小節目。最後に1小節目に入れて、カーソル＝再生開始位置を1小節目にする）
  await tapCell(page, 1, 0, 4);
  await pressFret(page, '2');
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '3');

  await closePad(page);
  const songPage = page.locator('.song-page');
  const play = page.locator('.play-btn');
  const songMenu = page.getByRole('button', { name: '曲のメニュー' });
  const flow = page.locator('.flow-toggle');

  // 再生前
  await expect(play).toHaveText('▶ 1小節〜');
  await expect(songMenu).toBeVisible();
  await expect(flow).toBeVisible();
  await expect(songPage).not.toHaveClass(/is-focus/);

  await play.click();
  const started = Date.now();
  await expect(play).toHaveText('■ 停止');
  await expect(play).toHaveClass(/is-playing/);

  // 1小節目が光り、拍の帯が出る
  await expect(page.locator('.seg.is-playing[data-mi="0"]')).toBeVisible();
  await expect(page.locator('.play-beat')).toHaveCount(1);

  // 再生中のシンプル表示: 曲のメニュー・表示切り替えは隠れ、TAB は詰めた表示
  await expect(songPage).toHaveClass(/is-focus/);
  await expect(songMenu).toBeHidden();
  await expect(flow).toBeHidden();
  await expect(page.locator('.tab-view')).toHaveClass(/is-dense/);
  await expect(page.locator('.pad-collapsed')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '＋1小節' })).toHaveCount(0);
  // 今の位置（小節・拍）が出る
  await expect(page.locator('.pos-bar b')).toHaveText(/^[12]$/);

  // BPM 120 の 4/4 → 1小節 = 2秒。2〜3秒で2小節目へ進む
  await expect(page.locator('.seg.is-playing[data-mi="1"]')).toBeVisible({ timeout: 5_000 });
  const elapsed = (Date.now() - started) / 1000;
  expect(elapsed).toBeGreaterThan(1.5);
  expect(elapsed).toBeLessThan(4);
  await expect(page.locator('.seg.is-playing')).toHaveCount(1);
  await expect(page.locator('.pos-bar b')).toHaveText('2');

  // 停止 → すべて元に戻る
  await play.click();
  await expect(play).toHaveText(/^▶ \d+小節〜$/);
  await expect(play).not.toHaveClass(/is-playing/);
  await expect(page.locator('.seg.is-playing')).toHaveCount(0);
  await expect(page.locator('.play-beat')).toHaveCount(0);
  await expect(songPage).not.toHaveClass(/is-focus/);
  await expect(songMenu).toBeVisible();
  await expect(flow).toBeVisible();
  await expect(page.locator('.tab-view')).not.toHaveClass(/is-dense/);
  await expect(page.locator('.pad-collapsed')).toBeVisible();
});

test('入力パッドを開いたまま再生: is-focus だが詰めた表示にはならない', async ({ page }) => {
  await openApp(page);
  await createSongViaUI(page, { title: '再生テスト2', bpm: 200 });
  await expect(page.locator('.fret-grid')).toBeVisible();

  await page.locator('.play-btn').click();
  await expect(page.locator('.seg.is-playing[data-mi="0"]')).toBeVisible();
  await expect(page.locator('.song-page')).toHaveClass(/is-focus/);
  await expect(page.locator('.tab-view')).not.toHaveClass(/is-dense/);
  await expect(page.locator('.fret-grid')).toBeVisible();
  // BPM 200 → 1小節 1.2秒
  await expect(page.locator('.seg.is-playing[data-mi="1"]')).toBeVisible({ timeout: 4_000 });

  await page.locator('.play-btn').click();
  await expect(page.locator('.seg.is-playing')).toHaveCount(0);
  await expect(page.locator('.song-page')).not.toHaveClass(/is-focus/);
});
