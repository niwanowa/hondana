# Cloudflare の構成を作り、デプロイする

この文書は、本棚アプリを自分の Cloudflare アカウントで動かす手順です。デプロイ用のスクリプトはプロジェクト名 `hondana` を使います（`scripts/lib/deploy-rules.mjs` の `PROJECT_NAME`）。別の名前にするときは、そこと `wrangler.toml` の `name` を合わせてください。以下ではプロジェクト名を `<your-project>` と書きます。

運用の前提は次のとおりです。

- Pages プロジェクトは Git と連携しない（Direct Upload）。デプロイは手元から `npm run deploy` で行う。
- KV バインディング、互換日、環境変数・secret は**ダッシュボード（Pages プロジェクトの設定）で管理**する。デプロイには `wrangler.toml` を含めないので、デプロイで設定は変わらない。
- `wrangler.toml` は、ローカル開発（`npm run dev`）と `scripts/upload-snapshot.mjs` のためのものです。KV id はプレースホルダのままコミットします。

アカウント ID、KV namespace id、Access の AUD、チームドメイン、メールアドレス、トークンなどの**値は書きません**。プレースホルダを自分の値に置き換えてください。

## 無料枠の目安（2026 年時点）

次の組み合わせは、個人の蔵書を少数の利用者だけで見る用途なら、無料枠に収まりやすいです。上限は変わるので、公式の料金表で確認してください。

- **Pages**: 静的ファイルと Functions の配信
- **Workers KV**: スナップショット 1 キー程度なら、無料枠の読み書き回数に収まりやすい
- **Cloudflare Access（Zero Trust）**: 無料プランでも、少数の利用者（目安 50 ユーザーまで）のアプリケーションを作れる
- **Notion API**: 公式のレート制限あり。キャッシュが切れるたびに全件取得するので、冊数が多いと失敗しやすく、そのときはスナップショットに切り替わります

独自ドメインは不要です。`*.pages.dev` のまま Access を掛けて使えます。

## 1. 準備

- Node.js（このリポジトリのテストと Wrangler が動く版）
- Cloudflare アカウント
- このリポジトリのクローン

```bash
npm ci
```

Wrangler の認証は、環境変数 `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を渡します。デプロイ、確認、戻しのスクリプトもこの 2 つを読みます。トークンはダッシュボードで作り、権限は次の 2 つを想定しています。

- アカウント / **Cloudflare Pages: 編集**
- アカウント / **アカウント設定: 読み取り**（必要かどうかは未確認）

KV へスナップショットを入れる（5 節の B）なら、KV を書く権限（Workers KV Storage: 編集）も要るはずです（未確認）。トークンの値はリポジトリやコマンド履歴に残さず、パスワードマネージャーなどから環境変数として渡してください。ローカル開発だけなら `npx wrangler login` でも構いません。

## 2. Pages プロジェクトと KV

```bash
# Pages プロジェクト（ダッシュボードでも可）
npx wrangler pages project create <your-project>

# KV 名前空間。表示された id を控える（リポジトリには書かない）
npx wrangler kv namespace create bookshelf
```

ダッシュボードの Workers & Pages → `<your-project>` → 設定 で、Production と Preview の両方に次を付けます。

- KV バインディング: 変数名 **`BOOKSHELF`**、上で作った namespace
- 互換日: `2025-09-03`（フラグは不要）

ローカル開発やスナップショットの投入で KV id が要るときは、`wrangler.toml` のプレースホルダを**手元のコピーだけ**で置き換えます。置き換えたファイルはコミットしないでください。デプロイはこのファイルを使いません。

```toml
name = "<your-project>"
pages_build_output_dir = "public"
compatibility_date = "2025-09-03"

