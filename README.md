# 本棚 (hondana)

個人の蔵書を携帯電話で眺めるための小さなウェブアプリです。表紙を棚のように並べ、次に読む一冊をその場で引きます。画面は日本語です。

配信は Cloudflare Pages です。静的ファイルと Pages Functions を同じホスト名で出します。アクセス制限は Cloudflare Access で行い、その設定はこのリポジトリの外です。`/api/books` は Access が付ける JWT を自分でも検証し、検証できなければ 401 を返します。このリポジトリは後から公開する想定なので、秘密情報や本物の蔵書はコミットしません。

## 再現手順

このリポジトリだけを見て、同じ構成を再現できます。

1. [Notion のデータベースを作る](docs/SETUP-NOTION.md)
2. [Cloudflare の構成を作り、デプロイする](docs/SETUP-CLOUDFLARE.md)

考え方とデータの流れは [docs/DESIGN.md](docs/DESIGN.md) にまとめています。

## 構成

- `public/` … ビルド不要の静的 UI（HTML / CSS / vanilla JS）
- `functions/api/books.js` … `GET /api/books`
- `functions/api/books/[id].js` … `PATCH /api/books/:id`（読了日だけを Notion と KV に書く）
- `scripts/lib/import-rules.mjs` … 取り込みで巻が増えたら 読了日 を消す判定（取り込みスクリプトから使う）
- `functions/_lib/notion.js` … Notion のページを本の形へ変換する純粋関数
- `functions/_lib/access.js` … Cloudflare Access の JWT 検証（Web Crypto、RS256）
- `public/_headers` … CSP、`X-Content-Type-Options`、`Referrer-Policy`
- `scripts/upload-snapshot.mjs` … スナップショット JSON を KV へ入れる

`GET /api/books` は次の JSON を返します。

```json
{ "generatedAt": "2026-01-01T00:00:00.000Z", "source": "notion", "books": [] }
```

`source` は `"notion"` または `"snapshot"` です。ブラウザ向けの `Cache-Control` は `private, max-age=60` です。

- `NOTION_TOKEN` と `NOTION_DATA_SOURCE_ID` があるとき、Notion のデータソースを `page_size: 100` で最後まで読みます。変換結果は Cache API に約5分だけ置きます。Notion が失敗したときは KV のスナップショットに戻します。
- Notion への問い合わせは 10 秒でタイムアウトします。失敗時のログはステータスとコードだけで、トークンは出しません。キャッシュのキーにはリクエストのオリジンとデータソース ID のハッシュが入るので、本番とプレビューで混ざりません。
- どちらも無いときは KV バインディング `BOOKSHELF` のキー `snapshot` を読みます。中身は `{ "generatedAt", "books" }` です。無ければ 503 の JSON です。

本の形は `id`, `title`, `author`, `kind`, `genre`, `accounts`, `stores`, `status`, `volumes`, `cover`, `url`, `adult`, `finishedOn` です。Notion のプロパティ名は `作品名`、`作者`、`種類`、`ジャンル`、`アカウント`、`ストア`、`状態`、`持っている巻`、`表紙URL`（無ければ `表紙` の先頭ファイル、さらにページカバー）、`作品URL`、`成人向け`、`読了日` です。

### 読了

読了かどうかは Notion の日付プロパティ `読了日`（JSON では `finishedOn`、`"YYYY-MM-DD"` か `null`）だけで決まります。`状態` は作品の状態（完結など）で、読了には使いません。詳細シートの「読了にする」（日本時間の今日）、日付の変更、「読了を取り消す」は `PATCH /api/books/:id` に `{ "finishedOn": "2026-11-22" }` か `{ "finishedOn": null }` を送ります。関数は Access JWT を検証し、Notion の 読了日 を更新してから KV のスナップショットのその本だけを書き換えます。書き込みには `NOTION_TOKEN` が必須です。詳しくは [docs/SETUP-CLOUDFLARE.md](docs/SETUP-CLOUDFLARE.md) と [docs/DESIGN.md](docs/DESIGN.md)。

## 設定

