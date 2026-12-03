/**
 * Cloudflare Worker の入口。
 *
 * 静的ファイル（dist/）は Worker より先に配信される（wrangler.jsonc の assets.run_worker_first）。
 * Worker が受け取るのは /api/* だけで、
 *   /api/live/*  … 連動共有（worker/live.ts → 共有1件ごとの Durable Object worker/liveShare.ts）
 *   /api/sync/*  … 自分の端末どうしの同期（worker/sync.ts → 同期グループ1つごとの Durable Object worker/syncSpace.ts）
 *   それ以外     … スナップショット共有（worker/share.ts の handleApi）
 * に任せる。
 *
 * 注意: このファイルからは default と Durable Object のクラス以外を export しないこと。
 * Workers の実行環境は、入口のファイルの名前付き export をすべて「入口（ハンドラ）」として扱うため、
 * 定数などを export すると起動時にエラーになる。部品は share.ts / live.ts / sync.ts から export する。
 */
import { type LiveEnv, handleLive, isLivePath } from './live';
import { type ApiEnv, handleApi, isApiPath } from './share';
import { type SyncEnv, handleSync, isSyncPath } from './sync';

/** wrangler.jsonc で設定しているバインディング（assets.binding / kv_namespaces / durable_objects / ratelimits） */
interface Env extends ApiEnv, LiveEnv, SyncEnv {
  /** 静的ファイル（dist/）の配信 */
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env, _ctx: unknown): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (isLivePath(pathname)) return handleLive(request, env);
    if (isSyncPath(pathname)) return handleSync(request, env);
    if (isApiPath(pathname)) return handleApi(request, env);
    // 通常は静的ファイルが Worker より先に配信されるので、ここには来ない
    return env.ASSETS.fetch(request);
  },
};

// 連動共有・同期グループの Durable Object（wrangler.jsonc の durable_objects.bindings の class_name）
export { LiveShare } from './liveShare';
export { SyncSpace } from './syncSpace';