[[kv_namespaces]]
binding = "BOOKSHELF"
id = "<KV_NAMESPACE_ID>"
```

- バインディング名は **`BOOKSHELF`** で固定です（コードがこの名前を読むため）。
- `wrangler.toml` があるディレクトリで `wrangler pages deploy` を実行すると、Wrangler はこのファイルの設定（プレースホルダの KV id を含む）をデプロイに使い、ファイルに無い変数はそのデプロイから外れるおそれがあります（Wrangler の説明とコードからの見立てで、試してはいません）。そのため `npm run deploy` は `wrangler.toml` を含めずにデプロイします（6 節）。

## 3. 環境変数と secret

コードが読む名前は次のとおりです。値はダッシュボード、または `wrangler pages secret put` で入れます。リポジトリや `wrangler.toml` の `[vars]` に実値を書かないでください。

| 名前 | 入れ方 | 必須 | 用途 |
| --- | --- | --- | --- |
| `CF_ACCESS_TEAM_DOMAIN` | secret またはプレーンな変数 | **必須**（無いと `/api/books` は常に 401） | Access のチームドメイン。`https://` なし。形は `<team>.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | 同上 | **必須**（同上） | Access アプリケーションの Audience（AUD）タグ |
| `NOTION_TOKEN` | **secret** | **読了の記録（書き込み）に必須**。ライブ取得にも使う | Notion 内部インテグレーションのトークン（Read content と Update content）。無いと `PATCH /api/books/:id` は 503。`GET` はスナップショットを返し続ける |
| `NOTION_DATA_SOURCE_ID` | secret または変数 | ライブ取得するとき（トークンと両方必要） | 問い合わせるデータソースの ID。書き込みには不要 |
| `HONDANA_LOCAL_DEV_NO_ACCESS` | ローカルの `.dev.vars` のみ | ローカル開発時 | `1` のとき、ホストが localhost / 127.0.0.1 / [::1] なら Access 検証を省略。**本番の secret には入れない** |
| `BOOKSHELF` | KV バインディング | スナップショットを使うとき、**読了の記録をするとき** | キー `snapshot` を読む。書き込み時はその本の `finishedOn` だけを書き換えて保存する |

`NOTION_TOKEN` だけを設定し `NOTION_DATA_SOURCE_ID` を設定しない構成では、読み込みは KV のスナップショット、読了の記録は Notion と KV の両方、になります。

Production と Preview の両方に、同じ名前で設定してください。

ローカルでは `.dev.vars.example` を `.dev.vars` にコピーして値を入れます（gitignore 済み）。

```bash
npx wrangler pages secret put CF_ACCESS_TEAM_DOMAIN --project-name <your-project>
npx wrangler pages secret put CF_ACCESS_AUD --project-name <your-project>
# 読了の記録（書き込み）に必須。ライブ取得にも使う:
npx wrangler pages secret put NOTION_TOKEN --project-name <your-project>
# ライブで Notion を読むときだけ:
npx wrangler pages secret put NOTION_DATA_SOURCE_ID --project-name <your-project>
```

## 4. Zero Trust / Access アプリケーション

`/api/books` と `/api/books/:id` は、エッジの Access に加えて、関数内でも `Cf-Access-Jwt-Assertion` を検証します。Access を掛け忘れると静的ファイル（アプリの外枠）が見えてしまうので、次のホスト名を**両方**アプリケーションに含めてください。

- 本番: `<your-project>.pages.dev`（独自ドメインを使うならそれも）
- プレビュー: `*.<your-project>.pages.dev`

手順の概要:

1. Cloudflare ダッシュボード → Zero Trust → Access → Applications → Add an application → Self-hosted。
2. 公開先（destination）に、上の本番とプレビューを入れる。
3. セッション時間の例: `720h`（30 日）。短くしても構いません。
4. ポリシーを 1 つ以上作る。
   - 種類: Allow
   - Include: 自分のメールアドレス（必要な家族・自分用のアドレスだけ。リポジトリに書かない）
5. 作成後、アプリケーションの **Application Audience (AUD) Tag** を控える。これが `CF_ACCESS_AUD` です。
6. チームドメイン（`<team>.cloudflareaccess.com`）は Zero Trust の設定にあります。これが `CF_ACCESS_TEAM_DOMAIN` です。

関数は JWT の署名（`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` の JWKS）、発行者、`aud`、有効期限を確認します。メール必須ではありません。

### （任意）自動確認用のサービストークン

CI やスクリプトから HTML / API を確認するとき、ブラウザのログインの代わりに使います。

1. Zero Trust → Access → Service credentials（Service Auth）でトークンを作る。
2. 同じ Access アプリケーションに、**Service Auth**（`non_identity`）のポリシーを追加し、Include にそのサービストークンを入れる。
3. リクエストヘッダ `CF-Access-Client-Id` と `CF-Access-Client-Secret` を付ける。Access がエッジで通し、関数へは通常の JWT が付きます。

