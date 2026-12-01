# AI質問アプリ V2 実装手順書

* **対象ファイル:** `docs/ai/v2/implementation-plan.md`
* **参照元:** `docs/ai/v2/requirements.md`、`docs/ai/v2/design.md`
* **ステータス:** 実装計画（未着手・コードおよびDB変更前）
* **重要ルール:**
  * 本手順書は上から順に 1 タスクずつ実行し、**「次へ進む条件」**を満たしてから次のタスクへ進むこと。
  * V1（`src/apps/ai/`）、TODO アプリ（`src/apps/todo/`）、TOP 画面等の既存機能は絶対に破壊しないこと。
  * 本環境ではリポジトリ内の実ファイル（`package.json` の具体的な script 名や `db.ts` のコード等）を直接参照できないため、実コード確認が必要な箇所には **【要確認】** を明記している。着手時に各自のローカル環境で確認すること。

---

## 1. 全体スケジュール（フェーズとタスク一覧）

| フェーズ | タスクID | タスク名 | 対応REQ / DES |
| :--- | :--- | :--- | :--- |
| **Phase 1: 準備・既存確認** | **TASK-V2-01** | 既存コード確認・V1/TODO/TOPの疎通確認・作業ブランチ作成 | REQ-V2-09 / DES-V2-07 |
| **Phase 2: DB・会話基盤API** | **TASK-V2-02** | V2専用テーブル（会話・往復）のSQL作成とDB反映 | REQ-V2-06, REQ-V2-09 / DES-V2-06 |
| | **TASK-V2-03** | Model層の作成と公開停止ミドルウェア・ルーター骨格の登録 | REQ-V2-09, REQ-V2-10 / DES-V2-01, DES-V2-07, DES-V2-09 |
| | **TASK-V2-04** | 会話作成（POST）・一覧取得（GET）・履歴取得（GET）APIの実装 | REQ-V2-01, REQ-V2-02, REQ-V2-05 / DES-V2-03, DES-V2-05 |
| **Phase 3: 文脈付き送信・保存** | **TASK-V2-05** | 文脈組み立て・Gemini呼び出し・1往復保存API（POST turns）の実装 | REQ-V2-03, REQ-V2-04, REQ-V2-07, REQ-V2-08 / DES-V2-04, DES-V2-05, DES-V2-08 |
| **Phase 4: 画面実装** | **TASK-V2-06** | V2画面テンプレート（EJS）とブラウザ制御JSの実装 | REQ-V2-01〜08 / DES-V2-02 |
| **Phase 5: テスト・提出** | **TASK-V2-07** | 結合テスト・異常系・公開停止・既存非破壊テストの実施と記録 | REQ-V2-01〜10 / DES-V2-01〜09 |
| | **TASK-V2-08** | テスト結果書の作成・コード整理・提出 | 全REQ / 全DES |

---

## 2. Phase 1：V1の疎通確認とブランチ作成

### TASK-V2-01：既存コード確認・V1/TODO/TOPの疎通確認・作業ブランチ作成
* **対応REQ / DES:** REQ-V2-09 / DES-V2-07
* **確認先・変更ファイル:**
  * 確認先: `package.json`, `index.ts`, `db.ts`, `src/apps/ai/` 配下, `views/ai/` 配下（**【要確認】** 実パス）, `public/ai/` 配下（**【要確認】** 実パス）, `sql/` 配下
  * 変更ファイル: なし（Git ブランチ作成のみ）
