# TAB Sync

ギターのTAB譜をスマホで入力し、YouTube の原曲と同期して練習するための PWA。
データはすべて端末内（IndexedDB）に保存する。サーバー・ログインなし。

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
  sync/      YouTube の時刻 ⇔ 小節（syncMap.ts）、動画の時計の補間（videoClock.ts）
  youtube/   YouTube IFrame Player の読み込みと操作
  storage/   IndexedDB・JSON 書き出し・端末の保存状態
  share/     共有（protocol.ts = サーバーとやり取りする JSON の形（Worker と共通）、api.ts = サーバーとの通信、
             shares.ts = 固定リンクの記録、live.ts = 連動共有の同期、usePoll.ts = 画面を開いている間の定期確認）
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
worker/      Cloudflare Worker（/api/shares・/api/live だけを扱う。それ以外は dist/ の静的ファイル）
  share.ts       固定リンクの API（KV に保存・作った後は変更不可・合言葉はハッシュで保存・回数制限・Origin 確認）
  live.ts など   連動共有の API（共有ごとに Durable Object。版の番号・権限・以前の版）
e2e/         画面の自動テスト（Playwright。共有 API はテスト内の偽物に置き換える）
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
- [ ] 表示モード（五線譜、alphaTab）※保留