クライアント ID とシークレットはリポジトリに書かないでください。

## 5. データの入れ方

2 通りあります。どちらも API の応答は次の形です。

```json
{ "generatedAt": "2026-01-01T00:00:00.000Z", "source": "notion", "books": [] }
```

`source` は `"notion"` または `"snapshot"` です。

### A. Notion をライブで読む

[SETUP-NOTION.md](SETUP-NOTION.md) のとおりデータベースとインテグレーションを用意し、`NOTION_TOKEN` と `NOTION_DATA_SOURCE_ID` を設定します。キャッシュが無ければ Notion を全件読み、約 5 分 Cache API に置きます。失敗（タイムアウトやページ送りの途中失敗を含む）では部分結果を返さず、KV のスナップショットへ切り替えます。スナップショットも無ければ 503 です。

### B. スナップショットを KV に置く

このリポジトリには、Notion からスナップショット JSON を**生成する**スクリプトはありません。あるのは投入用の `scripts/upload-snapshot.mjs` だけです。自分で JSON を作るか、ライブ取得だけを使う必要があります。

キー名は **`snapshot`**、バインディングは **`BOOKSHELF`** です。形は次のとおりです（フィールドは Notion 由来のライブ応答と同じ Book です）。

```json
{
  "generatedAt": "2026-01-01T00:00:00.000Z",
  "books": [
    {
      "id": "sample-book-1",
      "title": "星の地図帳",
      "author": "架空 花子",
      "kind": "漫画",
      "genre": "少年マンガ",
      "accounts": ["アカウントA"],
      "stores": ["Kindle"],
      "status": ["完結"],
      "volumes": "1〜3巻",
      "cover": "https://example.com/covers/star-atlas.jpg",
      "url": "https://example.com/books/star-atlas",
      "adult": false,
      "finishedOn": "2026-11-22"
    }
  ]
}
```

より長い架空データは `sample/snapshot.example.json` にあります。`id` は一意なら何でも構いません（ライブ取得では Notion のページ ID になります）。`cover` は https の URL、または同一オリジンのパスです。

