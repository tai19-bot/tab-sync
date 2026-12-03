# TAB Sync

ギターのTAB譜をスマホで入力し、YouTube の原曲と同期して練習するための PWA。
データはすべて端末内（IndexedDB）に保存する。ログインなし。サーバーに置くのは、リンクで共有した曲と、「ほかの端末と同期」を選んだ曲だけ。

## コマンド

このPCの PowerShell では `npm` / `npx` の代わりに `npm.cmd` / `npx.cmd` を使う。

| コマンド | 内容 |
|---|---|
| `npm run dev` | 開発サーバー（http://localhost:5175） |
| `npm run dev:host` | 同じWi-Fiの iPhone から開ける開発サーバー |
| `npm test` | 単体テスト（Vitest） |
| `npm run test:e2e` | 画面の自動テスト（Playwright。Windows は Microsoft Edge、それ以外は Playwright の Chromium）。押し間違いの原因になるボタンの重なりも検査する |
| `npm run build` | 型チェック＋本番ビルド（`dist/`。Service Worker も生成） |
| `npm run deploy` | Cloudflare Workers へデプロイ |
| `npm run deploy:preview` | プレビューURLへアップロード（本番は変えない） |

実機確認・デプロイ・GitHub 連携の詳細は [DEPLOY.md](DEPLOY.md)。

## 変更するときの約束

- 変更したら `npm test` と `npm run test:e2e` が通ることを確かめてから、Git に記録（commit）する
- **保存データの形を変えるとき**は `src/model/migrate.ts` の手順に従う（版を上げて、古いデータの変換を足す）。
  端末内の曲とバックアップの JSON は、読み込み時に自動で今の形式へ変換される
- 本番の URL（`tab-sync.tai-apps.workers.dev`）は変えない（端末内のデータは URL 単位で保存されるため）

## 構成

```
src/
  model/     データ型と純粋関数（React に依存しない・テスト対象）
    types.ts       曲データの型（1 tick = 16分音符）
    time.ts        拍子・分割数・小節の長さ（弱起）・tick の計算
    tempo.ts       テンポ（曲の最初の BPM ＋ 小節ごとのテンポ変更）
    ops.ts         曲データを変更する純粋関数（元データは書き換えない）
    cursor.ts      入力カーソルの移動
    chord.ts       コード名の組み立て・分解・表示
    chordTimeline.ts  再生位置の「今のコード／次のコード」
    syncOps.ts     同期ポイントの変更
    migrate.ts     保存形式の版と、古いデータの変換
    validate.ts    JSON 読み込みの検証（zod/mini）と正規化
    youtube.ts     YouTube URL → 動画ID
    merge.ts       連動共有で同時に直したときの3者マージ（小節ごと）
  audio/     合成音（Karplus-Strong 法のギター音・ミュート音・メトロノーム）
  playback/  TAB の再生（timeline.ts = 時間割り、player.ts = 先読みスケジューラ）、再生位置・A–B
  sync/      YouTube の時刻 ⇔ 小節（syncMap.ts）、動画の時計の補間（videoClock.ts）と、自分の端末どうしの同期:
    deviceApi.ts   同期 API（/api/sync）との通信（合言葉は Authorization: Bearer）
    devicePlan.ts  目録とこの端末の状態から「何をするか」を決める純粋関数（消す・残すの決まりはここ。テスト対象）と、
                   つなぐリンク（/sync#<id>.<token>）の組み立て・読み取り
    deviceSync.ts  同期の本体（同期グループ・曲ごとの版と base・送っていない操作の列を KV に保存、3者マージ、
                   WebSocket 1本での即時反映と定期的な確認、ごみ箱・戻す・同期をやめる）
  youtube/   YouTube IFrame Player の読み込みと操作
  storage/   IndexedDB・JSON 書き出し・端末の保存状態
  share/     共有（protocol.ts = サーバーとやり取りする JSON の形（Worker と共通）、api.ts = サーバーとの通信、
             shares.ts = 固定リンクの記録、live.ts = 連動共有の同期、liveSocket.ts = 即時反映の WebSocket（連動共有・端末どうしの同期で共通）、
             usePoll.ts = 画面を開いている間の定期確認）
  state/     Zustand ストア（編集・履歴・自動保存、曲一覧、設定とパレット）
  ui/        画面とコンポーネント
    metrics.ts       TAB の寸法（ここだけで決め、CSS 変数として TabView に渡す）
    layout.ts        TAB の並べ方の計算（折り返し・横に流す・詰めた表示）
    useSongLayout.ts 曲の画面の並べ方の判定（縦・横向き・再生中など）
    useTabFollow.ts  譜面のスクロールの追従
    useSongPlayback.ts 曲を表示している間の再生まわりの準備（曲の画面・共有の画面で共通）
    SongScaffold.tsx 曲の画面の共通の骨組み（ヘッダー・動画と再生バー・TAB 譜。曲の画面・共有の画面で共通）
    SharedSongPage.tsx 共有リンク（/s/<id>・/l/<id>）で開いた曲（見るだけ・自分のアプリに追加）
    BpmField.tsx     BPM の入力欄（±・タップテンポ。曲の情報・小節メニューで共通）
    DeviceSyncSheet.tsx 端末どうしの同期のシート（始める・同期リンク・ごみ箱・この端末の同期をやめる）と、曲のメニューの「ほかの端末と同期」
    SyncJoinPage.tsx つなぐリンク（/sync#<id>.<token>）を開いた画面（「この端末をつなぐ」を押したときだけつなぐ）
worker/      Cloudflare Worker（/api/shares・/api/live・/api/sync だけを扱う。それ以外は dist/ の静的ファイル）
  share.ts       固定リンクの API（KV に保存・作った後は変更不可・合言葉はハッシュで保存・回数制限・Origin 確認）
  live.ts など   連動共有の API（共有ごとに Durable Object。版の番号・権限・以前の版）
  sync.ts・syncSpace.ts  自分の端末どうしの同期の API（同期グループごとに Durable Object。合言葉はハッシュで保存・曲ごとの版・ごみ箱30日・以前の版5つ・WebSocket で即時反映）
e2e/         画面の自動テスト（Playwright。共有・同期の API はテスト内の偽物に置き換える。sync.spec.ts = 2台の端末での同期）
```

