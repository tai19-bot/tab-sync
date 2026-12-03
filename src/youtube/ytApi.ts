/**
 * YouTube IFrame Player API の読み込みと型。
 * 動画のダウンロードや音声の抽出は一切せず、公式の埋め込みプレーヤーだけを使う。
 */

export interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  setPlaybackRate(rate: number): void;
  getAvailablePlaybackRates(): number[];
  getDuration(): number;
  destroy(): void;
}

interface YTEvent<T = unknown> {
  data: T;
  target: YTPlayer;
}

export interface YTPlayerOptions {
  videoId: string;
  width?: string | number;
  height?: string | number;
  host?: string;
  playerVars?: Record<string, string | number>;
  events?: {
    onReady?: (e: YTEvent) => void;
    onStateChange?: (e: YTEvent<number>) => void;
    onError?: (e: YTEvent<number>) => void;
    onPlaybackRateChange?: (e: YTEvent<number>) => void;
  };
}

export interface YTNamespace {
  Player: new (el: HTMLElement, opts: YTPlayerOptions) => YTPlayer;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export const YT_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

let apiPromise: Promise<YTNamespace> | null = null;

export function loadYouTubeApi(timeoutMs = 15000): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise<YTNamespace>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      if (window.YT?.Player) resolve(window.YT);
    };
    const fail = (msg: string) => {
      apiPromise = null;
      reject(new Error(msg));
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => fail('YouTube を読み込めませんでした。インターネットに接続しているか確認してください。');
    document.head.appendChild(s);
    setTimeout(() => {
      if (!window.YT?.Player) fail('YouTube の読み込みがタイムアウトしました。通信状況を確認してください。');
    }, timeoutMs);
  });
  return apiPromise;
}

/** プレーヤーのエラーコード → 日本語の説明 */
export function ytErrorMessage(code: number): string {
  switch (code) {
    case 2:
      return 'URLの動画IDが正しくありません。曲の情報でYouTubeのURLを確認してください。';
    case 5:
      return 'この動画はこの端末のプレーヤーで再生できません。';
    case 100:
      return '動画が見つかりません（削除された、または非公開の可能性があります）。';
    case 101:
    case 150:
      return 'この動画は投稿者が「埋め込み再生」を許可していないため、アプリ内では再生できません。';
    case 153:
      return '動画プレーヤーの設定エラーです（参照元が送られていません）。ページを再読み込みしてください。';
    default:
      return `動画を再生できませんでした（エラーコード ${code}）。`;
  }
}
