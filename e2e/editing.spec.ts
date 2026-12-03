/**
 * 入力まわり: マスのタップ・フレット入力・カーソルの自動移動・元に戻す/やり直し・保存（再読み込み）・
 * コード入力・小節メニュー（分割数・テンポ変更・小節の長さ）
 */
import {
  closeSheet,
  createSongViaUI,
  cursorPos,
  expect,
  fretsIn,
  openApp,
  openMeasureMenu,
  pressFret,
  tapCell,
  tapChordRow,
  test,
  waitSaved,
} from './helpers';

test('フレット入力・カーソル移動・元に戻す/やり直し・再読み込みで残る', async ({ page }) => {
  await openApp(page);
  await createSongViaUI(page, { title: '入力テスト' });

  // 曲を開いた直後: 入力パッドが開いていて、カーソルは1小節目の頭・6弦
  await expect(page.locator('.fret-grid')).toBeVisible();
  expect(await cursorPos(page)).toEqual({ mi: 0, cell: 0, string: 5 });

  // 2小節目の3マス目・6弦をタップ → カーソルがそこへ
  await tapCell(page, 1, 2, 5);
  await expect.poll(() => cursorPos(page)).toEqual({ mi: 1, cell: 2, string: 5 });

  // 3 を入れる → 6弦に「3」。カーソルは隣の弦（5弦）へ（初期設定「和音」）
  await pressFret(page, '3');
  await expect.poll(() => fretsIn(page, 1)).toEqual([{ cell: 2, string: 5, text: '3' }]);
  expect(await cursorPos(page)).toEqual({ mi: 1, cell: 2, string: 4 });

  // 5 を入れる → 5弦に「5」、カーソルは4弦へ
  await pressFret(page, '5');
  await expect.poll(async () => (await fretsIn(page, 1)).length).toBe(2);
  expect(await fretsIn(page, 1)).toContainEqual({ cell: 2, string: 4, text: '5' });
  expect(await cursorPos(page)).toEqual({ mi: 1, cell: 2, string: 3 });

  // × （ミュート）も入る
  await page.locator('.fret-grid .fret-btn', { hasText: '×' }).click();
  await expect(page.locator('.seg[data-mi="1"] .fret.is-mute')).toHaveText('×');

  // 矢印: 次のマス・1弦側へ
  await page.getByRole('button', { name: '次のマス' }).click();
  expect(await cursorPos(page)).toEqual({ mi: 1, cell: 3, string: 2 });
  await page.getByRole('button', { name: '1弦側へ' }).click();
  expect(await cursorPos(page)).toEqual({ mi: 1, cell: 3, string: 1 });
  await page.getByRole('button', { name: '前のマス' }).click();
  await page.getByRole('button', { name: '6弦側へ' }).click();
  expect(await cursorPos(page)).toEqual({ mi: 1, cell: 2, string: 2 });

  // 元に戻す（×が消える）→ もう一度（5が消える）→ やり直し（5が戻る）
  const undo = page.locator('.pad-controls').getByRole('button', { name: '元に戻す' });
  const redo = page.locator('.pad-controls').getByRole('button', { name: 'やり直し' });
  await expect(redo).toBeDisabled();
  await undo.click();
  await expect(page.locator('.seg[data-mi="1"] .fret.is-mute')).toHaveCount(0);
  await undo.click();
  await expect.poll(() => fretsIn(page, 1)).toEqual([{ cell: 2, string: 5, text: '3' }]);
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect.poll(async () => (await fretsIn(page, 1)).length).toBe(2);
  expect(await fretsIn(page, 1)).toContainEqual({ cell: 2, string: 4, text: '5' });

  // 保存されるのを待ってから再読み込み → 同じ曲・同じ内容
  await waitSaved(page);
  await page.reload();
  await expect(page.locator('.header-title-main')).toHaveText('入力テスト');
  await expect.poll(async () => (await fretsIn(page, 1)).sort((a, b) => a.string - b.string)).toEqual([
    { cell: 2, string: 4, text: '5' },
    { cell: 2, string: 5, text: '3' },
  ]);

  // 一覧に戻っても曲が残っている
  await page.getByRole('button', { name: '曲一覧へ' }).click();
  await expect(page.locator('.song-card', { hasText: '入力テスト' })).toBeVisible();
});