## 実装状況

- [x] Phase 1: 曲の管理・TAB入力・コード入力・保存
- [x] TAB だけの合成音再生（自作の Web Audio 合成音）
- [x] 曲ごとのコードの押さえ方（コード名を入れると TAB にも入る）
- [x] Phase 2: YouTube 同期再生（同期ポイント・A–B・速度・再生しながら入力するコンパクト画面）
- [x] 曲の途中のテンポ変更、弱起・短い小節
- [x] TAB を横に流す表示、スマホ横向きの画面、再生中のシンプル表示・詰めた表示
- [x] 開発の土台: Git、画面の自動テスト、保存形式の変換の仕組み、軽量化
- [x] PWA: オフライン起動・更新のお知らせ・保存の状態の表示
- [x] リンクで共有（アプリが無くても見られる・自分のアプリに追加して編集）
  - 連動リンク（/l/）: オーナーが直すと相手にも反映。リンクを知っている人の権限を「閲覧のみ／編集もできる」で切り替え。以前の版に戻せる
  - 固定リンク（/s/）: 完成版の共有。作った時点の内容で固定
- [x] 奏法記号（h・p・スライド・ベンド・ビブラート・ブリッジミュート・ハーモニクス・ゴースト。TAB 音でも再現）
- [x] 自分の端末どうしの同期（ログインなし。設定 → 端末どうしの同期 →「同期を始める」→ 同期リンクをほかの端末で開いて「この端末をつなぐ」）
  - 同期するのは、曲のメニューの「ほかの端末と同期」をオンにした曲だけ。どの端末で直しても数秒で反映（同時に直したら小節ごとにまとめる）
  - 同期している曲を削除すると、ほかの端末からも消えてサーバーのごみ箱に30日残る（設定 → 端末どうしの同期 から戻せる）
  - 消されても、ほかの端末で直していた内容があれば、直したほうを優先して残す。同期をやめても、どの端末の曲も消えない
  - 同期リンクを知っている人は同期している曲を見て直せる（パスワードと同じ扱い）。合言葉は # の後ろなのでサーバーのログに残らない
- [ ] 表示モード（五線譜、alphaTab）※保留
