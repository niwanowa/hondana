# 本棚 (hondana)

個人の蔵書を携帯電話で眺めるための小さなウェブアプリです。表紙を棚のように並べ、次に読む一冊をその場で引きます。画面は日本語です。

配信は Cloudflare Pages です。静的ファイルと Pages Functions を同じホスト名で出します。アクセス制限は Cloudflare Access で行い、その設定はこのリポジトリの外です。このリポジトリは後から公開する想定なので、秘密情報や本物の蔵書はコミットしません。

## 構成

- `public/` … ビルド不要の静的 UI（HTML / CSS / vanilla JS）
- `functions/api/books.js` … `GET /api/books`
- `functions/_lib/notion.js` … Notion のページを本の形へ変換する純粋関数
- `scripts/upload-snapshot.mjs` … スナップショット JSON を KV へ入れる

`GET /api/books` は次の JSON を返します。

```json
{ "generatedAt": "2026-01-01T00:00:00.000Z", "source": "notion", "books": [] }
```

`source` は `"notion"` または `"snapshot"` です。ブラウザ向けの `Cache-Control` は `private, max-age=60` です。

- `NOTION_TOKEN` と `NOTION_DATA_SOURCE_ID` があるとき、Notion のデータソースを `page_size: 100` で最後まで読みます。変換結果は Cache API に約5分だけ置きます。Notion が失敗したときは KV のスナップショットに戻します。
- どちらも無いときは KV バインディング `BOOKSHELF` のキー `snapshot` を読みます。中身は `{ "generatedAt", "books" }` です。無ければ 503 の JSON です。

本の形は `id`, `title`, `author`, `kind`, `genre`, `accounts`, `stores`, `status`, `volumes`, `cover`, `url`, `adult` です。Notion のプロパティ名は `作品名`、`作者`、`種類`、`ジャンル`、`アカウント`、`ストア`、`状態`、`持っている巻`、`表紙URL`（無ければ `表紙` の先頭ファイル、さらにページカバー）、`作品URL`、`成人向け` です。

## 設定

値は環境変数と Wrangler の secret で渡します。見本は `.dev.vars.example` です。ローカル用の `.dev.vars` は gitignore されています。

| 名前 | 役割 |
| --- | --- |
| `NOTION_TOKEN` | Notion インテグレーションのトークン |
| `NOTION_DATA_SOURCE_ID` | 問い合わせる Notion データソースの ID |
| `BOOKSHELF` | スナップショット用の KV バインディング |

`wrangler.toml` の KV id はプレースホルダ `REPLACE_WITH_KV_NAMESPACE_ID` です。自分の namespace id に置き換えてからデプロイしてください。アカウント ID はファイルに書きません。

ローカル:

```
NOTION_TOKEN=paste_your_notion_integration_token
NOTION_DATA_SOURCE_ID=paste_your_notion_data_source_id
```

本番の secret:

```
npx wrangler pages secret put NOTION_TOKEN --project-name hondana
npx wrangler pages secret put NOTION_DATA_SOURCE_ID --project-name hondana
```

本物のスナップショット JSON はコミットしないでください。リモート KV へ入れるとき:

```
node scripts/upload-snapshot.mjs path\to\snapshot.json
```

中では `wrangler kv key put --binding BOOKSHELF snapshot --path <file> --remote` を実行します。

## 開発

```
npm install
npm test
npm run dev
```

`npm run dev` は `wrangler pages dev` です。架空の6冊は `sample/snapshot.example.json` にあります。表紙はローカルの `/placeholder.svg` です。ローカル KV に入れる例:

```
npx wrangler kv key put --binding BOOKSHELF snapshot --path sample/snapshot.example.json --local
```

## デプロイ

自動ではデプロイしません。出すときは、Pages プロジェクト `hondana` と KV namespace を作り、`wrangler.toml` の id を置き換え、secret を設定してから次を実行します。

```
npm run deploy
```

これは `wrangler pages deploy public --project-name hondana` です。誰が開けるかは Cloudflare Access で決めてください。

## テスト

```
npm test
```

Notion の変換と、「もう1回」が候補2件以上のとき今の本を引き直さないことを確認します。