* **具体的な操作:**
  1. 以下の既存ファイルを開き、V2 実装に必要な前提を確認する（**【要確認】** 箇所の確定）。
     * `package.json`: 開発サーバー起動コマンド（例: `npm run dev` や `npm start`）とビルドコマンド（`npm run build`）を確認する。
     * `db.ts` および `sql/todo/020_create_todo_tasks.sql`: 使用している DB 製品（MySQL / PostgreSQL / SQLite）と SQL 実行方法・方言を確認する。
     * `src/apps/ai/` 配下: Gemini SDK のインポート方法、モデル名（例: `gemini-2.5-flash`）、環境変数名（`GEMINI_API_KEY` 等）、ファイル分割（Router / Controller / Model / Service の有無）を確認する。
     * `index.ts`: V1 や TODO のルーター登録方法、TOP 画面（`/`）のルート定義を確認する。
  2. 作業用 Git ブランチを作成する（ブランチ名は授業指定があればそれに従う。例: `git checkout -b feature/ai-v2`）。
  3. サーバーを起動し（**【要確認】** 例: `npm run dev`）、ブラウザで以下にアクセスして正常動作を確認する。
     * TOP 画面（`http://localhost:3000/` **【要確認】** ポート番号）
     * TODO 画面（`http://localhost:3000/todo` **【要確認】** 実URL）
     * AI質問アプリ V1 画面（`http://localhost:3000/ai` **【要確認】** 実URL）で1回質問を送信し、AI応答が返ること。
* **期待する結果:**
  * 新規ブランチに切り替わっており、`git status` がクリーンである。
  * TOP・TODO・V1 のすべてがエラーなく表示され、V1 で AI 応答が取得できる。
* **次へ進む条件:**
  * 上記確認がすべて完了し、V1 の SDK 呼び出し方法・DB 種類・起動コマンドが確定していること。

---

## 3. Phase 2：V2テーブル・会話作成・一覧・履歴API

### TASK-V2-02：V2専用テーブル（会話・往復）のSQL作成とDB反映
* **対応REQ / DES:** REQ-V2-06, REQ-V2-09 / DES-V2-06
* **変更ファイル:**
  * 新規作成: `sql/ai/030_create_ai_v2_tables.sql`（**【要確認】** 既存 `sql/` の連番・フォルダ命名規則に合わせる）
* **具体的な操作:**
  1. `sql/todo/020_create_todo_tasks.sql` の書き方（文字コード指定、主キー定義、タイムスタンプ型など）を参考に、`sql/ai/030_create_ai_v2_tables.sql` を作成する。
  2. V1 のテーブルとは完全に分離した V2 専用の 2 テーブルを定義する。
     * **親テーブル `ai_v2_conversations`:** `id`（PK, 自動採番）, `title`（VARCHAR(100), NOT NULL, デフォルト `'新しい会話'`）, `created_at`, `updated_at`
     * **子テーブル `ai_v2_turns`:** `id`（PK, 自動採番）, `conversation_id`（FK → `ai_v2_conversations(id) ON DELETE CASCADE`）, `user_question`（TEXT, NOT NULL）, `model_answer`（TEXT, NOT NULL）, `created_at`, インデックス `(conversation_id, id)`
  3. 既存プロジェクトの DB 反映手順（**【要確認】** `sql/README.md` に記載のコマンドまたは DB クライアント実行）に従って SQL を実行し、テーブルを作成する。
* **期待する結果:**
  * SQL がエラーなく実行され、DB 上に `ai_v2_conversations` と `ai_v2_turns` の2テーブルが作成されている。
  * 既存の `todo_tasks` および V1 用テーブル（存在する場合）のデータ・構造に変化がない。
* **次へ進む条件:**
  * DB クライアントまたは確認用 SQL（`SHOW TABLES;` / `\dt` 等 **【要確認】**）で 2 テーブルの存在と外部キー制約が確認できていること。

---

### TASK-V2-03：Model層の作成と公開停止ミドルウェア・ルーター骨格の登録
* **対応REQ / DES:** REQ-V2-09, REQ-V2-10 / DES-V2-01, DES-V2-07, DES-V2-09
* **変更ファイル:**
  * 新規作成: `src/apps/ai/v2/aiV2Model.ts`
  * 新規作成: `src/apps/ai/v2/aiV2Router.ts`
  * 編集: `index.ts`