- `finishedOn` は Notion の **読了日** です。`"YYYY-MM-DD"` なら読了、`null`（またはフィールド無し）なら未読です。**状態** の値は読了の判定に使いません。
- アプリから読了を記録するには、`id` が Notion のページ ID である必要があります。ページ URL の末尾の 32 桁の16進（ハイフンなし）でも、ハイフン付きの UUID でも構いません。架空の `sample-...` のような id の本は記録できません（400）。
- 同じ作品を複数アカウントで持っているときは、行に任意の `holdings`（アカウントごとの `account`・`volumes`・`url`・`cover`・`stores`）を足せます。`GET /api/books` は巻数の多いアカウントの値をその本の表示にし、`holdings` 自体は応答から外します。`holdings` が無い行はそのまま返します。決め方は [DESIGN.md の「複数アカウントの表示」](DESIGN.md#複数アカウントの表示) にあります。

### 読了の記録（書き込み API）

アプリの詳細シートの「読了にする」「読了日の変更」「読了を取り消す」は、次の API を呼びます。書き換えるのは 読了日 だけです。

```
PATCH /api/books/:id
Content-Type: application/json

{ "finishedOn": "2026-11-22" }   # 読了日を設定・変更
{ "finishedOn": null }           # 読了日を空にする（"" も同じ意味）
```

- 認証は `GET /api/books` と同じ Access JWT 検証です（fail closed、ローカルバイパスも同じ条件）。
- `:id` は 32 桁の16進かハイフン付き UUID。KV のスナップショット `books` にその本が無ければ **404**、形が違えば **400**。`finishedOn` は実在する日付の `YYYY-MM-DD` か `null` だけで、それ以外（`2026-02-31`、時刻付き、他の書式、余分なキー）は **400**。JSON 以外は **415**、PATCH 以外は **405**、別オリジンからの `Origin` は **403** です。
- 処理順は (1) Notion `PATCH https://api.notion.com/v1/pages/{id}`（`Notion-Version: 2025-09-03`、ハイフン付き UUID に直して送る）、(2) KV `snapshot` のその本の `finishedOn` だけを書き換えて保存、です。Notion が失敗したら KV は書かずに **502**。Notion 成功後に KV が失敗したら **502**（`notionUpdated: true`）。どちらも同じ値を書くだけなので、そのまま再試行して構いません。
- `NOTION_TOKEN` が無い、`BOOKSHELF` が無い、スナップショットが無いときは **503** です。
- 成功は **200** で `{ "id": "<スナップショットの id>", "finishedOn": "2026-11-22" | null }`。応答は常に `Cache-Control: private, no-store` です。
- ライブ取得を使っている場合は、そのデータセンターの Cache API の本棚キャッシュも消します（他の場所では最大約 5 分古いままのことがあります）。

作ったファイルをリモート KV へ入れる:

```bash
# wrangler.toml の KV id を、手元のコピーだけでダッシュボードの BOOKSHELF と同じ namespace に置き換えた状態で
node scripts/upload-snapshot.mjs path/to/snapshot.json
```

中では `wrangler kv key put --binding BOOKSHELF snapshot --path <file> --remote` を、シェルを通さずに実行します。本物の蔵書 JSON はコミットしないでください。

## 6. デプロイ

手動デプロイです。`origin/main` の先端だけを本番に上げます。1 節の環境変数 `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を渡して実行します。

```bash
git fetch origin main
git switch --detach origin/main   # または main を origin/main に合わせる
npm ci
npm run deploy:dry-run            # 確認だけ。本番には上げない
npm run deploy
```

`npm run deploy`（`scripts/deploy.mjs`）がすること:

1. `git fetch origin main` のあと、未コミットの変更（追跡していないファイルも含む）があるか、HEAD が `origin/main` と違えば止まる。
2. `node --test` が通らなければ止まる。
3. Pages の本番ブランチが `main` でなければ止まる。今の本番のデプロイ（戻し先）の ID とコミットを表示し、そのコミットが `origin/main` に含まれていない、記録されていない、または未コミットの変更を含むときは止まる。
4. コミットの `public/`・`functions/`・`package.json` だけを、OS の一時フォルダに書き出す。`wrangler.toml` は含めない。一時フォルダより上に `wrangler.toml` / `wrangler.json` / `wrangler.jsonc` / `.wrangler/deploy/config.json` があれば止まる。
5. その一時フォルダで `wrangler pages deploy public --project-name <your-project> --branch main --commit-hash <SHA> --commit-message=<件名> --commit-dirty=false` を実行する。
6. 戻すときのコマンドと新しい本番のデプロイを表示する。本番がそのコミットになったことを確かめられなければ、終了コード 1 で終わる。成功しても失敗しても一時フォルダは消す。

`npm run deploy:dry-run` は 5 のコマンドを表示するだけで、上げません。認証情報が無くても 1・2・4 は動きます（3 は飛ばします）。`npm run deploy --dry-run` のように書いても、上げずに dry-run になります。知らないオプションや余分な引数があれば止まります。

今の本番のコミットが記録されていないとき（初めてのデプロイも含む）は 3 で止まります。main に無い変更が無いことを確かめたうえで続けるなら、`npm run deploy -- --allow-unknown-production` を使います。

設定（KV、互換日、環境変数、secret）はダッシュボードのものがそのまま使われ、デプロイでは変わりません。初めてのときは、3 節の環境変数が Production / Preview に入っていることを先に確かめてください。`CF_ACCESS_*` が無いと `/api/books` は 401 のままです。

リポジトリ直下で `wrangler pages deploy` を直接実行しないでください。`wrangler.toml` のプレースホルダの KV id が使われるおそれがあります（2 節）。

### 戻し方

```bash
npm run rollback                          # 最近の production デプロイの一覧（読み取りだけ）
npm run rollback -- <デプロイ ID>         # 戻し先の確認だけ（読み取りだけ）
npm run rollback -- <デプロイ ID> --yes   # 本番をそのデプロイに戻す
```

- 戻し先の ID は、`npm run deploy` が始めに「今の本番（戻し先）」として表示します。
- ID は完全な UUID で指定します。ID が無い、`--yes` が無いときは本番を変えません。
- 成功した production のデプロイで、今の本番と違うものだけを受け付けます。
- 中では Cloudflare API の `POST /accounts/<アカウント>/pages/projects/<your-project>/deployments/<ID>/rollback` を呼びます。
- ダッシュボードからも戻せます。Workers & Pages → `<your-project>` → デプロイ で戻し先のメニューを開き、「このデプロイにロールバック」を選びます。

戻したあとの `npm run check:prod` は、戻し先のコミットが `origin/main` の先端と違えばコミットの確認が NG になります。設定と Access の確認はそのまま使えます。`--yes` を付けた実際のロールバックは未確認です。

## 7. 動作確認

デプロイのあと、まず次を実行します（読み取りだけ。1 節の環境変数が要ります）。

```bash
npm run check:prod
```

- 今の production デプロイが成功していて、コミットが `origin/main` の先端と同じで、未コミットの変更を含まないか
- 本番の設定と今の本番デプロイの両方に、仮の値でない `BOOKSHELF` と、`CF_ACCESS_TEAM_DOMAIN`・`CF_ACCESS_AUD` があるか（値は表示しない）
- 未認証（リダイレクトを追わない）の `/` と `/api/books` が、本番のホスト名とそのデプロイ固有の URL の両方で、Access のログイン（`https://<team>.cloudflareaccess.com/cdn-cgi/access/login/...`）へ回されるか

どれかが通らなければ終了コード 1 です。ログイン後の画面は、下の表のとおりブラウザで確かめます。

`<origin>` は `https://<your-project>.pages.dev` です。

| 確認 | 期待 |
| --- | --- |
| ログアウトしたブラウザ、またはヘッダ無しで `GET <origin>/api/books`（リダイレクトを追わない） | Access のログインへ **302**。関数まで届いた場合は **401** |
| 許可したメールでログインして棚を開く | 本棚が出る。`GET <origin>/api/books` は **200** で `{ generatedAt, source, books }` |
| （任意）サービストークンの 2 ヘッダを付けて同じ API | **200** |
| `source` | ライブ設定ありなら `"notion"`、無ければ `"snapshot"`。どちらも無ければ 503 |
| 種類タブ | 全部 / 漫画 / 技術書 / ラノベ / その他 |
| 「次なに読む？」 | 表紙・タイトル・ストアへのリンク・「もう1回」が、スクロールせず見える |
| 詳細シートで「読了にする」 | 日本時間の今日が入り、表紙に「読了」バッジが付く。Notion の 読了日 にも同じ日付が入る |
| 「読了を取り消す」 | 未読に戻り、Notion の 読了日 が空になる |
| ヘッダ無しで `PATCH <origin>/api/books/<id>` | Access のログインへ 302、関数まで届いた場合は 401 |
| 表紙 | 外部 CDN の https 画像が表示される（CSP で `img-src` に `https:` を許可している） |
| 未ログインで静的ファイルだけ見える場合 | Access の公開先に `*.<your-project>.pages.dev` が含まれているか確認 |

ローカル確認:

```bash
# .dev.vars に HONDANA_LOCAL_DEV_NO_ACCESS=1 と、必要なら Notion / ローカル KV
npm run dev
npm test
```

`npm run dev` は `wrangler pages dev` です。Access は付きません。本番ホストでは `HONDANA_LOCAL_DEV_NO_ACCESS` は効きません。

## 8. うまくいかないとき

- **/api/books が常に 401**: `CF_ACCESS_TEAM_DOMAIN` と `CF_ACCESS_AUD` が、その環境（Production / Preview）に入っているか。AUD はアプリケーションのものと一致しているか。
- **302 のあとログインできない**: Access の許可メール、アプリケーションの公開先ホスト名。
- **200 だが books が空 / 503**: スナップショット未投入、または Notion の共有・データソース ID 違い。ライブ失敗時はスナップショットへ落ちます。
- **プレビューだけスナップショットが無い**: Preview にも `BOOKSHELF` バインディングが付いているか。
- **「読了の記録が設定されていません」（503）**: その環境に `NOTION_TOKEN` と `BOOKSHELF` があるか。
- **「Notion に保存できませんでした」（502）**: インテグレーションに Update content があるか、データベースが共有されているか、プロパティ名が「読了日」（日付）か。ログには `notion: page update failed status=<HTTP> code=<コード>` だけが出ます。
- **「その本は本棚にありません」（404）**: KV のスナップショットにその本が無い（Notion に追加したばかりなど）。スナップショットを作り直して投入してください。
