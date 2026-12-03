/**
 * ボタンの重なり・間隔の検査（iPhone での押し間違い対策）。
 * 5つの画面サイズごとに、画面の状態（曲一覧・設定・各パッド・小節メニュー・横に流す・再生中・動画の曲）を
 * 順に作って e2e/tap-audit.ts の検査を実行する。
 * 失敗したときは「どの画面サイズ・どの状態で・どのボタンとどのボタンが」を一覧で出す。
 *
 * 速さのため、画面サイズごとに1つのページで状態を順に切り替える（状態ごとにページを読み込み直さない）。
 * 状態ごとの結果は test.step と expect.soft で分けて報告する（1つの状態で失敗しても残りも検査する）。
 */
import type { Page, TestInfo } from '@playwright/test';
import {
  closePad,
  closeSheet,
  expect,
  fakeLiveApi,
  fakeShareApi,
  fakeSyncApi,
  importBackup,
  makeBackup,
  openApp,
  openMeasureMenu,
  openPad,
  openSongFromList,
  richSong,
  settle,
  tapChordRow,
  test,
} from './helpers';
import { auditScrolling, auditTapTargets, type Violation } from './tap-audit';

// 検査は page.evaluate を何十回も呼ぶので、トレース（毎回 DOM を記録する）は切って速くする
test.use({ trace: 'off' });

const VIEWPORTS = [
  { key: 'iphone-portrait', name: 'iPhone 縦 393×852', width: 393, height: 852, dsf: 3 },
  { key: 'iphone-landscape', name: 'iPhone 横 852×393', width: 852, height: 393, dsf: 3 },
  { key: 'iphone-se', name: 'iPhone SE 375×667', width: 375, height: 667, dsf: 2 },
  { key: 'ipad-portrait', name: 'iPad 縦 820×1180', width: 820, height: 1180, dsf: 2 },
  { key: 'ipad-landscape', name: 'iPad 横 1180×820', width: 1180, height: 820, dsf: 2 },
] as const;
type VpKey = (typeof VIEWPORTS)[number]['key'];

