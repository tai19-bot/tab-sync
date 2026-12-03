/**
 * 連動共有の即時反映: サーバー（/api/live/:id/ws）と WebSocket をつなぎ、
 * 曲・権限が変わったら知らせてもらう（知らせを受けたら、いつもの同期で取り込む）。
 *
 * - 画面が見えている間だけつなぐ（隠れたら切る。電池と通信量のため）
 * - 切れたら少しずつ間をあけてつなぎ直す（1秒 → 2秒 → … 最大30秒）
 * - つながらない環境（開発サーバー・古い回線など）では何もしない。そのときは定期的な確認だけで反映される
 */
import { useEffect, useRef, useState } from 'react';
import type { LiveEvent } from './protocol';

/** つながりを保つための ping の間隔（携帯回線の途中の機器に切られないように） */
const PING_MS = 25_000;
const MAX_BACKOFF_MS = 30_000;

export function liveSocketUrl(shareId: string): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/api/live/${encodeURIComponent(shareId)}/ws`;
}

/**
 * shareId の共有の変化を知らせてもらう。onEvent は、知らせが届いたとき（LiveEvent）と、
 * つながった・つなぎ直したとき（null。切れていた間の変化を取り込むため）に呼ぶ。
 * 戻り値: 今つながっているか
 */
export function useLiveSocket(shareId: string | null, onEvent: (e: LiveEvent | null) => void): boolean {
  const ref = useRef(onEvent);
  useEffect(() => {
    ref.current = onEvent;
  });
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!shareId || typeof WebSocket === 'undefined') return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let backoff = 1000;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;

    const visible = () => document.visibilityState === 'visible';

    const open = () => {
      clearTimeout(retry);
      if (stopped || ws || !visible() || !navigator.onLine) return;
      let sock: WebSocket;
      try {
        sock = new WebSocket(liveSocketUrl(shareId));
      } catch {
        return;
      }
      ws = sock;
      sock.onopen = () => {
        if (ws !== sock) return;
        backoff = 1000;
        setConnected(true);
        ping = setInterval(() => {
          try {
            sock.send('ping');
          } catch {
            /* 切れている（onclose でつなぎ直す） */
          }
        }, PING_MS);
        ref.current(null);
      };
      sock.onmessage = (m) => {
        if (ws !== sock || typeof m.data !== 'string' || m.data === 'pong') return;
        let e: LiveEvent;
        try {
          e = JSON.parse(m.data) as LiveEvent;
        } catch {
          return;
        }
        if (e && (e.type === 'changed' || e.type === 'gone')) ref.current(e);
      };
      sock.onclose = () => {
        if (ws !== sock) return;
        ws = null;
        clearInterval(ping);
        setConnected(false);
        if (stopped || !visible()) return;
        retry = setTimeout(open, backoff);
        backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
      };
    };

    const close = () => {
      clearTimeout(retry);
      clearInterval(ping);
      const sock = ws;
      ws = null;
      setConnected(false);
      if (sock) {
        sock.onopen = sock.onmessage = sock.onclose = null;
        try {
          sock.close(1000);
        } catch {
          /* すでに閉じている */
        }
      }
    };

    const onVisibility = () => {
      if (visible()) open();
      else close();
    };
    const onOnline = () => {
      backoff = 1000;
      open();
    };

    open();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      close();
    };
  }, [shareId]);

  return connected;
}
