# TAB Sync — Claude 向けの作業ルール

ギターの TAB 譜をスマホで入力し、YouTube の原曲と同期して練習する PWA。
仕組み・構成は [README.md](README.md)、実機確認・デプロイは [DEPLOY.md](DEPLOY.md) を読むこと。

このファイルは、クラウドのセッション（PC を閉じていても動くもの）にも届くよう、リポジトリに置いている。
オーナーの PC にしか無いルール・メモはクラウドでは読めないので、必要なことはここに書く。

## 話し方

- ユーザーへの返答は**必ず日本語**。途中経過の一言・最終報告・まとめ・質問もすべて日本語。
  英語にしてよいのは、コード・コマンド・サブエージェントへの指示など、ユーザーに見せない部分だけ。
  長い作業や会話の要約（コンテキスト圧縮）のあとも同じ
- 簡潔・明瞭に。ただし技術的な説明は省略しない
- ファイルを作ったら、そのパスを伝える
- ユーザーは主にスマホ（Remote Control・クラウド）から見ている。報告は短い段落と表で、スマホで読みやすく

## 絶対に守ること

- **データ保護が最優先**。ユーザーは別のアプリで記録が消えた経験がある。
  保存・読み込み・同期・保存形式を変えるときは、消える・上書きされる可能性を必ず先に確かめる。
  JSON バックアップの書き出し・読み込みを壊さない
- **本番の URL（`https://tab-sync.tai-apps.workers.dev`）を変えない**。端末内のデータ（IndexedDB）は URL 単位なので、
  変えると利用者の曲が見えなくなる。`wrangler.jsonc` の name・workers.dev の設定・Durable Object の
  migrations（tag v1 は書き換えない）も同じ理由で触らない
- **保存データの形を変えるとき**は `src/model/migrate.ts` の手順どおり、版（CURRENT_SCHEMA）を上げて変換を足す。
  古いアプリが知らない項目を黙って消して保存しないよう、項目を足すだけでも版を上げる
- **押し間違いに敏感**なユーザー。ボタンの重なり・狭い隙間を作らない。
  UI を変えたら `npm run test:e2e`（タップ監査 `e2e/tap-targets.spec.ts` を含む）を通し、
  新しい画面の状態は監査の STATES に足す

## 作業の進め方

- 変更したら、コミットの前に次を通す:
  `npx tsc --noEmit -p .` / `npm run typecheck:worker` / `npm test` / `npm run build` / `npm run test:e2e`
- E2E の「TAB音の再生」系は、並列実行の負荷で時々落ちることがある。落ちたら単独で再実行して確かめる
- **main に入ると約5分で本番に自動デプロイされる**（Cloudflare Workers Builds）。
  - クラウドのセッションでは main へ直接 push しない。ブランチで作業してプルリクエストを作る
    （ユーザーがスマホからマージした時点で本番に反映される）
  - クラウドでは `npm run deploy` を使わない（Cloudflare にログインしていないため。push での自動デプロイだけを使う）
- 本番に反映した後は、本番のバンドルに変更が入ったことと、関係する API の動作を確かめてから報告する
- 大きな作業は、サブエージェントで分担してよい（同じファイルを2人で触らない）

## 環境ごとの注意

- **クラウド（Linux）**: 最初に `npm ci` と `npx playwright install --with-deps chromium`
  （E2E は Windows 以外では Playwright の Chromium を使う。`playwright.config.ts` 参照）
- **オーナーの PC（Windows）**: PowerShell の実行ポリシーで `npm` / `npx` が止まるので、
  ユーザーに案内するコマンドは `npm.cmd` / `npx.cmd` にする。E2E はインストール済みの Microsoft Edge を使う
- 開発サーバー: `npm run dev`（5175 番）。E2E は自分で 5176 番に起動する

## 今の状況（2026-12-04 時点）

- 済み: TAB・コード入力、YouTube 同期再生、TAB 音の合成再生、PWA、リンク共有（固定 `/s/<id>`・連動 `/l/<id>`）、
  奏法記号（表示・入力・保存は保存形式 v3。TAB 音での再現は `playback/timeline.ts` の tech・fromMidi と
  `audio/guitarSynth.ts` の playPluck の opts）
  連動共有の即時反映（Durable Object の WebSocket）、
  自分の端末どうしの同期（`/api/sync`、Durable Object `SyncSpace`・migration v2。同期リンク `/sync#<id>.<合言葉>` でつなぐ・
  選んだ曲だけ・削除は30日のごみ箱・消すより直すほうを優先。アプリ側は `src/sync/`）
  同期リンクの QR コード（qrcode-generator を表示するときだけ読み込む）、同期の以前の版（1曲5つまで）に戻す画面
- 保留: 五線譜表示（alphaTab）、Preact への置き換え