const SYNTH = 'タップ検証（TAB音）';
const VIDEO = 'タップ検証（動画）';
const VIDEO_REF = { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' };

/** 曲一覧に検査用の2曲（TAB音の曲・動画の曲。セクション・テンポ変更・弱起・16分割・コードあり）を読み込む */
async function loadFixture(page: Page): Promise<void> {
  await fakeShareApi(page, new Map());
  await fakeLiveApi(page, new Map());
  await fakeSyncApi(page, new Map());
  await openApp(page);
  await importBackup(page, makeBackup([richSong(SYNTH), richSong(VIDEO, VIDEO_REF)]), [SYNTH, VIDEO]);
}

async function openVideoSong(page: Page): Promise<void> {
  await openSongFromList(page, VIDEO);
  // YouTube への通信は止めているので、少し待つとエラーの案内が出る（出なくても検査はする）
  await page.locator('.video-error').waitFor({ timeout: 8_000 }).catch(() => undefined);
}

interface State {
  key: string;
  name: string;
  /** 1つ前の状態（の leave の後）から、この状態にする */
  enter: (page: Page) => Promise<void>;
  /** 次の状態のために戻す */
  leave?: (page: Page) => Promise<void>;
  /** 動かしながら検査するスクロール枠（null = 今の状態だけ） */
  scroll: string | null;
}

/** この順に切り替えながら検査する */
const STATES: State[] = [
  { key: 'list', name: '曲一覧', enter: async () => {}, scroll: '.list-scroll' },
  {
    key: 'settings',
    name: '設定シート（曲一覧から）',
    enter: async (page) => {
      await page.getByRole('button', { name: '設定', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '設定' })).toBeVisible();
    },
    leave: closeSheet,
    scroll: '.sheet',
  },
  {
    key: 'fret-pad',
    name: '曲の画面・フレットパッドを開いている',
    enter: async (page) => {
      await openSongFromList(page, SYNTH);
      await expect(page.locator('.fret-grid')).toBeVisible();
    },
    scroll: '.tab-scroll',
  },
  {
    key: 'chord-pad',
    name: '曲の画面・コードパッドを開いている',
    enter: async (page) => {
      await tapChordRow(page, 1, 0); // コードが入っている位置（削除ボタンも出る）
      await expect(page.locator('.chord-pad')).toBeVisible();
    },
    leave: async (page) => {
      await page.getByRole('button', { name: 'コード入力を終えてTAB入力に戻る' }).click();
      await expect(page.locator('.fret-grid')).toBeVisible();
    },
    scroll: '.tab-scroll',
  },
  {
    key: 'tech-panel',
    name: '入力パッドの「奏法」を開いている',
    enter: async (page) => {
      await page.locator('.pad-controls').getByRole('button', { name: /奏法/ }).click();
      await expect(page.locator('.tech-grid')).toBeVisible();
    },
    leave: async (page) => {
      await page.locator('.pad-controls').getByRole('button', { name: /数字の入力に戻る/ }).click();
      await expect(page.locator('.fret-grid')).toBeVisible();
    },
    scroll: '.tab-scroll',
  },
  {
    key: 'measure-menu',
    name: '小節メニュー（シート）',
    // テンポ変更・セクション名のある小節（「変更を取り消す」「解除」も出る）
    enter: (page) => openMeasureMenu(page, 1).then(() => undefined),
    leave: closeSheet,
    scroll: '.sheet',
  },
  {
    key: 'flow-toggled',
    name: '表示切り替え（⇆/⇅）を押した後',
    enter: async (page) => {
      const wasHorizontal = await page.locator('.tab-view.is-horizontal').count();
      await page.locator('.flow-toggle').click();
      await expect(page.locator('.tab-view.is-horizontal')).toHaveCount(wasHorizontal ? 0 : 1);
    },
    leave: async (page) => {
      const wasHorizontal = await page.locator('.tab-view.is-horizontal').count();
      await page.locator('.flow-toggle').click();
      await expect(page.locator('.tab-view.is-horizontal')).toHaveCount(wasHorizontal ? 0 : 1);
    },
    scroll: '.tab-scroll',
  },
  { key: 'pad-closed', name: '曲の画面・入力パッドを閉じている', enter: closePad, scroll: '.tab-scroll' },
  {
    key: 'playing',
    name: 'TAB音を再生中（パッドを閉じて・シンプル表示）',
    enter: async (page) => {
      await page.locator('.play-btn').click();
      await expect(page.locator('.song-page.is-focus')).toBeVisible();
      await expect(page.locator('.seg.is-playing')).not.toHaveCount(0);
      await expect(page.locator('.tab-view.is-dense')).toBeVisible();
      await page.waitForTimeout(700); // 再生位置へのスクロールが落ち着くまで
    },
    leave: async (page) => {
      await page.locator('.play-btn').click();
      await expect(page.locator('.song-page.is-focus')).toHaveCount(0);
      await openPad(page);
    },
    scroll: null,
  },
  {
    key: 'video-pad',
    name: '動画の曲・フレットパッドを開いている',
    enter: async (page) => {
      await page.getByRole('button', { name: '曲一覧へ' }).click();
      await openVideoSong(page);
    },
    scroll: '.tab-scroll',
  },
  { key: 'video-pad-closed', name: '動画の曲・入力パッドを閉じている', enter: closePad, scroll: '.tab-scroll' },
  {
    key: 'share-sheet',
    name: '共有シート（連動リンクと固定リンクを作った後）',
    enter: async (page) => {
      await page.getByRole('button', { name: '曲のメニュー' }).click();
      await page.getByRole('button', { name: '共有する' }).click();
      const sheet = page.getByRole('dialog', { name: '共有' });
      await sheet.getByRole('button', { name: '連動リンクを作る' }).click();
      await expect(sheet.getByRole('button', { name: '連動共有をやめる' })).toBeVisible();
      await sheet.getByRole('button', { name: '今の内容で固定リンクを作る' }).click();
      await expect(sheet.locator('.snapshot-row')).toHaveCount(1);
    },
    leave: closeSheet,
    scroll: null,
  },
  {
    key: 'shared-view',
    name: '共有リンクで見ている曲（見るだけ）',
    enter: async (page) => {
      await page.goto('/s/share0000');
      await expect(page.locator('.song-page.is-shared')).toBeVisible();
      await page.locator('.video-error').waitFor({ timeout: 8_000 }).catch(() => undefined);
    },
    scroll: '.tab-scroll',
  },
  {
    key: 'link-sheet',
    name: '曲一覧の「リンクから追加」シート',
    enter: async (page) => {
      await page.getByRole('button', { name: 'TAB Sync の曲一覧へ' }).click();
      await page.getByRole('button', { name: 'リンクから追加' }).click();
      await expect(page.getByRole('dialog', { name: 'リンクから追加' })).toBeVisible();
    },
    leave: closeSheet,
    scroll: null,
  },
  {
    key: 'sync-sheet-start',
    name: '端末どうしの同期（始める前）',
    enter: async (page) => {
      await page.getByRole('button', { name: '設定', exact: true }).click();
      await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: '端末どうしの同期を開く' }).click();
      await expect(page.getByRole('dialog', { name: '端末どうしの同期' })).toBeVisible();
    },
    scroll: '.sheet',
  },
  {
    key: 'sync-sheet-joined',
    name: '端末どうしの同期（始めた後・同期リンク）',
    enter: async (page) => {
      const sheet = page.getByRole('dialog', { name: '端末どうしの同期' });
      await sheet.getByRole('button', { name: '同期を始める' }).click();
      await expect(sheet.getByRole('textbox', { name: '同期リンク', exact: true })).toBeVisible();
    },
    scroll: '.sheet',
  },
  {
    key: 'sync-sheet-qr',
    name: '端末どうしの同期（同期リンクのQRコードを表示）',
    enter: async (page) => {
      const sheet = page.getByRole('dialog', { name: '端末どうしの同期' });
      await sheet.getByRole('button', { name: 'QRコードを表示' }).click();
      await expect(sheet.getByRole('img', { name: '同期リンクのQRコード' })).toBeVisible();
    },
    leave: closeSheet,
    scroll: '.sheet',
  },
  {
    key: 'song-menu-sync',
    name: '曲一覧の曲のメニュー（「ほかの端末と同期」オン）',
    enter: async (page) => {
      await page.getByRole('button', { name: `${SYNTH}のメニュー` }).click();
      const sw = page.getByRole('switch', { name: 'ほかの端末と同期' });
      await sw.click();
      await expect(sw).toHaveAttribute('aria-checked', 'true');
    },
    leave: closeSheet,
    scroll: '.sheet',
  },
  {
    key: 'sync-history',
    name: '以前の版（同期）',
    enter: async (page) => {
      await openSongFromList(page, SYNTH);
      await page.getByRole('button', { name: '曲のメニュー' }).click();
      await page.getByRole('button', { name: '以前の版に戻す（同期）' }).click();
      await expect(page.getByRole('dialog', { name: '以前の版（同期）' })).toContainText('まだ以前の版はありません');
    },
    leave: async (page) => {
      await closeSheet(page);
      await page.getByRole('button', { name: '曲一覧へ' }).click();
      await expect(page.locator('.song-card', { hasText: SYNTH })).toBeVisible();
    },
    scroll: '.sheet',
  },
  {
    key: 'sync-sheet-trash',
    name: '端末どうしの同期（ごみ箱に曲がある）',
    enter: async (page) => {
      // 同期している曲を削除して、ごみ箱に入れる
      page.once('dialog', (d) => void d.accept());
      await page.getByRole('button', { name: `${SYNTH}のメニュー` }).click();
      await page.getByRole('button', { name: '削除', exact: true }).click();
      await expect(page.locator('.song-card', { hasText: SYNTH })).toHaveCount(0);
      await page.getByRole('button', { name: '設定', exact: true }).click();
      await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: '端末どうしの同期を開く' }).click();
      await expect(page.getByRole('dialog', { name: '端末どうしの同期' }).locator('.trash-row')).toHaveCount(1);
    },
    leave: closeSheet,
    scroll: '.sheet',
  },
  {
    key: 'sync-join',
    name: 'つなぐリンクを開いた画面（別の同期グループから切り替え）',
    enter: async (page) => {
      await page.goto(`/sync#otherGroup12.${'0'.repeat(64)}`);
      await expect(page.getByRole('button', { name: 'この端末をつなぐ' })).toBeVisible();
      await expect(page.locator('.sync-join')).toContainText('別の同期グループ');
    },
    scroll: null,
  },
];

