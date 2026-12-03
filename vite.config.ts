import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    // Service Worker: アプリ本体（HTML・JS・CSS・アイコン）を端末に保存して、電波が無くても起動できるようにする。
    // 新しい版を公開したら、画面に「更新があります」と出して、押したときに入れ替える（勝手には入れ替えない）。
    VitePWA({
      registerType: 'prompt',
      injectRegister: false, // 登録は src/ui/UpdatePrompt.tsx で行う
      manifest: false, // public/manifest.webmanifest をそのまま使う
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        navigateFallback: '/index.html',
        // 共有 API（/api/...）は Service Worker を通さない
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
        // YouTube などアプリ外の通信には関わらない（キャッシュしない）
      },
      devOptions: { enabled: false },
    }),
  ],
  server: {
    port: 5175,
    // Cloudflare Quick Tunnel（https://xxxx.trycloudflare.com）経由の実機確認を許可
    allowedHosts: ['.trycloudflare.com'],
  },
  preview: {
    port: 5175,
    allowedHosts: ['.trycloudflare.com'],
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'worker/**/*.test.ts'],
  },
});
