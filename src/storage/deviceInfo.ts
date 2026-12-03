/** 端末・保存状態の情報（表示用） */

/** iPhone / iPad（iPadOS の Safari は Mac と名乗るので、タッチの有無でも判定） */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** ホーム画面に追加したアプリとして開いているか */
export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
}

export interface StorageStatus {
  /** ブラウザが勝手に消さない保存になっているか（undefined = この環境では分からない） */
  persisted: boolean | undefined;
  /** 使っている容量（バイト） */
  usage: number | undefined;
}

export async function getStorageStatus(): Promise<StorageStatus> {
  let persisted: boolean | undefined;
  let usage: number | undefined;
  try {
    if (navigator.storage?.persisted) persisted = await navigator.storage.persisted();
    if (navigator.storage?.estimate) usage = (await navigator.storage.estimate()).usage;
  } catch {
    /* 取得できない環境 */
  }
  return { persisted, usage };
}

export function formatBytes(n: number | undefined): string {
  if (n === undefined) return '不明';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