/**
 * 実際に見つかった問題（アプリ側で直すまで「既知の問題」として扱う）。
 * - 通常の検査では、ここに当てはまる指摘だけを除いて合否を決める（ほかの新しい問題は今まで通り検出する）
 * - 問題ごと・画面サイズごとに test.fail() のテストを作り、「まだ問題が残っている」ことを確かめる。
 *   アプリ側で直ると、そのテストが「失敗するはずが成功した」と報告されるので、ここから消すこと。
 */
interface KnownIssue {
  id: string;
  title: string;
  viewports: readonly VpKey[];
  state: string;
  /** その状態を新しいページで直接作る */
  reach: (page: Page) => Promise<void>;
  match: (v: Violation) => boolean;
}

const ALL_VPS = VIEWPORTS.map((v) => v.key);

// 見つかった問題は 2026-12 にすべて修正済み（曲一覧の隙間・メニューの行の間隔・iPhone SE のはみ出し）。
// 新しく見つかって、すぐには直せない問題があれば、ここに追加して test.fail() で残っていることを確認する
const KNOWN_ISSUES: KnownIssue[] = [];

function knownFor(vpKey: string, stateKey: string): KnownIssue[] {
  return KNOWN_ISSUES.filter((k) => k.state === stateKey && (k.viewports as readonly string[]).includes(vpKey));
}

