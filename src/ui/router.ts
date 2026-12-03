import { useEffect, useState } from 'react';

/**
 * 画面の切り替え。
 * - 曲一覧・曲の画面は URL の # で表す（#/ と #/song/<id>）
 * - 共有リンク（アプリを入れていない人もそのまま開ける短い URL）: /s/<id> = 固定リンク、/l/<id> = 連動リンク
 * - 自分の端末どうしの同期のつなぐリンク: /sync#<id>.<token>（合言葉は # の後ろなのでサーバーへは送られない。読むのは画面側）
 */
export type Route =
  | { name: 'list' }
  | { name: 'song'; id: string }
  | { name: 'shared'; id: string }
  | { name: 'live'; id: string }
  | { name: 'sync' };

const ROUTE_EVENT = 'tabsync:route';

export function parseRoute(pathname: string, hash: string): Route {
  const shared = /^\/(s|l)\/([A-Za-z0-9]+)\/?$/.exec(pathname);
  if (shared) return { name: shared[1] === 'l' ? 'live' : 'shared', id: shared[2] };
  if (/^\/sync\/?$/.test(pathname)) return { name: 'sync' };
  const m = /^#\/song\/([^/?#]+)/.exec(hash);
  return m ? { name: 'song', id: decodeURIComponent(m[1]) } : { name: 'list' };
}

function current(): Route {
  return parseRoute(location.pathname, location.hash);
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(current);
  useEffect(() => {
    const onChange = () => setRoute(current());
    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);
    window.addEventListener(ROUTE_EVENT, onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
      window.removeEventListener(ROUTE_EVENT, onChange);
    };
  }, []);
  return route;
}

function routeUrl(route: Route): string {
  if (route.name === 'shared') return `/s/${route.id}`;
  if (route.name === 'live') return `/l/${route.id}`;
  if (route.name === 'sync') return '/sync';
  return route.name === 'song' ? `/#/song/${encodeURIComponent(route.id)}` : '/#/';
}

/** 画面を移る。replace = 履歴に残さない（共有の画面から、追加した曲へ移るときなど） */
export function navigate(route: Route, { replace = false }: { replace?: boolean } = {}): void {
  // 今までどおり # だけで移れるときは location.hash を使う（戻るボタンの動きを変えないため）
  if (!replace && (route.name === 'list' || route.name === 'song') && location.pathname === '/') {
    location.hash = route.name === 'song' ? `#/song/${encodeURIComponent(route.id)}` : '#/';
    return;
  }
  if (replace) history.replaceState(null, '', routeUrl(route));
  else history.pushState(null, '', routeUrl(route));
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

/** つなぐリンク（/sync#<id>.<token>）の画面を開く（貼り付けたリンクから） */
export function openSyncLink(id: string, token: string): void {
  history.pushState(null, '', `/sync#${id}.${token}`);
  window.dispatchEvent(new Event(ROUTE_EVENT));
}