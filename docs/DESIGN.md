# 本棚 (hondana) 設計書

この文書は、リポジトリを初めて読む人向けに、本棚の構成と考え方をまとめたものです。内容は現在のコードに合わせています。具体的なホスト名、アカウント ID、KV namespace id、Access の AUD やチームドメインなどの値は書きません。

## 1. 目的

- 手元の電子書籍（複数ストア・複数アカウントにまたがる）を、携帯電話で表紙の棚として一覧する。
- 「次に何を読むか」を一冊だけランダムに選び、そのままストアのページを開けるようにする。
- 自分専用のアプリとして Cloudflare Access の内側で動かす。ただしリポジトリは公開できる形に保ち、秘密情報や実際の蔵書データは含めない。

画面は日本語、スマートフォン（幅 390px 前後）を主対象とし、デスクトップでも崩れないようにしています。

## 2. 全体アーキテクチャ

静的な SPA と API（Pages Functions）を、Cloudflare Pages の同じホスト名で配信します。ビルド工程はありません。

```mermaid
flowchart LR
  subgraph Browser["ブラウザ（SPA / PWA）"]
    UI["public/index.html<br/>public/js/*.js"]
    SW["Service Worker<br/>public/sw.js"]
  end

  subgraph CF["Cloudflare"]
    Access["Cloudflare Access<br/>（エッジでのログイン）"]
    subgraph Pages["Cloudflare Pages プロジェクト"]
      Static["静的ファイル public/<br/>+ _headers"]
      Fn["Pages Function<br/>GET /api/books"]
    end
    KV[("Workers KV<br/>binding: BOOKSHELF<br/>key: snapshot")]
    Cache[("Cache API<br/>caches.default<br/>約5分")]
  end

  Notion[("Notion<br/>データソース")]
  Operator["運用者の端末<br/>scripts/upload-snapshot.mjs"]

  UI -->|HTTPS| Access
  SW -.静的ファイルのみ.-> Access
  Access -->|Cf-Access-Jwt-Assertion 付きで転送| Static
  Access -->|Cf-Access-Jwt-Assertion 付きで転送| Fn
  Fn -->|JWT 検証用の公開鍵| Access
  Fn -->|NOTION_TOKEN があるとき| Notion
  Fn <--> Cache
  Fn -->|フォールバック / 既定| KV
  Operator -->|wrangler kv key put --remote| KV
```

構成の要点:

