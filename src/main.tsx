import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { stopPlayback } from './playback/player';
import { flushSave } from './state/editor';
import { showToast } from './state/toast';
import './styles/global.css';

// アプリが裏に回る・閉じられるときは、待たずにすぐ保存し、再生も止める
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    void flushSave();
    stopPlayback();
  }
});
window.addEventListener('pagehide', () => void flushSave());

// 実機では開発ツールが見られないため、ボタン操作などで起きたエラーを画面下に表示する
function reportError(message: string): void {
  console.error(message);
  showToast(`エラー: ${message}`, 7000);
}
window.addEventListener('error', (e) => {
  // 画像などの読み込み失敗（message なし）は対象外
  if (e.message) reportError(e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  const r: unknown = e.reason;
  reportError(r instanceof Error ? r.message : String(r));
});

// ?debug=1 で画面内コンソール（eruda）を出す。iPhone を Windows につないでも Safari の開発ツールが使えないため
if (new URLSearchParams(location.search).has('debug')) {
  const s = document.createElement('script');
  s.src = 'https://cdn.jsdelivr.net/npm/eruda@3';
  s.onload = () => (window as unknown as { eruda?: { init: () => void } }).eruda?.init();
  document.head.appendChild(s);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