* **具体的な操作:**
  1. `src/apps/ai/v2/aiV2Model.ts` を作成し、`db.ts` を使って以下の DB 操作関数を実装する。
     * `findAllConversations()`: `ORDER BY updated_at DESC, id DESC` で会話一覧を取得。
     * `findConversationById(id)`: 指定 ID の会話を 1 件取得（存在確認用）。
     * `createConversation(title?)`: `ai_v2_conversations` に 1 件 INSERT し、作成した会話レコードを返す。
     * `findRecentTurns(conversationId, limit)`: `WHERE conversation_id = ? ORDER BY id DESC LIMIT ?` で取得し、配列を `.reverse()` して古い順（`id ASC`）で返す。
     * `createTurnAndUpdateConversation(conversationId, userQuestion, modelAnswer, newTitle?)`: `ai_v2_turns` へ 1 往復 INSERT し、親テーブルの `updated_at`（および初回時は `title`）を更新して、作成した往復レコードを返す。
  2. `src/apps/ai/v2/aiV2Router.ts` を作成し、先頭に公開停止判定ミドルウェアを配置する。
     * `process.env.ENABLE_AI_V2 === 'false'` の場合、`/api/ai/v2/*` には `503` JSON を、画面ルートには `503` 停止メッセージを返し、後続処理（DB・Gemini）へ進まないようにする。
  3. `index.ts` に `aiV2Router` をマウントする（`/ai/v2` および `/api/ai/v2` を受け付ける構成にする）。
* **期待する結果:**
  * TypeScript のコンパイルエラー（`npx tsc --noEmit` 等 **【要確認】**）が発生しない。
  * サーバーが正常起動し、既存の TOP・TODO・V1 ルートに影響が出ない。
* **次へ進む条件:**
  * 型チェックおよびサーバー起動がエラーなく成功すること。

---

### TASK-V2-04：会話作成（POST）・一覧取得（GET）・履歴取得（GET）APIの実装
* **対応REQ / DES:** REQ-V2-01, REQ-V2-02, REQ-V2-05 / DES-V2-03, DES-V2-05
* **変更ファイル:**
  * 新規作成: `src/apps/ai/v2/aiV2Controller.ts`
  * 編集: `src/apps/ai/v2/aiV2Router.ts`
* **具体的な操作:**
  1. `src/apps/ai/v2/aiV2Controller.ts` に以下 3 つの API ハンドラを実装する。
     * **`getConversations` (`GET /api/ai/v2/conversations`):** `findAllConversations()` を呼び、`200 OK` で `{ conversations: [...] }` を返す。
     * **`postConversation` (`POST /api/ai/v2/conversations`):** `createConversation()` を呼び、`201 Created` で `{ conversation: {...} }` を返す。
     * **`getConversationTurns` (`GET /api/ai/v2/conversations/:id/turns`):**
       * `:id` が正の整数でなければ `400 Bad Request` を返す。
       * `findConversationById(id)` で会話が存在しなければ `404 Not Found` を返す。
       * 画面表示用として `findRecentTurns(id, 20)`（**直近20往復**）を呼び、`200 OK` で `{ conversation, turns }` を返す。
  2. `aiV2Router.ts` に上記 3 ルートを登録する。
  3. `curl` または REST クライアント（Thunder Client / Postman 等）で API 単体疎通を確認する。
     * `POST /api/ai/v2/conversations` を 2 回実行して会話 ID=1, 2 を作成する。
     * `GET /api/ai/v2/conversations` で 2 件返ることを確認する。
     * `GET /api/ai/v2/conversations/1/turns` で空配列 `turns: []` が返ることを確認する。
     * `GET /api/ai/v2/conversations/9999/turns` で `404` が返ることを確認する。
* **期待する結果:**
  * 会話の作成・一覧取得・履歴取得・存在しない ID への `404` 応答が設計通り JSON で返却される。
* **次へ進む条件:**
  * 上記 4 パターンの API 呼び出しがすべて期待通りの HTTP ステータスと JSON 構造を返すこと。

---

## 4. Phase 3：文脈付き送信と保存

### TASK-V2-05：文脈組み立て・Gemini呼び出し・1往復保存API（POST turns）の実装
* **対応REQ / DES:** REQ-V2-03, REQ-V2-04, REQ-V2-07, REQ-V2-08 / DES-V2-04, DES-V2-05, DES-V2-08
* **変更ファイル:**
  * 編集: `src/apps/ai/v2/aiV2Controller.ts`（必要に応じて Gemini 呼び出し関数を `src/apps/ai/v2/aiV2Service.ts` に切り出し）
  * 編集: `src/apps/ai/v2/aiV2Router.ts`
