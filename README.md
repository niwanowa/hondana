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
- `functions/_lib/present.js` … 複数アカウントで持っている本を、巻数の多いアカウントの表示にする（`holdings`）
- `public/_headers` … CSP、`X-Content-Type-Options`、`Referrer-Policy`
- `scripts/upload-snapshot.mjs` … スナップショット JSON を KV へ入れる
- `scripts/deploy.mjs`、`scripts/check-prod.mjs`、`scripts/rollback.mjs` … 本番のデプロイ、デプロイ後の確認、戻し（[デプロイ](#デプロイ)）

`GET /api/books` は次の JSON を返します。

```json
{ "generatedAt": "2026-01-01T00:00:00.000Z", "source": "notion", "books": [] }
```

`source` は `"notion"` または `"snapshot"` です。ブラウザ向けの `Cache-Control` は `private, max-age=60` です。

- `NOTION_TOKEN` と `NOTION_DATA_SOURCE_ID` があるとき、Notion のデータソースを `page_size: 100` で最後まで読みます。変換結果は Cache API に約5分だけ置きます。Notion が失敗したときは KV のスナップショットに戻します。
- Notion への問い合わせは 10 秒でタイムアウトします。失敗時のログはステータスとコードだけで、トークンは出しません。キャッシュのキーにはリクエストのオリジンとデータソース ID のハッシュが入るので、本番とプレビューで混ざりません。
- どちらも無いときは KV バインディング `BOOKSHELF` のキー `snapshot` を読みます。中身は `{ "generatedAt", "books" }` です。無ければ 503 の JSON です。

本の形は `id`, `title`, `author`, `kind`, `genre`, `accounts`, `stores`, `status`, `volumes`, `cover`, `url`, `adult`, `finishedOn` です。Notion のプロパティ名は `作品名`、`作者`、`種類`、`ジャンル`、`アカウント`、`ストア`、`状態`、`持っている巻`、`表紙URL`（無ければ `表紙` の先頭ファイル、さらにページカバー）、`作品URL`、`成人向け`、`読了日` です。

スナップショットの行には、任意でアカウントごとの控え `holdings` を足せます。あるときは、巻数の多いアカウントの `accounts`・`volumes`・`url`・`cover`・`stores` を返します。`holdings` 自体は応答に出しません。決め方は [docs/DESIGN.md の「複数アカウントの表示」](docs/DESIGN.md#複数アカウントの表示) にあります。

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

本番の KV バインディングと環境変数・secret は、Cloudflare のダッシュボード（Pages プロジェクトの設定）で管理します。`wrangler.toml` の KV id はプレースホルダ `REPLACE_WITH_KV_NAMESPACE_ID` のままで、デプロイには使いません（[デプロイ](#デプロイ)）。ローカル開発と `scripts/upload-snapshot.mjs` で KV を使うときだけ、手元のコピーで置き換えます（コミットしない）。アカウント ID はファイルに書きません。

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

本番は手動デプロイです。Pages プロジェクトは Git と連携しておらず、CI からもデプロイしません。KV バインディングと環境変数はダッシュボードで設定済みのものを使い、デプロイでは変えません。

認証は、環境変数 `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を渡します。トークンの権限は **Cloudflare Pages: 編集** と **アカウント設定: 読み取り** を想定しています（後者が必要かどうかは未確認）。

```
npm ci
npm run deploy:dry-run   # 確認だけ。本番には上げない
npm run deploy           # origin/main の先端を本番へ
npm run check:prod       # デプロイ後の確認
```

`npm run deploy`（`scripts/deploy.mjs`）は次の順に進み、どこかで引っかかれば止まります。

1. `git fetch origin main` のあと、作業ツリーに未コミットの変更（追跡していないファイルも含む）があるか、HEAD が `origin/main` と違えば止まる。
2. `node --test`（`npm test` と同じ）が通らなければ止まる。
3. Pages の本番ブランチが `main` でなければ止まる。今の本番のデプロイ（戻し先）の ID とコミットを表示し、そのコミットが `origin/main` に含まれていない、記録されていない、または未コミットの変更を含むときは、上書きで変更が消えるおそれがあるので止まる。
4. そのコミットの `public/`・`functions/`・`package.json` だけを、リポジトリ外の一時フォルダに書き出す。`wrangler.toml` は書き出さない（一時フォルダより上に wrangler の設定ファイルがあっても止まる）。
5. 一時フォルダで `wrangler pages deploy public --project-name hondana --branch main --commit-hash <SHA> --commit-message=<件名> --commit-dirty=false` を実行する。
6. 戻すときのコマンドと新しい本番のデプロイを表示し、一時フォルダを消す。本番がそのコミットになったことを確かめられなければ、終了コード 1 で終わる。

`npm run deploy:dry-run` は 1〜4 まで同じように進み、5 のコマンドを表示するだけで上げません。認証情報が無くても動き、そのときは 3 を飛ばします。`npm run deploy --dry-run` のように書いても、上げずに dry-run になります。知らないオプションや余分な引数があれば止まります。

今の本番のコミットが記録されていないとき（初めてのデプロイも含む）に、確かめたうえで続けるには `npm run deploy -- --allow-unknown-production` を使います。

`wrangler.toml` を使わないのは、本番の KV と環境変数をダッシュボードで管理しているためです。リポジトリ直下で `wrangler pages deploy` を直接実行すると、`wrangler.toml` のプレースホルダの KV id が使われ、`wrangler.toml` に無い `CF_ACCESS_*` などの変数も外れるおそれがあります（コードと Wrangler の説明からの見立てで、試してはいません）。直接実行しないでください。

`npm run check:prod`（`scripts/check-prod.mjs`、読み取りだけ）は次を確かめます。

- 今の production デプロイが成功していて、コミットが `origin/main` の先端と同じで、未コミットの変更を含まない
- 本番の設定と今の本番デプロイの両方に、仮の値でない `BOOKSHELF` と、`CF_ACCESS_TEAM_DOMAIN`・`CF_ACCESS_AUD` がある（値は表示しない）
- 未認証の `/` と `/api/books` が、本番のホスト名でもデプロイ固有の URL でも、Access のログインへ回される

### 戻し方

```
npm run rollback                          # 最近の production デプロイの一覧（読み取りだけ）
npm run rollback -- <デプロイ ID>         # 戻し先の確認だけ（読み取りだけ）
npm run rollback -- <デプロイ ID> --yes   # 本番をそのデプロイに戻す
```

デプロイ ID は完全な UUID で指定します。成功した production のデプロイで、今の本番と違うものだけを受け付けます。中では Cloudflare API の Pages の rollback（`POST .../deployments/<ID>/rollback`）を呼びます。`npm run deploy` は始めに戻し先の ID を表示し、終わりに戻すときのコマンドを表示します。

ダッシュボードからも戻せます。Workers & Pages → プロジェクト → デプロイ で戻し先のメニューを開き、「このデプロイにロールバック」を選びます。

自分の環境に作り直すときは、プロジェクト名 `hondana` を `scripts/lib/deploy-rules.mjs` の `PROJECT_NAME` で変えます。誰が開けるかは Cloudflare Access で決めてください。`CF_ACCESS_TEAM_DOMAIN` と `CF_ACCESS_AUD` を入れないと `/api/books` は常に 401 です。構成の作り方は [docs/SETUP-CLOUDFLARE.md](docs/SETUP-CLOUDFLARE.md) にあります。

## テスト

```
npm test
```

Notion の変換、Access JWT の検証（ヘッダなし・偽造・ユーザー・サービストークン・設定なし）、読了日の書き込み API（検証、Notion → KV の順序と失敗時の扱い）、Notion 失敗時の戻り先、Service Worker が本棚を端末に保存しないこと、ストア別のリンク名、「もう1回」が候補2件以上のとき今の本を引き直さないことなどを確認します。デプロイ用スクリプトの判定（未コミットの変更や HEAD の不一致で止まること、書き出すファイル、Access のログインへのリダイレクトの判定、戻し先の条件）もテストします。これらのテストは Cloudflare には接続しません。
