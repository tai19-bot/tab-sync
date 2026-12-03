/**
 * Cloudflare Worker の入口。
 *
 * 静的ファイル（dist/）は Worker より先に配信される（wrangler.jsonc の assets.run_worker_first）。
 * Worker が受け取るのは /api/* だけで、処理は worker/share.ts の handleApi に任せる。
 *
 * 注意: このファイルからは default 以外を export しないこと。
 * Workers の実行環境は、入口のファイルの名前付き export をすべて「入口（ハンドラ）」として扱うため、
 * 定数などを export すると起動時にエラーになる。部品は share.ts から export する。
 */
import { type Env, handleApi, isApiPath } from './share';

export default {
  async fetch(request: Request, env: Env, _ctx: unknown): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (isApiPath(pathname)) return handleApi(request, env);
    // 通常は静的ファイルが Worker より先に配信されるので、ここには来ない
    return env.ASSETS.fetch(request);
  },
};