* **具体的な操作:**
  1. `POST /api/ai/v2/conversations/:id/turns` のハンドラ（`postTurn`）を設計書の 6 ステップ順通りに実装する。
     * **Step 1（入力と会話の存在確認）:**
       * `:id` の整数チェック（不正なら `400`）。
       * `req.body.question` の型チェック・`trim()` 後の空文字チェック・最大文字数チェック（**【要確認】** 授業共通条件の上限値、未指定なら 2000 文字等。不正なら `400`）。
       * `findConversationById(id)` で存在確認（未存在なら `404`）。
     * **Step 2（同じ会話の履歴取得）:**
       * `findRecentTurns(id, 5)` を呼び出し、**同じ会話の直近最大5往復**のみを古い順で取得する（画面用の20往復と混同しないこと）。
     * **Step 3（Gemini 送信データの組み立て）:**
       * 取得した過去履歴を `{ role: 'user', parts: [{ text: t.userQuestion }] }` と `{ role: 'model', parts: [{ text: t.modelAnswer }] }` の順で配列化する。
       * 配列の最後に今回の質問 `{ role: 'user', parts: [{ text: trimmedQuestion }] }` を追加する。
     * **Step 4（Gemini 呼び出し）:**
       * V1 と同じ SDK・モデル名（**【要確認】**）で Gemini API を呼び出し、応答テキストを取得する。
       * `try / catch` で囲み、API キー未設定・通信失敗・空応答時はログ出力のうえ `502 Bad Gateway` を返却し、**Step 5 へ進まない**。
     * **Step 5（1往復の保存）:**
       * 過去履歴が 0 件だった場合は、今回の質問の先頭 30 文字を会話タイトルとして生成する。
       * `createTurnAndUpdateConversation(...)` を呼び、1 往復を DB に保存する（DB 失敗時は `500` を返す）。
     * **Step 6（応答返却）:**
       * `201 Created` で `{ turn: savedTurn }` を返す。
  2. `curl` 等で同じ会話 ID に対して 2 回連続で `POST /api/ai/v2/conversations/1/turns` を送信し、2 回目の回答が 1 回目の内容を踏まえていることを確認する。
* **期待する結果:**
  * 2 回目の質問に対し、1 回目の文脈を踏まえた回答が `201 Created` で返り、DB の `ai_v2_turns` に 2 レコード保存される。
  * 空文字送信時は `400`、存在しない会話 ID には `404` が返り、Gemini API は呼ばれない。
* **次へ進む条件:**
  * API 単体で「文脈継続」「バリデーションエラー」「存在しないIDエラー」「DB保存」がすべて期待通り動作すること。

---

## 5. Phase 4：画面実装

### TASK-V2-06：V2画面テンプレート（EJS）とブラウザ制御JSの実装
* **対応REQ / DES:** REQ-V2-01〜08 / DES-V2-02
* **変更ファイル:**
  * 新規作成: `views/ai/v2/index.ejs`（**【要確認】** V1 の `views/` 配置に合わせる）
  * 新規作成: `public/ai/v2/ai_v2.js`（**【要確認】** V1 の `public/` 配置に合わせる）
  * 編集: `src/apps/ai/v2/aiV2Controller.ts`, `src/apps/ai/v2/aiV2Router.ts`（`GET /ai/v2/` の画面描画ルート追加）
