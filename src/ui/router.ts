import { useEffect, useState } from 'react';

export type Route = { name: 'list' } | { name: 'song'; id: string };

function parse(hash: string): Route {
  const m = /^#\/song\/([^/?#]+)/.exec(hash);
  return m ? { name: 'song', id: decodeURIComponent(m[1]) } : { name: 'list' };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parse(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parse(location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(route: Route): void {
  location.hash = route.name === 'song' ? `#/song/${encodeURIComponent(route.id)}` : '#/';
}