test('コード入力: コード欄をタップ → コードパッドで組み立てて決定 → コード名が出る', async ({ page }) => {
  await openApp(page);
  await createSongViaUI(page, { title: 'コードテスト' });

  await tapChordRow(page, 0, 0);
  const pad = page.locator('.chord-pad');
  await expect(pad).toBeVisible();
  await expect(pad.locator('.chord-pad-title')).toContainText('1小節目');

  await pad.locator('.root-btn', { hasText: /^A$/ }).click();
  await pad.locator('.q-btn', { hasText: /^m$/ }).click();
  await expect(pad.locator('.chord-preview')).toHaveText('Am');
  await pad.getByRole('button', { name: /決定/ }).click();

  await expect(page.locator('.seg[data-mi="0"] .chord-label')).toHaveText('Am');
  // 決定すると次の小節の頭へ進む
  await expect(pad.locator('.chord-pad-title')).toContainText('2小節目');

  // 2小節目の3拍目に G7（最近使ったコードのボタンも出る）
  await expect(pad.locator('.recent-chords .chip', { hasText: 'Am' })).toBeVisible();
  await tapChordRow(page, 1, 2);
  await expect(pad.locator('.chord-pad-title')).toContainText('2小節目');
  await pad.locator('.root-btn', { hasText: /^G$/ }).click();
  await pad.locator('.q-btn', { hasText: /^7$/ }).click();
  await pad.getByRole('button', { name: /決定/ }).click();
  await expect(page.locator('.seg[data-mi="1"] .chord-label')).toHaveText('G7');

  // 完了で TAB 入力（フレットパッド）に戻る
  await pad.getByRole('button', { name: 'コード入力を終えてTAB入力に戻る' }).click();
  await expect(page.locator('.chord-pad')).toHaveCount(0);
  await expect(page.locator('.fret-grid')).toBeVisible();

  await waitSaved(page);
  await page.reload();
  await expect(page.locator('.seg[data-mi="0"] .chord-label')).toHaveText('Am');
  await expect(page.locator('.seg[data-mi="1"] .chord-label')).toHaveText('G7');
});

test('小節メニュー: 分割数・テンポ変更・1小節目を1拍（弱起）', async ({ page }) => {
  await openApp(page);
  await createSongViaUI(page, { title: '小節メニューテスト' });

  // 1小節目の2拍目に音を入れておく（短くすると消える音）
  await tapCell(page, 0, 1, 5);
  await pressFret(page, '7');
  await expect.poll(async () => (await fretsIn(page, 0)).length).toBe(1);

  // 分割数: 4 → 8（マスが8つ）
  const seg0 = page.locator('.seg[data-mi="0"]');
  await expect(seg0.locator('.grid-line')).toHaveCount(3);
  let sheet = await openMeasureMenu(page, 0);
  await sheet.locator('.field', { hasText: '分割数' }).getByRole('button', { name: /8分/ }).click();
  await expect(sheet.locator('.field', { hasText: '分割数' }).locator('button.is-on')).toContainText('8');
  await closeSheet(page);
  await expect(seg0.locator('.grid-line')).toHaveCount(7);
  // 2拍目の音は 8分割の3マス目に残る
  expect(await fretsIn(page, 0)).toEqual([{ cell: 2, string: 5, text: '7' }]);

  // テンポ変更: 3小節目から BPM 90 → 「♩=90」の印、ヘッダーに「変化あり」
  sheet = await openMeasureMenu(page, 2);
  const tempo = sheet.locator('.field', { hasText: 'この小節からBPMを変える' });
  await tempo.getByRole('textbox', { name: 'BPM' }).fill('90');
  await tempo.getByRole('button', { name: '設定' }).click();
  await expect(tempo.getByRole('button', { name: '変更を取り消す' })).toBeVisible();
  await closeSheet(page);
  await expect(page.locator('.seg[data-mi="2"] .tempo-mark')).toHaveText('♩=90');
  await expect(page.locator('.header-title-sub')).toContainText('変化あり');

  // 1小節目を1拍に（2拍目の音がはみ出す → 確認ダイアログで OK）
  sheet = await openMeasureMenu(page, 0);
  page.once('dialog', (d) => void d.accept());
  await sheet.locator('.field', { hasText: '小節の長さ' }).getByRole('button', { name: /^1拍/ }).click();
  await closeSheet(page);
  await expect(seg0).toHaveAttribute('data-to', '4');
  await expect(seg0.locator('.len-mark')).toHaveText('1拍');
  expect(await fretsIn(page, 0)).toEqual([]);

  // 再読み込みしても残る
  await waitSaved(page);
  await page.reload();
  await expect(page.locator('.seg[data-mi="0"]')).toHaveAttribute('data-to', '4');
  await expect(page.locator('.seg[data-mi="0"] .len-mark')).toHaveText('1拍');
  await expect(page.locator('.seg[data-mi="2"] .tempo-mark')).toHaveText('♩=90');
});

