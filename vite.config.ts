import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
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
    include: ['src/**/*.test.ts'],
  },
});