値は環境変数と Wrangler の secret で渡します。見本は `.dev.vars.example` です。ローカル用の `.dev.vars` は gitignore されています。

| 名前 | 役割 |
| --- | --- |
| `NOTION_TOKEN` | Notion インテグレーションのトークン（読了の記録に必須。Read / Update content） |
| `NOTION_DATA_SOURCE_ID` | 問い合わせる Notion データソースの ID |
| `BOOKSHELF` | スナップショット用の KV バインディング |
| `CF_ACCESS_TEAM_DOMAIN` | Access のチームドメイン（`your-team.cloudflareaccess.com` の形、`https://` なし） |
| `CF_ACCESS_AUD` | Access アプリケーションの Application Audience (AUD) タグ |
| `HONDANA_LOCAL_DEV_NO_ACCESS` | ローカル専用。`1` で localhost / 127.0.0.1 からの `/api/books` だけ Access 検証を省く |

### Cloudflare Access

`/api/books` は `Cf-Access-Jwt-Assertion` ヘッダの JWT を `https://<チームドメイン>/cdn-cgi/access/certs` の公開鍵で検証し、発行者・`aud`・有効期限を確かめます。鍵は数分だけメモリに置きます。`CF_ACCESS_TEAM_DOMAIN` か `CF_ACCESS_AUD` が無い、ヘッダが無い、署名や `aud` が合わないときは 401 です（fail closed）。サービストークンで通ったリクエストの JWT（メールが無く `common_name` を持つ）も受け付けます。

Access は独自ドメインだけでなく、`<your-project>.pages.dev` とプレビュー（`*.<your-project>.pages.dev`）にもかけてください。どれか一つでも外れていると、そのホスト名からは静的ファイルが見えます（本棚の中身は JWT 検証で 401 になります）。AUD とチームドメインは値をリポジトリに書かず、secret で渡します。

`wrangler.toml` の KV id はプレースホルダ `REPLACE_WITH_KV_NAMESPACE_ID` です。自分の namespace id に置き換えてからデプロイしてください。アカウント ID はファイルに書きません。

ローカルは `.dev.vars.example` を `.dev.vars` にコピーして値を入れます。`wrangler pages dev` の前には Access がないので、ローカルでは `HONDANA_LOCAL_DEV_NO_ACCESS=1` を使います。これは本番の secret には入れないでください（入れても localhost 以外では効きません）。

本番の secret:

```
npx wrangler pages secret put NOTION_TOKEN --project-name <your-project>
npx wrangler pages secret put NOTION_DATA_SOURCE_ID --project-name <your-project>
npx wrangler pages secret put CF_ACCESS_TEAM_DOMAIN --project-name <your-project>
npx wrangler pages secret put CF_ACCESS_AUD --project-name <your-project>
```

本物のスナップショット JSON はコミットしないでください。リモート KV へ入れるとき:

```
node scripts/upload-snapshot.mjs path\to\snapshot.json
```

中では `wrangler kv key put --binding BOOKSHELF snapshot --path <file> --remote` を、シェルを通さずに実行します。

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

自動ではデプロイしません。出すときは、Pages プロジェクト（以下 `<your-project>`）と KV namespace を作り、`wrangler.toml` の id を置き換え、secret を設定してから次を実行します。

```
npm run deploy
```

これは `wrangler pages deploy public --project-name <your-project>` です。`package.json` の `deploy` スクリプトのプロジェクト名は初期値のままなので、自分の Pages プロジェクト名に合わせて直してください。誰が開けるかは Cloudflare Access で決めてください。`CF_ACCESS_TEAM_DOMAIN` と `CF_ACCESS_AUD` を入れないと `/api/books` は常に 401 です。

## テスト

```
npm test
```

Notion の変換、Access JWT の検証（ヘッダなし・偽造・ユーザー・サービストークン・設定なし）、読了日の書き込み API（検証、Notion → KV の順序と失敗時の扱い）、Notion 失敗時の戻り先、Service Worker が本棚を端末に保存しないこと、ストア別のリンク名、「もう1回」が候補2件以上のとき今の本を引き直さないことなどを確認します。