test('奏法: 音に付ける・外す・数字の無いマスには付けられない・再読み込みで残る', async ({ page }) => {
  await openApp(page);
  await createSongViaUI(page, { title: '奏法テスト' });
  const techBtn = page.locator('.pad-controls').getByRole('button', { name: /奏法（/ });
  const seg = page.locator('.seg[data-mi="0"]');

  // 6弦に 5 → 7
  await tapCell(page, 0, 0, 5);
  await pressFret(page, '5');
  await tapCell(page, 0, 1, 5);
  await pressFret(page, '7');

  // 7 にハンマリング → 数字の左に「h」。付けたら数字の入力に戻る
  await tapCell(page, 0, 1, 5);
  await techBtn.click();
  await expect(page.locator('.tech-hint')).toContainText('6弦の「7」');
  await page.locator('.tech-grid').getByRole('button', { name: 'ハンマリング' }).click();
  await expect(page.locator('.fret-grid')).toBeVisible();
  await expect(seg.locator('.fret[data-tech="hammer"]')).toHaveText('7');
  await expect(seg.locator('.tech-mark.is-before')).toHaveText('h');

  // もう一度同じ奏法を押すと外れる
  await techBtn.click();
  const hammer = page.locator('.tech-grid').getByRole('button', { name: 'ハンマリング' });
  await expect(hammer).toHaveClass(/is-current/);
  await hammer.click();
  await expect(seg.locator('.fret[data-tech]')).toHaveCount(0);
  await expect(seg.locator('.tech-mark')).toHaveCount(0);

  // ハーモニクス → <7>
  await techBtn.click();
  await page.locator('.tech-grid').getByRole('button', { name: 'ハーモニクス' }).click();
  await expect(seg.locator('.fret[data-tech="harmonic"]')).toHaveText('<7>');

  // 元に戻す・やり直しも効く
  await page.locator('.pad-controls').getByRole('button', { name: '元に戻す' }).click();
  await expect(seg.locator('.fret[data-tech]')).toHaveCount(0);
  await page.locator('.pad-controls').getByRole('button', { name: 'やり直し' }).click();
  await expect(seg.locator('.fret[data-tech="harmonic"]')).toHaveText('<7>');

  // 数字の無いマスでは押せない
  await tapCell(page, 0, 2, 5);
  await techBtn.click();
  await expect(page.locator('.tech-hint')).toHaveText('数字の入ったマスを選んでください');
  await expect(page.locator('.tech-grid').getByRole('button', { name: 'ビブラート' })).toBeDisabled();
  await page.locator('.pad-controls').getByRole('button', { name: '数字の入力に戻る' }).click();

  // 保存して再読み込みしても残る
  await waitSaved(page);
  await page.reload();
  await expect(page.locator('.seg[data-mi="0"] .fret[data-tech="harmonic"]')).toHaveText('<7>');
});
