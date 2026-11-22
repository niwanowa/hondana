# Cloudflare の構成を作り、デプロイする

この文書は、本棚アプリを自分の Cloudflare アカウントで動かす手順です。リポジトリ内の `wrangler.toml` はプロジェクト名の初期値が `hondana` です。変えたいときは、その名前に合わせて Pages プロジェクトを作るか、`wrangler.toml` の `name` を合わせてください。以下ではプロジェクト名を `<your-project>` と書きます。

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
npm install
npx wrangler login
```

## 2. Pages プロジェクトと KV

```bash
# Pages プロジェクト（ダッシュボードでも可）
npx wrangler pages project create <your-project>

# KV 名前空間。表示された id を控える（リポジトリには書かない）
npx wrangler kv namespace create bookshelf
```

`wrangler.toml` のプレースホルダを、**手元のコピーだけ**で置き換えます。置き換えたファイルはコミットしないでください。

```toml
name = "<your-project>"
pages_build_output_dir = "public"
compatibility_date = "2025-09-03"

[[kv_namespaces]]
binding = "BOOKSHELF"
id = "<KV_NAMESPACE_ID>"
```

- バインディング名は **`BOOKSHELF`** で固定です（コードがこの名前を読むため）。
- 互換日は `wrangler.toml` のとおり `2025-09-03` を使います。フラグは不要です。
- 本番だけでなく、プレビュー環境にも同じ `BOOKSHELF` バインディングを付けてください。`wrangler pages deploy` は、このファイルの KV 設定をデプロイに含めます。ダッシュボードで付ける場合は Production と Preview の両方に追加します。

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
      "accounts": ["Kindle"],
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
# wrangler.toml の KV id を手元で置き換えた状態で
node scripts/upload-snapshot.mjs path/to/snapshot.json
```

中では `wrangler kv key put --binding BOOKSHELF snapshot --path <file> --remote` を、シェルを通さずに実行します。本物の蔵書 JSON はコミットしないでください。

## 6. デプロイ

```bash
npm test
npm run deploy
# 中身は: wrangler pages deploy public --project-name <your-project>
```

`wrangler.toml` の KV id は、デプロイに使う手元のコピーだけを置き換えてください。初回はダッシュボードでプロジェクトを作ってからでも構いません。

デプロイ後、3 節の環境変数が Production / Preview に入っていることを確認します。`CF_ACCESS_*` が無いと `/api/books` は 401 のままです。

## 7. 動作確認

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
