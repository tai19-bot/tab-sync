import { useEffect, useRef } from 'react';

/**
 * 画面が見えている間だけ、一定間隔で run を呼ぶ（アプリに戻ったとき・電波が戻ったときにもすぐ呼ぶ）。
 * run が null のあいだは止まる。key が変わると最初からやり直す。
 */
export function useVisiblePoll(run: (() => void) | null, ms: number, key: unknown, immediate = false): void {
  const ref = useRef(run);
  useEffect(() => {
    ref.current = run;
  });
  const active = run !== null;

  useEffect(() => {
    if (!active) return;
    const tick = () => {
      if (document.visibilityState === 'visible') ref.current?.();
    };
    if (immediate) tick();
    const iv = setInterval(tick, ms);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('online', tick);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('online', tick);
    };
  }, [active, ms, key, immediate]);
}