/** 今の画面を検査し、指摘の一覧（横はみ出しも1件として含める）を返す。結果はテストに添付する */
async function auditState(page: Page, st: State, vpName: string, testInfo: TestInfo): Promise<Violation[]> {
  await settle(page);
  const maxPositions = st.scroll === '.sheet' ? 20 : st.scroll === '.list-scroll' ? 10 : 5;
  const result = await auditScrolling(page, st.scroll, { maxPositions });
  const all: Violation[] = [
    ...(result.overflow ? [{ key: 'overflow', message: `[横はみ出し] ${result.overflow}` }] : []),
    ...result.violations,
  ];
  const report = [
    `画面: ${vpName} / 状態: ${st.name}`,
    `検査した数: ${result.checked}（スクロール位置ごとの合計）、一部が隠れていて飛ばした数: ${result.skippedClipped}`,
    ...all.map((v) => v.message),
  ].join('\n');
  await testInfo.attach(`${st.key}.txt`, { body: report, contentType: 'text/plain' });
  if (all.length) await testInfo.attach(`${st.key}.png`, { body: await page.screenshot(), contentType: 'image/png' });
  expect.soft(result.checked, `${st.name}: 検査対象のボタンが1つも見つからない`).toBeGreaterThan(0);
  return all;
}

for (const vp of VIEWPORTS) {
  test.describe(vp.name, () => {
    test.use({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.dsf,
      isMobile: true,
      hasTouch: true,
    });

    test(`全状態の検査（${STATES.length}状態）`, async ({ page }, testInfo) => {
      test.setTimeout(150_000);
      await loadFixture(page);
      for (const st of STATES) {
        await test.step(st.name, async () => {
          await st.enter(page);
          const all = await auditState(page, st, vp.name, testInfo);
          const known = knownFor(vp.key, st.key);
          for (const k of known) testInfo.annotations.push({ type: '既知の問題（除外して判定）', description: k.title });
          const unexpected = all.filter((v) => !known.some((k) => k.match(v)));
          expect
            .soft(unexpected.map((v) => v.message), `画面: ${vp.name} / 状態: ${st.name} で、ボタンの重なり・間隔の問題`)
            .toEqual([]);
          await st.leave?.(page);
        });
      }
    });

    for (const k of KNOWN_ISSUES.filter((k) => (k.viewports as readonly string[]).includes(vp.key))) {
      const st = STATES.find((s) => s.key === k.state)!;
      test(`既知の問題: ${k.title}`, async ({ page }, testInfo) => {
        await k.reach(page);
        const all = await auditState(page, st, vp.name, testInfo);
        // 画面を作れなかった失敗は「本当の失敗」にしたいので、test.fail は検査の後で宣言する。
        // アプリ側で直るまでは下の expect が失敗する（＝期待どおり）。直ったら KNOWN_ISSUES から消す
        test.fail(true, `既知の問題 ${k.id}: ${k.title}`);
        expect(all.filter(k.match).map((v) => v.message)).toEqual([]);
      });
    }
  });
}