* **具体的な操作:**
  1. `aiV2Controller.ts` に `renderIndex`（`GET /ai/v2/` で `res.render('ai/v2/index')` を実行）を追加し、`aiV2Router.ts` に登録する。
  2. `views/ai/v2/index.ejs` を作成し、以下の要素を配置する。
     * 共通ナビゲーションリンク（TOP / TODO / AI V1 への導線）
     * 左ペイン：「+ 新しい会話」ボタン、会話一覧リスト（`<ul id="conversation-list">`）
     * 右ペイン：選択中の会話タイトル表示、履歴表示エリア（`<div id="turns-container">`）、エラーメッセージ表示領域（`<div id="error-banner">`）、質問入力 `<textarea>` と「送信」ボタン
  3. `public/ai/v2/ai_v2.js` を作成し、以下のフロントエンド処理を実装する。
     * **初期表示・再読み込み時:** `GET /api/ai/v2/conversations` を取得して一覧描画。会話があれば先頭（または URL クエリ `?conversationId=...` の会話）を選択して `GET /api/ai/v2/conversations/:id/turns` で直近20往復を描画する。
     * **新規会話作成時:** `POST /api/ai/v2/conversations` を実行し、新会話を選択状態にして履歴エリアを即座に空クリアする。
     * **会話切り替え時:** クリックした会話 ID を選択状態にし、対象会話の履歴のみを取得・再描画する（別会話の表示が残らないように必ずコンテナをクリアしてから描画する）。
     * **質問送信時:** 送信中はボタンと入力欄を `disabled` にして二重送信を防止する。成功（`201`）時は返却された 1 往復を画面に追加し、入力欄を空にして会話一覧を再取得する。失敗時は入力欄の文字を消さずに残し、エラー領域へメッセージを表示する。
     * **XSS 対策:** 質問文・AI回答文の描画には `innerHTML` ではなく `textContent`（または適切なエスケープ処理）を使用する。
* **期待する結果:**
  * ブラウザで `http://localhost:3000/ai/v2/` を開くと 2 ペイン画面が表示され、会話の新規作成・切り替え・連続質問・再読み込み後の再開が画面操作だけで完結する。
* **次へ進む条件:**
  * 画面上の基本操作（新規作成・送信・切替・リロード）でブラウザコンソールに未処理エラーが出ないこと。

---

## 6. Phase 5：テストと提出

### TASK-V2-07：結合テスト・異常系・公開停止・既存非破壊テストの実施と記録
* **対応REQ / DES:** REQ-V2-01〜10 / DES-V2-01〜09
* **確認先・変更ファイル:**
  * ブラウザ画面（`/ai/v2/`, `/ai`, `/todo`, `/`）、`.env`、サーバーログ、DBテーブル
* **具体的な操作:**
  * 下記「3. テスト項目・記録表（学生記録欄）」の **TC-01 〜 TC-11** を上から順にすべて実施し、各行の「実測結果」「判定」欄に実際の結果を記入する。
* **期待する結果:**
  * 全 11 項目のテストケースが「合格（PASS）」となり、不具合が残っていないこと。
* **次へ進む条件:**
  * 全テスト項目が合格していること（不合格があった場合は該当タスクへ戻って修正し、再テストを行う）。

---

### TASK-V2-08：テスト結果書の作成・コード整理・提出
* **対応REQ / DES:** 全REQ / 全DES
* **変更ファイル:**
  * 新規作成: `docs/ai/v2/test-results.md`（または既存ディレクトリ構成一覧にある `docs/ai/v2/04_test_results.md` **【要確認】** 授業指定のファイル名に合わせる）
* **具体的な操作:**
  1. `ENABLE_AI_V2` や `GEMINI_API_KEY` を通常稼働状態に戻し、`.env` が `.gitignore` 対象であることを `git status` で確認する（API キーを絶対にコミットしない）。
  2. TASK-V2-07 で記録したテスト結果（実施日時・環境・全テストケースの実測結果・判定）をテスト結果書に清書して保存する。
  3. `git add` / `git commit` を行い、授業指定の提出方法（GitHub リポジトリのプッシュ／PR 作成／提出フォーム送信等 **【要確認】**）に従って提出する。
* **期待する結果:**
  * 要件定義書・設計書・実装手順書・テスト結果書・実装コード・SQL がすべてリポジトリに揃い、機密情報（API キー）が含まれていない。
* **次へ進む条件:**
  * 提出完了（全工程完了）。

---

## 3. テスト項目・記録表（学生記録欄）

※実装完了後、学生が実際に操作・確認を行い、**「実測結果」「判定（PASS / FAIL）」**を記入すること。

* **実施日:** `2026年 __月 __日`
* **実施者氏名:** `____________________`
* **確認環境:** OS: `________` / Node.js: `________` / DB: `________`

