import { defineConfig } from '@playwright/test';

/**
 * ブラウザでの自動テスト（E2E）。
 * - ブラウザはパソコンに入っている Microsoft Edge を使う（Playwright のブラウザはダウンロードしない）
 * - アプリは Vite の開発サーバーを 5176 番で起動する（5175 番は普段の開発サーバー用に空けておく）
 * 実行: npm run test:e2e
 */
const PORT = 5176;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: 'msedge',
    headless: true,
    viewport: { width: 393, height: 852 },
    locale: 'ja-JP',
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    // --bypass-lock: 普段の開発サーバー（5175）が動いていても、テスト用にもう1つ起動できるようにする
    // （Vite 8 は同じプロジェクトの開発サーバーを2つ起動させないため）
    command: `npx vite --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
