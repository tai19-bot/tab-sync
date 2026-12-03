/**
 * 即時反映の WebSocket: サーバーとつなぎ、変化があったら知らせてもらう（知らせを受けたら、いつもの同期で取り込む）。
 * 連動共有（/api/live/:id/ws）と、自分の端末どうしの同期（/api/sync/:id/ws）で共通に使う。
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

/** ws:// か wss://（今のページに合わせる）で、同じホストの path を指す URL */
export function socketUrl(path: string): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${path}`;
}

export function liveSocketUrl(shareId: string): string {
  return socketUrl(`/api/live/${encodeURIComponent(shareId)}/ws`);
}

/**
 * url の WebSocket から知らせを受け取る。onEvent は、知らせが届いたとき（parse の結果）と、
 * つながった・つなぎ直したとき（null。切れていた間の変化を取り込むため）に呼ぶ。
 * protocols = サブプロトコル（合言葉を渡すときなど）。parse が null を返す知らせは無視する。
 * 戻り値: 今つながっているか
 */
export function useEventSocket<E>(
  url: string | null,
  protocols: readonly string[] | undefined,
  parse: (data: string) => E | null,
  onEvent: (e: E | null) => void,
): boolean {
  const ref = useRef({ onEvent, parse });
  useEffect(() => {
    ref.current = { onEvent, parse };
  });
  const [connected, setConnected] = useState(false);
  // 配列は毎回新しく作られるので、中身の文字列で変化を見る
  const protocolKey = protocols ? JSON.stringify(protocols) : '';

  useEffect(() => {
    if (!url || typeof WebSocket === 'undefined') return;
    const subprotocols = protocolKey ? (JSON.parse(protocolKey) as string[]) : undefined;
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
        sock = subprotocols ? new WebSocket(url, subprotocols) : new WebSocket(url);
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
        ref.current.onEvent(null);
      };
      sock.onmessage = (m) => {
        if (ws !== sock || typeof m.data !== 'string' || m.data === 'pong') return;
        const e = ref.current.parse(m.data);
        if (e !== null) ref.current.onEvent(e);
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
  }, [url, protocolKey]);

  return connected;
}

function parseLiveEvent(data: string): LiveEvent | null {
  try {
    const e = JSON.parse(data) as LiveEvent;
    return e && (e.type === 'changed' || e.type === 'gone') ? e : null;
  } catch {
    return null;
  }
}

/**
 * 連動共有: shareId の共有の変化（曲・権限が変わった・止められた）を知らせてもらう。
 * onEvent は、知らせが届いたとき（LiveEvent）と、つながった・つなぎ直したとき（null）に呼ぶ。
 * 戻り値: 今つながっているか
 */
export function useLiveSocket(shareId: string | null, onEvent: (e: LiveEvent | null) => void): boolean {
  return useEventSocket(shareId ? liveSocketUrl(shareId) : null, undefined, parseLiveEvent, onEvent);
}
