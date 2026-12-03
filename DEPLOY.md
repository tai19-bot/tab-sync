# TAB Sync — 実機確認とデプロイの手順

すべて PowerShell で `C:\Users\user\Desktop\tab-sync` に移動してから実行する。
このPCは PowerShell の実行ポリシーで `npm` / `npx` がブロックされるため、`npm.cmd` / `npx.cmd` を使う。

```powershell
cd C:\Users\user\Desktop\tab-sync
```

## 1. iPhone / iPad で確認する方法

| 方法 | 使いどころ | 注意 |
|---|---|---|
| A. 同じWi-Fiからローカルサーバー | 入力UIの確認（保存すると即反映） | HTTP なので PWA・合成音・共有シートは使えない |
| B. Cloudflare Quick Tunnel | YouTube・合成音の確認（Phase 2 以降） | URL は起動のたびに変わる |
| C. Cloudflare のプレビューURL | 本番と同じ条件での最終確認 | 本番とは保存データが別 |
| D. 本番URL | ホーム画面に追加して普段使い | — |

### A. 同じWi-Fiからローカルサーバー

```powershell
npm.cmd run dev:host
```

表示された `Network: http://192.168.x.x:5175/` を iPhone の Safari で開く。
初回に Windows のファイアウォール確認が出たら「プライベートネットワーク」で許可する。

### B. Cloudflare Quick Tunnel（HTTPS）

初回だけインストール:

```powershell
winget install --id Cloudflare.cloudflared
```

ターミナルを2つ使う。1つ目で `npm.cmd run dev`、2つ目で:

```powershell
cloudflared tunnel --url http://localhost:5175
```

表示された `https://xxxx.trycloudflare.com` を iPhone で開く。アカウント不要。

### 画面内デバッグ

URL の末尾に `?debug=1` を付けると、画面右下にコンソール（eruda）が出る。
Windows からは iPhone の Safari 開発ツールに接続できないため、エラー確認はこれを使う。

## 2. Cloudflare へのデプロイ

### 初回だけ

1. https://dash.cloudflare.com/sign-up で無料アカウントを作る
2. ダッシュボードの「Workers & Pages」を一度開き、workers.dev のサブドメインを決める
3. ログイン（ブラウザが開くので許可する）

```powershell
npx.cmd wrangler login
```

### 本番へデプロイ

```powershell
npm.cmd run deploy
```

ビルド → `dist/` を Workers（静的アセット）として配信する。
本番URL: **https://tab-sync.tai-apps.workers.dev**

**この URL（wrangler.jsonc の `name`）は変えないこと。** 保存データは URL 単位なので、
変えると今までの曲が見えなくなる。変える場合は先に全曲を書き出して、新しい URL で読み込む。

### プレビュー（本番を変えずに確認）

```powershell
npm.cmd run deploy:preview
```

出力されたバージョンごとのプレビュー URL を開く。

## 3. iPhone で使うときの注意

- **ホーム画面に追加して使う**（Safari の共有ボタン →「ホーム画面に追加」）。
  ホーム画面に追加していないサイトのデータは、7日間使わないと Safari に消されることがある。
- ホーム画面のアプリと Safari のタブは **保存場所が別**。Safari で作った曲は
  ホーム画面のアプリには出てこないので、移すときは 設定 → 全曲を書き出す → 読み込む。
- 定期的に「全曲を書き出す」でバックアップを取る（7日以上空くと一覧に通知が出る）。

## 共有のしくみ

- **固定リンク（/s/<id>）**: 作った時点の内容を Cloudflare KV（名前空間 `SHARES`、ID は wrangler.jsonc）に保存。あとで直しても変わらない。
  KV は世界中に反映されるまで最大 60 秒ほどかかるため、止めた直後は見えることがある。
- **連動リンク（/l/<id>）**: 共有ごとに Durable Object（`LiveShare`、SQLite）に保存。版の番号で「先に更新された」ことを確実に見分ける。
  - リンクを知っている人の権限は「閲覧のみ／編集もできる」。権限の変更・停止・以前の版（30 版まで）はオーナーの端末だけができる。
  - 端末は曲を開いている間 10 秒ごと・アプリに戻ったとき・電波が戻ったときに最新を取り込み、編集は 1.5 秒後に送る。
  - サーバーも変わっていたら小節ごとにまとめる（同じ小節の同じ項目を同時に直したときは、あとから送った側を採用。上書きされた方は以前の版に残る）。
- 合言葉（オーナーの証明）は作った端末の中だけに保存し、サーバーにはハッシュだけを置く。
- 共有した曲だけがサーバーに置かれる。ほかの曲は端末内だけ。
- ローカルで Worker ごと動かす: `npm.cmd run build` のあと `npx.cmd wrangler dev`（KV・Durable Object は端末内の模擬。本番のデータには触れない）。
- iPhone ではリンクは Safari で開く（ホーム画面のアプリでは開かない）。ホーム画面のアプリに入れるときは、
  アプリの曲一覧の「リンクから追加」にリンクを貼り付ける。

## 4. GitHub と自動テスト・自動デプロイ

コードは GitHub の非公開リポジトリに置く（曲のデータは含まない。データは各端末の中だけ）。

- **自動テスト（GitHub Actions）**: `main` に送る（push）たびに、型チェック・単体テスト・ビルドが自動で走る
  （`.github/workflows/ci.yml`）。結果は GitHub のリポジトリ画面の「Actions」タブで見られる。
- **自動デプロイ（Cloudflare Workers Builds）**: 設定すると、`main` に送るたびに Cloudflare が自動でテスト→ビルド→公開する。
  設定はブラウザで1回だけ:
  1. Cloudflare ダッシュボード → Workers & Pages → `tab-sync` → Settings → Builds → **Connect**
  2. GitHub を選んで許可し、リポジトリ `tab-sync` を選ぶ
  3. Build command: `npm test && npm run build` / Deploy command: `npx wrangler deploy` / ブランチ: `main`
  4. 保存。以後は手元で `npm.cmd run deploy` をしなくても、送れば公開される（手元からのデプロイも引き続き使える）

テストが失敗したときは公開されない（Build command の `npm test` で止まる）。
