# TAB Sync

ギターのTAB譜をスマホで入力し、YouTube の原曲と同期して練習するための PWA。
データはすべて端末内（IndexedDB）に保存する。サーバー・ログインなし。

## コマンド

| コマンド | 内容 |
|---|---|
| `npm run dev` | 開発サーバー（http://localhost:5175） |
| `npm run dev:host` | 同じWi-Fiの iPhone から開ける開発サーバー |
| `npm test` | 単体テスト（Vitest） |
| `npm run build` | 型チェック＋本番ビルド（`dist/`） |
| `npm run deploy` | Cloudflare Workers へデプロイ |
| `npm run deploy:preview` | プレビューURLへアップロード（本番は変えない） |

実機確認・デプロイの詳細は [DEPLOY.md](DEPLOY.md)。

## 構成

```
src/
  model/     データ型と純粋関数（React に依存しない・テスト対象）
    types.ts       曲データの型（1 tick = 16分音符）
    time.ts        拍子・分割数・tick の計算
    ops.ts         曲データを変更する純粋関数（元データは書き換えない）
    cursor.ts      入力カーソルの移動
    chord.ts       コード名の組み立て・分解・表示
    youtube.ts     YouTube URL → 動画ID
    validate.ts    JSON 読み込みの検証（zod）
    chordTimeline.ts  再生位置の「今のコード／次のコード」
  audio/     合成音（Karplus-Strong 法のギター音・ミュート音・メトロノーム）
  playback/  TAB の再生（timeline.ts = 時間割りの純粋関数、player.ts = 先読みスケジューラ）
  storage/   IndexedDB・JSON 書き出し
  state/     Zustand ストア（編集・履歴・自動保存、曲一覧、設定とパレット）
  ui/        画面とコンポーネント
    layout.ts      TAB の折り返しレイアウト計算（純粋関数）
```

## 実装状況

- [x] Phase 1: 曲の管理・TAB入力・コード入力・保存
- [x] TAB だけの合成音再生（Phase 3 から前倒し。自作の Web Audio 合成音）
- [x] 曲ごとのコードの押さえ方（コード名を入れると TAB にも入る）
- [x] Phase 2: YouTube 同期再生（同期ポイント・A–B・速度・再生しながら入力するコンパクト画面）
- [x] 曲の途中のテンポ変更（小節の bpm。TAB音・同期・メトロノームに反映）
- [ ] Phase 3: 表示モード（五線譜、alphaTab）※保留
- [ ] Phase 4: PWA（Service Worker・オフライン）※保留