- ブラウザからのリクエストは、まずエッジの Cloudflare Access を通ります。
- `/api/books` の関数は、Access が付けた JWT を自分でも検証します（[5. 認証モデル](#5-認証モデル)）。
- 本のデータの取り出し方は 2 通りです。Notion を直接読む方法と、KV に置いたスナップショットを読む方法です（[4. データの流れ](#4-データの流れ)）。

## 3. Cloudflare 上の構成要素

| 要素 | 役割 | リポジトリ内の場所 |
| --- | --- | --- |
| Pages | `public/` を静的配信。プロジェクト名は `<your-project>`（自分で決める） | `wrangler.toml`（`pages_build_output_dir = "public"`）、`public/_headers` |
| Pages Functions | `GET /api/books` を実装 | `functions/api/books.js`、`functions/_lib/*.js` |
| Workers KV | スナップショット JSON を 1 キー（`snapshot`）だけ保存 | `wrangler.toml` の `[[kv_namespaces]]`（binding `BOOKSHELF`） |
| Cache API | Notion から読んだ結果を約5分保持 | `functions/api/books.js` |
| Access | 誰が開けるかを決める。設定はリポジトリの外 | なし（関数側の検証は `functions/_lib/access.js`） |

環境変数とバインディング（値はリポジトリに書きません）:

| 名前 | 種類 | 用途 |
| --- | --- | --- |
| `CF_ACCESS_TEAM_DOMAIN` | 変数 / secret | Access のチームドメイン（`https://` なし）。公開鍵 URL と発行者の確認に使う |
| `CF_ACCESS_AUD` | 変数 / secret | Access アプリケーションの Audience タグ |
| `NOTION_TOKEN` | secret | Notion インテグレーションのトークン（任意） |
| `NOTION_DATA_SOURCE_ID` | 変数 / secret | 問い合わせる Notion データソース（任意） |
| `BOOKSHELF` | KV バインディング | スナップショットの保存先 |
| `HONDANA_LOCAL_DEV_NO_ACCESS` | ローカル専用 | `1` かつ localhost / 127.0.0.1 / [::1] のときだけ Access 検証を省く |

ローカルでは `.dev.vars.example` を `.dev.vars`（gitignore 済み）にコピーして使います。

## 4. データの流れ

```mermaid
sequenceDiagram
  autonumber
  participant B as ブラウザ SPA
  participant A as Access（エッジ）
  participant F as /api/books
  participant C as Cache API
  participant N as Notion
  participant K as KV (BOOKSHELF)

  B->>A: GET /api/books（redirect: manual）
  A->>F: 転送 + Cf-Access-Jwt-Assertion
  F->>F: JWT 検証（失敗なら 401）
  alt NOTION_TOKEN と NOTION_DATA_SOURCE_ID がある
    F->>C: キャッシュ参照
    alt ヒット
      C-->>F: { generatedAt, books }
      F-->>B: 200 source: "notion"
    else ミス
      loop next_cursor が無くなるまで（page_size 100、各 10 秒でタイムアウト）
        F->>N: POST /v1/data_sources/{id}/query
        N-->>F: results
      end
      alt 全ページ成功
        F->>C: 保存（約5分）
        F-->>B: 200 source: "notion"
      else 途中で失敗
        F->>K: get("snapshot")
        F-->>B: 200 source: "snapshot"（無ければ 503）
      end
    end
  else Notion 未設定
    F->>K: get("snapshot")
    F-->>B: 200 source: "snapshot"（無ければ 503）
  end
```

### スナップショット

- 形は `{ "generatedAt": ISO 8601 文字列, "books": Book[] }` です。
- このリポジトリには、Notion からスナップショットを作る処理はありません。リポジトリの外で作った JSON ファイルを `scripts/upload-snapshot.mjs <file>` で KV に入れます。中では `wrangler kv key put --binding BOOKSHELF snapshot --path <file> --remote` をシェルを通さずに実行します。
- 本物のスナップショットはコミットしません。`.gitignore` で `snapshots/`、`data/`、`*.snapshot.json`、`bookshelf*.json` を除外しています。
- 開発用には、架空の6冊を `sample/snapshot.example.json` に置いています。

### ライブ取得とフォールバック

- Notion が設定されていれば、毎回（キャッシュが切れていれば）Notion を最後のページまで読みます。
- 問い合わせは `POST https://api.notion.com/v1/data_sources/{id}/query` です。ヘッダは `Authorization: Bearer <NOTION_TOKEN>` と `Notion-Version: 2025-09-03` です。
- Notion が失敗したとき（HTTP エラー、タイムアウト、ページ送りの途中での失敗）は、途中までの結果を返さず、KV のスナップショットに切り替えます。どちらも無ければ 503 です。
- 失敗のログはステータスと短いエラーコードだけで、トークンや Authorization ヘッダは出しません。
- キャッシュのキーは `<リクエストのオリジン>/__hondana-cache/notion-books/<データソース ID の SHA-256>` です。本番とプレビューでデータソースが違っても混ざりません。

### API の応答

```json
{ "generatedAt": "2026-01-01T00:00:00.000Z", "source": "notion", "books": [] }
```

- 成功時は `Cache-Control: private, max-age=60` です。エラー（401 / 503）は `private, no-store` です。どちらにも `X-Content-Type-Options: nosniff` を付けます。

## 5. 認証モデル

認証は二段構えです。

1. **エッジの Cloudflare Access**：ログインしていない利用者は Access のログインへ送られます。ここを通ったリクエストには、Access が `Cf-Access-Jwt-Assertion` ヘッダ（署名付き JWT）を付けます。
2. **関数内での JWT 検証**（`functions/_lib/access.js`）：Access の設定漏れ（例: pages.dev やプレビューのホスト名に Access が掛かっていない）があっても本棚が漏れないよう、`/api/books` はこの JWT を自分で検証します。

検証の内容:

- `CF_ACCESS_TEAM_DOMAIN` と `CF_ACCESS_AUD` のどちらかが無ければ、常に 401 にします（fail closed）。
- ヘッダの `alg` は `RS256` だけを受け付け、`kid` が必要です。
- 公開鍵は `https://<チームドメイン>/cdn-cgi/access/certs` から取り、Web Crypto で署名を検証します。外部ライブラリは使いません。
- 公開鍵はメモリに約5分キャッシュします。知らない `kid` が来たときは再取得しますが、強制的な再取得は30秒に1回までです。取得は5秒でタイムアウトします。
- 確認するクレームは `iss`（`https://<チームドメイン>`）、`aud`（`CF_ACCESS_AUD` を含むこと）、`exp`、`nbf` です。時計のずれは60秒まで許容します。
- メールなどの本人情報クレームは必須にしていません。Access のサービストークンで通ったリクエストの JWT にはメールが無く `common_name` が入りますが、これも署名・発行者・aud・期限が正しければ通ります。
- 拒否理由は短いコード（`missing`、`signature`、`audience` など）でだけログに出します。トークンは出しません。

運用上の注意:

- Access のアプリケーションは、独自ドメインだけでなく `*.pages.dev` の本番とプレビューのホスト名にも掛けてください。掛け漏れがあると、そのホスト名では静的ファイル（アプリの外枠）が見えてしまいます。本棚データは JWT 検証により 401 になります。
- ローカルの `wrangler pages dev` には Access がありません。`HONDANA_LOCAL_DEV_NO_ACCESS=1` を設定し、かつリクエストのホスト名が `localhost` / `127.0.0.1` / `[::1]` のときだけ検証を省きます。デプロイ先のホスト名ではこの設定は効きません。
- ブラウザ側は `/api/books` を `redirect: "manual"` で取得します。401 / 403、リダイレクト、JSON でない応答を「Access のセッション切れ」とみなし、「ログインし直す」ボタンを出します。このボタンはページ全体を再読み込みして、Access のログインを通します。

## 6. 画面

SPA は `public/js/app.js` にまとまっています。ルーティングはハッシュです（`#/` と `#/next`）。下部のタブバーで切り替えます。

### 本棚（`#/`）

- 検索欄：タイトルと作者を対象に、NFKC 正規化と小文字化をしてから部分一致で探します。全角半角や大文字小文字の違いは無視します（`public/js/search.js`）。
- 最終更新：API の `generatedAt` を表示します。
- 種類タブ：全部 / 漫画 / 技術書 / ラノベ / その他。それぞれ、検索結果の中での件数を出します。
- 表紙グリッド：2列（幅 720px 以上で3列、1024px 以上で4列）です。表紙は 2:3 の枠に `object-fit: contain` で収め、切り取りません。`loading="lazy"`、`referrerpolicy="no-referrer"` を付けます。タイトルは2行まで、成人向けの本にはバッジを付けます。
- 詳細シート：カードを押すとモーダルの `<dialog>`（`showModal()`）が開きます。
  - 表示する項目は、大きな表紙、タイトル、作者、種類、ジャンル、アカウント（チップ）、状態、持っている巻、成人向けの表示、ストアへのリンクです。
  - フォーカスはシートの中に留まります。閉じるボタン、背景のクリック、Escape で閉じ、閉じたあとは元のカードにフォーカスを戻します。
  - スマートフォンでは下からのシート、幅 720px 以上では中央のダイアログとして表示します。

### 次なに読む？（`#/next`）

- 種類チップ：全部 / 漫画 / 技術書 / ラノベ / その他で候補を絞ります。
- 「読了を除く」：どれかの本の `status` に「読了」が含まれるときだけ表示します。データ次第で現れたり消えたりします。
- 候補から一冊をランダムに選び、表紙、タイトル、作者、種類、アカウント、ストアへのリンクを表示します。
- 「もう1回」：候補が2冊以上あれば、今表示している本以外から選び直します（`public/js/pick.js` の `pickDifferent`）。切り替え時に短いフェードを付け、`prefers-reduced-motion` では止めます。
- レイアウト：縮むのは表紙だけ（最大 42vh）です。タイトルは2行、チップは1行に収めます。390×844 や 1280×800 でも、ストアへのリンクと「もう1回」がスクロールせずに見えます。

### 共通

- ストアへのリンク名は、リンク先のドメイン、次に `stores` から決めます。「DMMで開く」「Kindleで開く」「ストアで開く」のどれかです（`public/js/links.js`）。
- ストアとリンク文言の対応表は `public/js/store-links.config.js` の `STORE_LINKS` です。`{ label, hostPattern, namePattern }` の配列で、上から順に見ます。リンク先のホスト（小文字）が `hostPattern` に合えばその `label` を使い、どれにも合わなければ `stores` の各値を `namePattern` で調べ、ちょうど1種類の `label` に決まったときだけ使います。決まらなければ「ストアで開く」です。ストアを足すときは行を足すだけで、`links.js` は変えません（正規表現に `g` フラグは付けない）。
- 読み込み中とエラーの表示があります。エラーの「再読み込み」ボタンはページを再読み込みします。
- PWA：`manifest.webmanifest`（standalone、192/512 のアイコン）、apple-touch-icon、safe-area への対応があります。ダークモードは `prefers-color-scheme` に従います。
- Service Worker：静的ファイルだけを network-first でキャッシュします（[9. セキュリティ上の考慮](#9-セキュリティ上の考慮)）。

## 7. データモデルと Notion プロパティの対応

API が返す本（Book）の形と、Notion のプロパティとの対応です。変換は純粋関数 `mapNotionPage`（`functions/_lib/notion.js`）に一か所でまとめています。

| Book のフィールド | 型 | Notion プロパティ | Notion の型 | 備考 |
| --- | --- | --- | --- | --- |
| `id` | string | （ページ ID） | — | |
| `title` | string | 作品名 | title | テキストを連結 |
| `author` | string | 作者 | rich_text | |
| `kind` | string | 種類 | select | 漫画 / 技術書 / ラノベ / その他 |
| `genre` | string | ジャンル | select | |
| `accounts` | string[] | アカウント | multi_select | 例: アカウントA, アカウントB |
| `stores` | string[] | ストア | multi_select | リンク名の判定にも使う |
| `status` | string[] | 状態 | multi_select | 例: 未購入続刊あり, 完結, 読了 |
| `volumes` | string | 持っている巻 | rich_text | 自由記述 |
| `cover` | string | 表紙URL → 表紙 → ページカバー | url / files / cover | 最初に見つかった URL |
| `url` | string | 作品URL | url | ストアのページ |
| `adult` | boolean | 成人向け | checkbox | true のときだけ true |

- プロパティが無い、または型が違うときは、空文字・空配列・`false` にします。**select / multi_select の値は検証しません。** 未知の値でもそのまま返します。
- スナップショットも同じ Book の形で `books` に入れます。
- データベースのタイトルはアプリが見ません（運用例の名前は「本棚DB」）。再現手順と、必須・任意の見分け、選択肢の一覧は [SETUP-NOTION.md](SETUP-NOTION.md) にあります。

必須と任意（コードの振る舞い）:

- **作品名**だけが Notion のタイトルとして事実上必須です。他は空でも `/api/books` は 200 を返します。
- **種類**は空でもエラーになりませんが、空の本は「全部」タブにしか出ません。画面のタブに合わせ、漫画 / 技術書 / ラノベ / その他 の 4 値を推奨します。
- 表紙（`表紙URL` / `表紙` / ページカバー）と **作品URL** は、表紙画像とストアへのリンクのために推奨です。
- **状態**に「読了」が1冊でも含まれると、「次なに読む？」に「読了を除く」が出ます。この値を選択肢に含めることを推奨します。
- **作品ID** はアプリが読みません。

選択肢の一覧（運用例。アプリは強制しない）:

- 種類: 漫画、技術書、ラノベ、その他
- ジャンル: 少年マンガ、青年マンガ、女性マンガ、少女マンガ、ビジネス、小説・文芸、学術・語学、雑誌、雑学・エンタメ、暮らし・健康・美容
- アカウント: アカウントA、アカウントB、…（自分のアカウント名でよい）
- ストア: DMMブックス、Kindle（リンク文言は、URL のドメインを優先し、名前に dmm / fanza / kindle / amazon が含まれるかも見る）
- 状態: 未購入続刊あり、完結。加えて「読了」を推奨

## 8. デプロイと運用

### リポジトリに置かないもの

- 秘密（Notion トークンなど）、KV namespace id、Cloudflare アカウント ID、Access の AUD とチームドメイン、実際の蔵書やスナップショット。
- `wrangler.toml` の KV id はプレースホルダ `REPLACE_WITH_KV_NAMESPACE_ID` です。デプロイする人が自分の環境で置き換えます（置き換えたファイルはコミットしません）。アカウント ID は書きません。
- 秘密は `wrangler pages secret put <名前> --project-name <your-project>` で設定します。ローカルでは `.dev.vars` を使います。

### デプロイ

1. Pages プロジェクトと KV namespace を用意し、`wrangler.toml` の id を手元で置き換える。
2. `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`、必要なら `NOTION_TOKEN`、`NOTION_DATA_SOURCE_ID` を設定する。
3. Access アプリケーションを、独自ドメイン、pages.dev、プレビューのホスト名に掛ける。
4. `npm run deploy`（`wrangler pages deploy public --project-name <your-project>`。`package.json` の `deploy` スクリプトのプロジェクト名は自分の名前に合わせて直す）。

デプロイは自動化していません（CI はありません）。

### スナップショットの投入

```
node scripts/upload-snapshot.mjs path/to/snapshot.json
```

- プロジェクトの wrangler、無ければ Node に付いている npm の `npx-cli.js` を、node から直接（シェルなしで）起動します。

### 開発とテスト

```
npm install
npm test        # node --test
npm run dev     # wrangler pages dev
```

- テストは Node の組み込みテストランナーで動き、外部サービスには接続しません。対象は次のとおりです。
  - Notion の変換
  - JWT 検証（ヘッダなし、偽造、改ざん、aud / iss / 期限、ユーザーとサービストークン、設定なし）
  - `/api/books` のフォールバックとキャッシュキー
  - Service Worker が API を扱わないこと
  - ストア別のリンク名と https のみの表紙
  - `_headers` の内容
  - 「次なに読む？」のレイアウト上の制約
  - ランダム選択と検索
- テスト用の鍵と JWT は、実行時に `testing/access-jwt.js` で生成します。

## 9. セキュリティ上の考慮

- **JWT 検証**：[5. 認証モデル](#5-認証モデル)のとおり、Access の設定漏れがあっても API は fail closed です。
- **HTTP ヘッダ**（`public/_headers`、静的ファイルに適用）：
  - `Content-Security-Policy` の主な指定は次のとおりです。インラインのスクリプトとスタイルは使っていません。
    - `default-src 'self'`、`script-src 'self'`、`style-src 'self'`、`connect-src 'self'`
    - `img-src 'self' https: data:`（ストアの CDN の表紙を出すため）
    - `object-src 'none'`、`base-uri 'none'`、`form-action 'none'`、`frame-ancestors 'none'`
  - `X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin`、`X-Frame-Options: DENY`
  - `/sw.js` には `Cache-Control: no-cache` を付けます。
- **表紙は https のみ**：`safeImageSrc` は https の URL と同じオリジンのパスだけを許し、それ以外はプレースホルダにします。表紙には `referrerpolicy="no-referrer"` を付けます。ストアへのリンクは http / https のみで、`target="_blank"` と `rel="noopener noreferrer"` を付けます。
- **本棚を端末に保存しない**：Service Worker は `/api/*` と `/cdn-cgi/*` には関与せず、ネットワークに任せます。静的ファイルでも、リダイレクトされた応答（Access のログイン画面かもしれないもの）や他オリジンの応答はキャッシュしません。
- **ログ**：Notion と Access の失敗は、ステータスと短いコードだけを記録します。
- **アップロードスクリプト**：シェルを通さずに起動するので、ファイルパスがコマンドとして解釈されることはありません。
- **公開前の確認**：公開に切り替える前に、`git log -p --all` でトークン、メールアドレス（コミット作者の noreply を除く）、32桁の16進 ID、KV id などが履歴に無いことを確認してください。ローカルにしかない ref（ツールが作るチェックポイントなど）も含めて確認し、見つかったら公開前に履歴や ref から取り除きます。

## 10. 既知の制限

- **読み取り専用**：アプリから本の追加・編集・読了の記録はできません。データの正本は Notion か、KV のスナップショットです。
- **スナップショットの生成はリポジトリ外**：Notion などからスナップショット JSON を作る手順は、このリポジトリに含まれていません。
- **Notion のライブ取得は毎回全件**：キャッシュが切れるたびに、データソース全体を100件ずつ順に読みます。件数が多いと最初の表示が遅くなり、ページごとの10秒のタイムアウトや Notion のレート制限で失敗しやすくなります（その場合はスナップショットに切り替わります）。
- **キャッシュは場所ごと**：Cache API と公開鍵のメモリキャッシュは、データセンターや isolate ごとです。Notion の変更が反映されるまで、最大で約5分（ブラウザ側でさらに最大60秒）かかります。
- **オフラインでは本棚を表示できない**：プライバシーのため API の応答を端末に保存しないので、オフラインではエラー表示になります。
- **Access の設定漏れ時の静的ファイル**：静的ファイルは関数を通らないので、Access を掛け忘れたホスト名ではアプリの外枠（データなし）が見えます。
- **画像の CSP は広め**：表紙の CDN を限定していないので、`img-src` は `https:` 全体を許可しています。
- **ローカルバイパス**：`HONDANA_LOCAL_DEV_NO_ACCESS` を使うと、ローカルでは認証の挙動を確かめられません。JWT 検証はテストで確認しています。
- **ランダム選択**は `Math.random` による一様選択です。履歴や重み付けはありません。

## 11. 今後の課題

- **Notion とのライブ同期の改善**：差分取得、定期実行（Cron Triggers など）でのスナップショット自動更新、Notion の変更を待たずにキャッシュを更新する仕組み。
- **スナップショット生成スクリプト**：Notion から `{ generatedAt, books }` を作るスクリプトをリポジトリに含める（秘密は環境変数から読む）。
- **Kindle などの取り込み**：ストアの購入履歴から、蔵書の登録を半自動化する。
- **読書状態の記録**：アプリから「読了」などを Notion に書き戻す（書き込み権限と CSRF 対策の設計が必要）。
- **表紙の CDN を限定**：`img-src` を、実際に使う表紙の配信元だけに絞る。
- **「次なに読む？」の選び方**：未読や続刊ありを優先する、最近出た本を避けるなどの重み付け。
- **E2E テスト**：実際のブラウザでのレイアウト確認（主要な画面サイズでのボタンの位置など）を CI で自動化する。