/** 検査そのものが正しく問題を見つけるか（アプリを使わず、わざと問題のある部品で確かめる） */
test('検査の自己確認: 重なり・狭い間隔・覆われたボタン・横はみ出しを見つけ、正しい並びは通す', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 600 });
  await page.setContent(`
    <style>
      body { margin: 0; font: 14px sans-serif; }
      button { position: absolute; width: 80px; height: 40px; padding: 0; border: 0; }
    </style>
    <button id="overlapA" style="left:10px; top:10px">A</button>
    <button id="overlapB" style="left:50px; top:20px">B</button>
    <button id="tightA" style="left:10px; top:100px">C</button>
    <button id="tightB" style="left:10px; top:142px">D</button>
    <button id="okA" style="left:200px; top:100px">E</button>
    <button id="okB" style="left:200px; top:144px">F</button>
    <button id="sideA" style="left:10px; top:250px">G</button>
    <button id="sideB" style="left:92px; top:250px">H</button>
    <button id="covered" style="left:200px; top:250px">I</button>
    <div style="position:absolute; left:200px; top:250px; width:30px; height:40px; background:red"></div>
    <div class="seg-control" style="position:absolute; left:10px; top:350px; display:flex; gap:2px">
      <button style="position:static">J</button><button style="position:static">K</button>
    </div>
    <div style="position:absolute; left:10px; top:450px; width:200px; height:40px; overflow:auto">
      <button style="position:absolute; left:150px; top:0">clipped</button>
    </div>
    <div style="position:absolute; left:380px; top:550px; width:50px; height:10px"></div>
  `);
  const r = await auditTapTargets(page);
  const msgs = r.violations.map((v) => v.message).join('\n');
  expect(msgs).toContain('[範囲が重なる] button#overlapA');
  expect(msgs).toMatch(/\[重なり\] button#overlapA.*button#overlapB/); // A の上に B が載っている
  expect(msgs).toMatch(/\[上下の間隔\] button#tightA.*button#tightB.* 2\.0px/);
  expect(msgs).toMatch(/\[左右の間隔\] button#sideA.*button#sideB.* 2\.0px/);
  expect(msgs).toMatch(/\[重なり\] button#covered.*div/);
  expect(msgs).not.toContain('#okA'); // 4px 空いていれば良い
  expect(msgs).not.toContain('「J」'); // セグメントの中は 2px で良い
  expect(msgs).not.toContain('clipped'); // スクロール枠で切れているものは飛ばす
  expect(r.skippedClipped).toBe(1);
  expect(r.overflow).toContain('ページの幅 430px');
  expect(r.violations, msgs).toHaveLength(5);
});