| テストID | 検証観点（対応REQ） | 具体的な操作手順 | 期待する結果 | 実測結果（学生記録欄） | 判定 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-01** | **新規会話作成**<br>(REQ-V2-01) | 1. `/ai/v2/` を開く。<br>2. 「+ 新しい会話」ボタンを押す。 | 新しい会話が作成され、右ペインの履歴が空の状態で選択状態になる。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-02** | **同じ会話での追加質問（文脈継続）**<br>(REQ-V2-03) | 1. 会話Aで「私の飼っている猫の名前はタマです」と送信する。<br>2. 続けて同じ会話Aで「私の猫の名前は何ですか？」と送信する。 | 2回目の応答で「タマ」と正しく文脈を踏まえて回答する。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-03** | **送信コンテキスト上限（5往復）**<br>(REQ-V2-03) | 1. 同じ会話で6往復以上のやり取りを行う。<br>2. サーバーログまたはデバッグ出力で Gemini へ渡す `contents` 配列の件数を確認する。 | Gemini へ渡される過去履歴が直近5往復（10要素）＋今回質問（1要素）＝最大11要素に制限されている。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-04** | **画面表示上限（20往復）**<br>(REQ-V2-05) | 1. 同じ会話に21往復以上のデータを登録する（または21往復送信する）。<br>2. 画面に表示される往復数を数える。 | DB には21往復以上保存されているが、画面表示は直近20往復までに収まっている。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-05** | **別会話への文脈混入防止**<br>(REQ-V2-04) | 1. 会話Aで「合言葉は『ひまわり』です」と送信する。<br>2. 「+ 新しい会話」で会話Bを作成（または既存の会話Cへ切替）する。<br>3. 会話Bで「合言葉は何ですか？」と送信する。 | ・会話Bの画面に会話Aの履歴が表示されない。<br>・会話Bの AI 応答に「ひまわり」が混入しない。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-06** | **再読み込み後の会話再開**<br>(REQ-V2-06) | 1. 会話Aで2往復やり取りした状態で、ブラウザを再読み込み（F5）する。<br>2. 左ペインの会話一覧から会話Aを選び、3往復目の追加質問を送信する。 | ・リロード後も一覧に会話Aが残り、2往復分の履歴が復元される。<br>・3往復目の質問に対し、前の文脈を踏まえた応答が返る。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-07** | **入力バリデーション（空送信）**<br>(REQ-V2-07) | 1. 質問欄が空のまま、または半角・全角スペースのみを入力して「送信」を押す。 | API 送信がブロック（または `400` エラー）となり、エラーメッセージが表示され、DB にレコードが追加されない。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-08** | **不正または存在しない会話ID**<br>(REQ-V2-07, 08) | 1. `GET /api/ai/v2/conversations/999999/turns` および `POST /api/ai/v2/conversations/abc/turns` へリクエストを送る。 | サーバーが落ちず、存在しない ID には `404`、不正な形式 ID には `400` の JSON エラーが返る。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-09** | **AI失敗・DB保存失敗時の扱い**<br>(REQ-V2-08) | 1. `.env` の `GEMINI_API_KEY` を一時的に不正値にして再起動し、質問を送信する（確認後キーを戻す）。<br>2. （可能であれば）DB 停止状態でも送信を試す。 | ・サーバーがクラッシュしない。<br>・画面にエラーメッセージが表示され、**入力欄の質問文が消えずに残る**。<br>・中途半端なレコードが DB に残らない。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-10** | **V1・TOP・TODOへの非破壊影響**<br>(REQ-V2-09) | 1. V2 で会話作成・質問保存を行った後、TOP（`/`）、TODO（`/todo`）、AI V1（`/ai`）へアクセスする。<br>2. TODO の追加・完了切替・削除、および V1 の質問送信を行う。 | TOP・TODO・V1 のすべてが従来通り正常に動作し、データや画面表示に異常がない。 | | `[ ] PASS`<br>`[ ] FAIL` |
| **TC-11** | **V2 API 公開停止時の動作**<br>(REQ-V2-10) | 1. `.env` に `ENABLE_AI_V2=false` を設定してサーバーを再起動する。<br>2. `/ai/v2/` および `POST /api/ai/v2/conversations` へアクセスする（確認後設定を戻す）。 | ・`503 Service Unavailable` と停止メッセージが返り、Gemini API への外部通信が発生しない。<br>・V1 や TODO は引き続き動作する。 | | `[ ] PASS`<br>`[ ] FAIL` |