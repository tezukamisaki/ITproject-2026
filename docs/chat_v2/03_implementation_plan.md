# リアルタイムチャット V2 実装手順書 (`docs/chat_v2/03_implementation_plan.md`)

## 1. 実装全体方針と前提条件

### 1.1 前提環境・利用可能なスクリプト・環境変数
これまでのリポジトリ確認結果に基づく実装前提は以下の通りである。

* **作業ブランチ**: 既存の `main`（本番・基準ブランチ）を汚さないよう、作業用フィーチャーブランチ（例: `feat/chat-v2`）を作成したうえで作業する（現在のブランチ状態は `git status` / `git branch` で確認）。
* **関係する既存ファイル**:
  * サーバー起動・ルーター登録・Socket 初期化: `index.ts`
  * DB 接続プール: `db.ts`（環境変数 `DATABASE_URL` を使用、`pg.Pool` をエクスポート）
  * ビルド・起動設定: `package.json`（`npm run dev`: `tsx watch ./index.ts`、`npm run build`: `tsc`）、`tsconfig.json`（出力先 `./dist/index.js`）
  * 既存 V1 チャット（原則変更禁止・参照のみ）: `src/apps/chat/chatRouter.ts`、`src/apps/chat/chatSocket.ts`、`src/apps/chat/chatRepository.ts`、`src/apps/chat/chatValidator.ts`、`views/chat.ejs`、`public/js/chat.js`
  * Vercel 設定: `vercel.json`（存在有無・関数設定は工程 E で確認）
* **環境変数**:
  * `DATABASE_URL`: 既存 `db.ts` で使用している Neon 接続文字列（必須）
  * `CHAT_V2_ADMIN_KEY`: 検証環境における講師による使用済みルーム手動終了用の認証キー（新規追加）
  * `REDIS_URL`: 複数インスタンス間の Socket.IO リアルタイム配信用（任意。未設定時は `afterId` 差分同期ポーリングで補完）
* **基本原則**:
  * 本書は実装手順書であり、ソースコードは掲載しない。設計書（`docs/chat_v2/02_design.md`）で定義した責務分割・処理順に従って実装を進める。
  * 各工程の完了ごとに TypeScript コンパイル（`npm run build`）とブラウザでの動作確認を行い、期待結果を満たしたことを確認してから次の工程へ進む。

---

### 1.2 Service・Model・ブラウザ側 JavaScript のファイル分割構成（全体マップ）

要件 `REQ-CHAT-V2-021`（`WISH-CHAT-V2-009`）および設計 `DES-CHAT-V2-013` に基づき、V2 の各ファイルは以下のように責務を分割して配置する。

| レイヤー / 領域 | ファイルパス | 主な責務 | 参照先（依存方向） |
| :--- | :--- | :--- | :--- |
| **入力検証（共通）** | `src/apps/chat_v2/chatV2Validator.ts` | 定数定義（5部屋・5席・文字数・1〜60分制限）、作成・入室・投稿・退出の入力形式検証 | なし（純粋関数） |
| **Model（DB操作）** | `src/apps/chat_v2/chatV2RoomModel.ts` | `chat_v2_rooms` の SQL 実行、期限切れルームの自動終了更新、排他ロック付き 5 部屋上限作成 | `db.ts` |
| **Model（DB操作）** | `src/apps/chat_v2/chatV2SeatModel.ts` | `chat_v2_seats` の SQL 実行、排他ロック付き 5 席確保、再入室トークン検証・再利用、明示退出・ルーム終了時の一括席解放 | `db.ts` |
| **Model（DB操作）** | `src/apps/chat_v2/chatV2MessageModel.ts` | `chat_v2_messages` の SQL 実行、メッセージ保存、最新 20 件取得（昇順）、差分同期用の `afterId` 以降取得 | `db.ts` |
| **Service（業務処理）** | `src/apps/chat_v2/chatV2RoomService.ts` | パスワードのソルト付きハッシュ生成・照合、連続失敗時の 30 秒試行ロック、ルーム作成・一覧取得・期限切れ／講師手動終了業務 | `chatV2Validator.ts`, `chatV2RoomModel.ts`, `chatV2SeatModel.ts` |
| **Service（業務処理）** | `src/apps/chat_v2/chatV2ChatService.ts` | パスワード照合後の席確保、切断復帰時の同一席再利用判定、1 タブ 1 ルーム切替、投稿時の入室資格検証・保存、明示退出処理 | `chatV2Validator.ts`, `chatV2RoomService.ts`, `chatV2SeatModel.ts`, `chatV2MessageModel.ts` |
| **入口（HTTP / Socket）** | `src/apps/chat_v2/chatV2Router.ts` | `/chat/v2` 一覧画面・`/chat/v2/rooms/:roomId` ルーム画面描画、`/api/chat/v2` 配下の REST API 受付 | `chatV2RoomService.ts`, `chatV2ChatService.ts` |
| **入口（HTTP / Socket）** | `src/apps/chat_v2/chatV2Socket.ts` | Socket.IO 名前空間 `/chat-v2` のイベント（入室・復帰・投稿・退出・ルーム終了通知）受付と配信 | `chatV2ChatService.ts`, `chatV2RoomService.ts` |
| **画面テンプレート** | `views/chat_v2/lobby.ejs` | V2 ルーム一覧・新規作成フォーム・パスワード入力モーダル・講師用終了操作 UI | `chat_v2_lobby.js` |
| **画面テンプレート** | `views/chat_v2/room.ejs` | V2 ルーム内チャット画面（履歴エリア・新着区切り線・新着エリア・投稿フォーム・退出ボタン） | `chat_v2_room.js`, `chat_v2_socket_client.js` |
| **ブラウザ側 JS** | `public/js/chat_v2_lobby.js` | 一覧画面の DOM 操作、ルーム作成 API 通信、残り時間カウントダウン更新、入室認証リクエスト送信 | `/api/chat/v2/*` |
| **ブラウザ側 JS** | `public/js/chat_v2_socket_client.js` | Socket.IO `/chat-v2` 接続管理、切断検知・自動再接続制御、`afterId` 差分同期フォールバック通信 | Socket.IO `/chat-v2`, `/api/chat/v2/rooms/:roomId/messages` |
| **ブラウザ側 JS** | `public/js/chat_v2_room.js` | ルーム画面の DOM 操作、履歴と新着の分離描画・重複除去、投稿送信、切断中 UI 制御、明示退出と `sessionStorage` 管理 | `chat_v2_socket_client.js` |

---

## 2. 工程別実装計画

### 工程 A: V1 の動作確認、検証用環境の準備、`src/apps/chat_v2/` の作成、V2 一覧・作成・維持時間・5 部屋上限

* **対応する要件・設計**:
  * **REQ**: `REQ-CHAT-V2-001`, `REQ-CHAT-V2-002`, `REQ-CHAT-V2-003`, `REQ-CHAT-V2-004`, `REQ-CHAT-V2-005`, `REQ-CHAT-V2-020`, `REQ-CHAT-V2-021`
  * **DES**: `DES-CHAT-V2-001`, `DES-CHAT-V2-002`, `DES-CHAT-V2-003`, `DES-CHAT-V2-004`, `DES-CHAT-V2-005`, `DES-CHAT-V2-007`, `DES-CHAT-V2-010`, `DES-CHAT-V2-012`, `DES-CHAT-V2-013`
* **この工程で扱うファイル分割・新規作成・変更ファイル**:
  * **DB スキーマ（Neon）**: `chat_v2_rooms` テーブルの新規作成（V1 の `chat_seats`, `chat_messages` とは完全分離）
  * **新規作成**:
    * `src/apps/chat_v2/chatV2Validator.ts`（定数定義とルーム作成入力検証）
    * `src/apps/chat_v2/chatV2RoomModel.ts`（開催中一覧取得、期限切れルームの自動終了更新、排他ロック付き 5 部屋上限・同名重複チェック作成）
    * `src/apps/chat_v2/chatV2RoomService.ts`（パスワードのソルト付きハッシュ生成、ルーム作成業務、上限・重複・DB保存失敗エラー整形）
    * `src/apps/chat_v2/chatV2Router.ts`（`GET /chat/v2`、`GET /api/chat/v2/rooms`、`POST /api/chat/v2/rooms`）
    * `views/chat_v2/lobby.ejs`（V1 とデザイン・エスケープ方針を揃えた一覧・作成画面）
    * `public/js/chat_v2_lobby.js`（作成フォーム送信、エラー表示時の入力保持、残り時間カウントダウン更新）
  * **変更**:
    * `index.ts`（`/chat/v2` と `/api/chat/v2` のルーター登録を追加）
    * `.env`（ローカル検証用に `CHAT_V2_ADMIN_KEY` を追記）
* **作業内容**:
  1. Git で作業ブランチ（例: `feat/chat-v2`）を作成し、`npm run dev` で既存アプリを起動して V1 チャット（`/chat`）および既存ルート（`/`, `/ai/v2`）が正常に動作していることを事前確認する。
  2. Neon の SQL Editor で `chat_v2_rooms` テーブル（ルーム名、パスワードハッシュ、維持時間、ステータス、作成日時、終了予定日時）を作成する。
  3. `src/apps/chat_v2/` ディレクトリを作成し、`chatV2Validator.ts`・`chatV2RoomModel.ts`・`chatV2RoomService.ts`・`chatV2Router.ts` を設計書の責務に従って実装する。作成処理では `pg_advisory_xact_lock` を用いてトランザクション内で期限切れ部屋のクローズと稼働中 5 部屋上限チェック・開催中同名チェックを原子的に実行する。
  4. `views/chat_v2/lobby.ejs` と `public/js/chat_v2_lobby.js` を作成し、`index.ts` に V2 ルーターをマウントする。API レスポンスや HTML 出力からパスワード・ハッシュ値を完全に除外する。
* **確認手順**:
  1. `npm run build` を実行し、TypeScript の型エラーがないことを確認する。
  2. `npm run dev` を起動し、ブラウザで `http://localhost:3000/chat` を開いて V1 チャットが引き続き送受信できることを確認する。
  3. ブラウザで `http://localhost:3000/chat/v2` を開き、ルーム名・パスワードの空欄や空白のみ、維持時間 `0`・`61`・`-1`・`10.5`・未入力で作成を実行し、それぞれ拒否されることを確認する。
  4. 有効な入力でルームを作成し、別のブラウザ（またはシークレットウィンドウ）で `/chat/v2` を開いて同じルームが表示されること、HTML ソースや Network レスポンスにパスワードやハッシュが含まれないことを確認する。
  5. ルームを合計 5 部屋作成（参加者 0 人を含む）し、6 部屋目の作成が拒否されて入力内容が保持されること、また 4 部屋状態から 2 ブラウザ同時作成で片方のみ成功することを確認する。
  6. 維持時間 `1` 分で作成したルームが 1 分経過後に一覧から外れ、新たに 1 部屋作成できることを確認する。
* **期待結果**:
  * 不正入力や 5 部屋上限超過時は作成が拒否され、エラーメッセージ表示と同時に入力欄の値が保持される。
  * 維持時間満了後に自動で部屋枠が解放される。
  * V1 チャットは V2 の 5 部屋カウントに含まれず、正常動作を継続する。
* **失敗時に確認する場所**:
  * DB 接続や SQL 構文エラー時：`db.ts` の `DATABASE_URL` 設定、Neon 上の `chat_v2_rooms` テーブル定義とカラム制約、サーバーコンソールのエラーログ。
  * 5 部屋上限が突破される場合：`chatV2RoomModel.ts` の `BEGIN` 〜 `pg_advisory_xact_lock` 〜 `COMMIT` のトランザクション境界と `expires_at > NOW()` の条件式。
  * 画面表示や送信ボタンが反応しない場合：ブラウザ開発者ツールの Console タブと Network タブ（`/api/chat/v2/rooms` のステータスコード）、`index.ts` のルーター登録順序。

---

### 工程 B: パスワード照合、席の確保・解放、満席時の表示

* **対応する要件・設計**:
  * **REQ**: `REQ-CHAT-V2-007`, `REQ-CHAT-V2-008`, `REQ-CHAT-V2-009`, `REQ-CHAT-V2-010`, `REQ-CHAT-V2-011`
  * **DES**: `DES-CHAT-V2-002`, `DES-CHAT-V2-004`, `DES-CHAT-V2-005`, `DES-CHAT-V2-006`, `DES-CHAT-V2-008`, `DES-CHAT-V2-012`, `DES-CHAT-V2-013`
* **この工程で扱うファイル分割・新規作成・変更ファイル**:
  * **DB スキーマ（Neon）**: `chat_v2_seats` テーブルの新規作成（席トークン、ルーム ID 外部キー、タブ識別子、作成日時、最終通信日時）
  * **新規作成**:
    * `src/apps/chat_v2/chatV2SeatModel.ts`（ルーム単位排他ロック付き 5 席上限での席確保、同一タブ重複防止、席トークン検証、明示退出による席削除、有効席数カウント）
    * `src/apps/chat_v2/chatV2ChatService.ts`（入室業務：ルーム開催確認、パスワードハッシュ照合、連続失敗時の 30 秒試行ロック判定、1 タブ 1 ルーム制御、席発行、明示退出業務）
    * `src/apps/chat_v2/chatV2Socket.ts`（Socket.IO 名前空間 `/chat-v2` の初期化、`v2:join` と `v2:leave` イベントの受付）
    * `views/chat_v2/room.ejs`（入室後に遷移するルーム画面の基本レイアウトと退出ボタン）
    * `public/js/chat_v2_socket_client.js`（Socket.IO `/chat-v2` 接続とイベント送受信ラッパー）
    * `public/js/chat_v2_room.js`（`sessionStorage` による入室資格確認、未認証直接アクセス時の一覧リダイレクト、明示退出ハンドリング）
  * **変更**:
    * `src/apps/chat_v2/chatV2Validator.ts`（入室・退出ペイロードの検証関数を追加）
    * `src/apps/chat_v2/chatV2RoomService.ts`（ソルト付きパスワード照合関数・連続 5 回失敗で 30 秒ロックする試行制限管理を追加）
    * `src/apps/chat_v2/chatV2Router.ts`（`GET /chat/v2/rooms/:roomId` 画面ルート、`POST /api/chat/v2/rooms/:roomId/join` 入室認証 API、`POST /api/chat/v2/rooms/:roomId/leave` 退出 API を追加）
    * `views/chat_v2/lobby.ejs`、`public/js/chat_v2_lobby.js`（各ルームの「入室」ボタン有効化、パスワード入力モーダル、誤パスワード・試行ロック・満席エラー表示）
    * `index.ts`（`attachChatSocket` が返す `io` インスタンスに `attachChatV2Socket(io)` を接続）
* **作業内容**:
  1. Neon に `chat_v2_seats` テーブルを作成する。
  2. `chatV2SeatModel.ts` にルーム単位の `pg_advisory_xact_lock` を用いた原子的な 5 席確保処理（同一 `tab_id` の二重着席防止を含む）と明示退出処理を実装する。
  3. `chatV2RoomService.ts` と `chatV2ChatService.ts` に、ソルト付きパスワード照合、5 回連続失敗時の 30 秒試行制限、および入室許可時の `seatToken` 発行を実装する。
  4. ブラウザ側では `sessionStorage` にタブ固有の `tabId` と入室済み `{ roomId, seatToken }` を保持し、パスワードは POST ボディでのみ送信して URL に出さない。未入室のまま `/chat/v2/rooms/:roomId` を直接開いた場合は一覧画面へ戻す。
* **確認手順**:
  1. `npm run build` 後、`npm run dev` を起動する。
  2. 一覧画面からルームを選択し、パスワード空欄・空白のみ・誤ったパスワードで入室を申し込み、エラーが表示されてルーム画面に入れないこと（URL クエリにパスワードが含まれないこと）を確認する。
  3. 同一ルームに対して 5 回連続で誤ったパスワードを入力し、30 秒間の試行ロックメッセージが表示されることを確認する。
  4. 正しいパスワードで 5 つのタブ（別ブラウザや別タブ）から入室し、1 タブ = 1 席として合計 5 席まで入室できることを確認する。
  5. 6 タブ目から正しいパスワードで入室を申し込み、満席案内が表示されて入室できないことを確認する。また 4 席状態から 2 タブ同時入室で片方だけ成功することを確認する。
  6. 入室中の 1 タブで「退出」ボタンを押し、一覧へ戻ったあと、先ほど満席で弾かれた 6 タブ目が入室できることを確認する。
* **期待結果**:
  * 正しいパスワードを知っている人のみが入室でき、5 席上限と明示退出による席解放が正確に機能する。
  * V1 の Socket.IO イベント（`chat:join` 等）と V2 の名前空間 `/chat-v2` が干渉しない。
* **失敗時に確認する場所**:
  * Socket.IO が接続できない場合：`index.ts` での `attachChatSocket` と `attachChatV2Socket` の呼び出し順、`chatV2Socket.ts` の名前空間パス（`/chat-v2`）と `chat_v2_socket_client.js` の接続先。
  * パスワードが正しいのに不一致になる場合：`chatV2RoomService.ts` のハッシュ生成時のソルト結合形式と照合時の分解ロジック。
  * 5 席を超えて入室できてしまう場合：`chatV2SeatModel.ts` のロックキー（ルーム ID ごとに一意な文字列になっているか）と有効席カウント条件。

---

### 工程 C: ルームごとの履歴・投稿保存・新着配信、ルーム移動

* **対応する要件・設計**:
  * **REQ**: `REQ-CHAT-V2-009`, `REQ-CHAT-V2-013`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-015`
  * **DES**: `DES-CHAT-V2-004`, `DES-CHAT-V2-006`, `DES-CHAT-V2-010`, `DES-CHAT-V2-011`, `DES-CHAT-V2-012`, `DES-CHAT-V2-013`
* **この工程で扱うファイル分割・新規作成・変更ファイル**:
  * **DB スキーマ（Neon）**: `chat_v2_messages` テーブルの新規作成（メッセージ ID、ルーム ID 外部キー、ユーザー名、コメント本文、投稿日時、`(room_id, id DESC)` 複合インデックス）
  * **新規作成**:
    * `src/apps/chat_v2/chatV2MessageModel.ts`（メッセージ挿入、ルーム別最新 20 件の昇順取得、指定メッセージ ID より新しい差分メッセージ取得）
  * **変更**:
    * `src/apps/chat_v2/chatV2Validator.ts`（投稿メッセージ・ユーザー名の文字数・空白検証関数を追加）
    * `src/apps/chat_v2/chatV2ChatService.ts`（入室時の履歴 20 件取得、投稿時の有効席・開催状態検証＋DB 保存、差分取得業務を追加）
    * `src/apps/chat_v2/chatV2Socket.ts`（入室完了時の履歴返却、`v2:post` イベント受信による保存と対象ルーム限定ブロードキャスト `v2:message` を追加）
    * `src/apps/chat_v2/chatV2Router.ts`（履歴取得・差分同期用の `GET /api/chat/v2/rooms/:roomId/messages` を追加。有効な席トークン必須）
    * `views/chat_v2/room.ejs`（過去履歴表示リスト、新着境界ラベル「── ここから新着メッセージ ──」、新着メッセージ表示リスト、ユーザー名・コメント投稿フォーム、エラーバナーの追加）
    * `public/js/chat_v2_room.js`、`public/js/chat_v2_socket_client.js`（履歴 20 件の古い順描画、DOM 生成＋`textContent` による XSS エスケープ、新着受信時のリアルタイム追記、投稿エラー時の入力内容保持、ルーム移動時の画面クリアと席切替）
* **作業内容**:
  1. Neon に `chat_v2_messages` テーブルと複合インデックスを作成する。
  2. `chatV2MessageModel.ts` に、ルーム ID で絞り込んだ最新 20 件取得（サブクエリで `ORDER BY id DESC LIMIT 20` したのち外側で `ORDER BY id ASC`）と、差分同期用の `afterId` 以降取得を実装する。
  3. `chatV2ChatService.ts` と `chatV2Socket.ts` で、メッセージ投稿時に必ず「その席トークンが有効か」「対象ルームがまだ開催中（`status = 'active'` かつ `expires_at > NOW()`）か」を検証してから DB へ保存し、**保存完了後にのみ** Socket ルーム（`room:${roomId}`）へ `v2:message` を配信する。未入室のクライアントには履歴 API・Socket 配信ともに一切データを返さない。
  4. 同じタブで別ルームへ移動する際は、一覧へ戻って退出処理を行ったうえで移動先ルームのパスワードを入力させ、画面上の履歴・新着表示と `sessionStorage` を完全に切り替える。
* **確認手順**:
  1. `npm run build` 後、`npm run dev` を起動する。
  2. ルーム A に 25 件のメッセージを投稿したあと、別のタブ（Tab 2）でルーム A に入室し、直近 20 件（6 件目〜25 件目）が古い順（昇順）に履歴として表示され、その直下に「── ここから新着メッセージ ──」の区切りが表示されることを確認する。
  3. ルーム A（Tab 1, Tab 2）とルーム B（Tab 3）を同時に開いた状態で、ルーム A の Tab 1 から投稿する。Tab 1 と Tab 2 にだけ新着が 1 件ずつリアルタイム表示され、ルーム B の Tab 3 や未入室のブラウザには届かないことを確認する。
  4. HTML タグを含む文字列（`<script>alert(1)</script>` 等）を投稿してもスクリプトが実行されず文字列として表示されること、また空欄・空白のみ・文字数超過・DB 保存失敗時にエラーが表示されて入力欄の文字列が保持されることを確認する。
  5. Tab 2 でルーム A から一覧へ戻り、パスワードを入力してルーム B へ移動し、ルーム A のメッセージが消えてルーム B の履歴と新着だけが表示されることを確認する。
* **期待結果**:
  * ルーム間のメッセージ混線が一切なく、入室前には履歴も新着も閲覧できない。
  * 入室時の履歴（最大 20 件）と入室後の新着メッセージが区別して表示される。
* **失敗時に確認する場所**:
  * 別ルームにメッセージが届いてしまう場合：`chatV2Socket.ts` の `socket.join(...)` と `nsp.to(...).emit(...)` のルーム名プレフィックス（`room:${roomId}`）。
  * 履歴の並び順が逆（新しい順）になっている場合：`chatV2MessageModel.ts` の SQL における外側 `ORDER BY id ASC` の指定。
  * 投稿失敗時に入力内容が消えてしまう場合：`chat_v2_room.js` でフォーム送信後の `input.value = ''` をサーバーからの成功 ACK 受信後に実行しているか。

---

### 工程 D: 切断中の席保持、再接続、ルーム終了時の席と枠の解放、履歴と新着の重複除去

* **対応する要件・設計**:
  * **REQ**: `REQ-CHAT-V2-005`, `REQ-CHAT-V2-006`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-015`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-017`, `REQ-CHAT-V2-018`
  * **DES**: `DES-CHAT-V2-006`, `DES-CHAT-V2-008`, `DES-CHAT-V2-010`, `DES-CHAT-V2-011`, `DES-CHAT-V2-013`
* **この工程で扱うファイル分割・新規作成・変更ファイル**:
  * **変更**:
    * `src/apps/chat_v2/chatV2SeatModel.ts`（切断イベントでは席を削除しない設計の徹底、同一 `seatToken` による復帰更新クエリ、ルーム終了時の対象ルーム全席一括解放クエリ）
    * `src/apps/chat_v2/chatV2RoomModel.ts`（ルーム手動終了・時間満了終了と同時に対象ルームの席を一括解放するトランザクション処理）
    * `src/apps/chat_v2/chatV2RoomService.ts`（`CHAT_V2_ADMIN_KEY` 検証による講師手動終了業務を追加）
    * `src/apps/chat_v2/chatV2ChatService.ts`（復帰リクエスト時の席有効性・ルーム開催状態検証と最新 20 件再読込業務を追加）
    * `src/apps/chat_v2/chatV2Socket.ts`（`disconnect` 時に席を解放しない制御、再接続時の `v2:resume` イベント処理、ルーム終了時の `v2:room_closed` ブロードキャストを追加）
    * `src/apps/chat_v2/chatV2Router.ts`（講師用ルーム終了エンドポイント `POST /api/chat/v2/rooms/:roomId/close` を追加）
    * `views/chat_v2/lobby.ejs`、`public/js/chat_v2_lobby.js`（検証環境用の講師ルーム終了操作 UI を追加）
    * `public/js/chat_v2_socket_client.js`、`public/js/chat_v2_room.js`（切断中の状態バナー表示と投稿ボタン無効化、再接続／リロード時の自動復帰リクエスト、再読込履歴と新着のメッセージ ID 基準での重複除去、ルーム終了通知受信時の操作停止と一覧誘導）
* **作業内容**:
  1. `chatV2Socket.ts` の `disconnect` ハンドラでは `socket.leave` のみ行い、DB の `chat_v2_seats` レコードは削除しない（席は「明示退出」または「ルーム終了」まで保持する）。
  2. クライアント側で通信切断またはページ再読み込みが発生した際、`sessionStorage` に保持している `roomId` と `seatToken` を用いて `v2:resume` を送信する。サーバー側は席レコードが有効かつルームが開催中であれば、新規席を発行せず**同じ席を再利用**し、最新 20 件の履歴を返却する。
  3. クライアント側（`chat_v2_room.js`）で描画済みメッセージの `id` 集合（`Set<number>`）を管理し、再接続後の履歴再読込・Socket リアルタイム受信・差分同期ポーリングが重なっても同一メッセージが二重表示されないように重複除去を行う。
  4. 維持時間満了または講師による手動終了が実行された際、トランザクション内でルームを `closed` に更新すると同時に `chat_v2_seats` から対象ルームの全席を削除し、参加中タブへ `v2:room_closed` を通知して投稿・閲覧・再入室をすべて停止する。
* **確認手順**:
  1. `npm run build` 後、`npm run dev` を起動する。
  2. ルームに入室した状態でブラウザ開発者ツール（Network の Offline 切替）で通信を切断し、画面に「切断中」と表示されて投稿フォームが無効化されること、また別タブから満席判定を見たときに席が保持されたまま（席数が減っていない）であることを確認する。
  3. 切断中に別タブからメッセージを投稿したあと、オフラインを解除（またはタブを閉じて同じタブの復元／ページリロードを実行）し、パスワード再入力なしで同じ席に復帰すること、席数が二重カウントされないこと、切断中のメッセージを含めて履歴が再読込され重複表示がないことを確認する。
  4. 複数名が入室中のルームが維持時間満了を迎える（または講師用終了操作を実行する）と、参加者の画面にルーム終了が案内されて投稿・再入室が不能になり、一覧からルームが消えて席と 5 部屋枠が解放されることを確認する。
  5. ルーム終了後に元のタブを再読み込みしても復帰が拒否され、一覧へ誘導されることを確認する。
* **期待結果**:
  * 通信切断・リロードに強く、席の二重カウントやメッセージの重複表示が発生しない。
  * ルーム終了時には残存席と部屋枠が確実に回収される。
* **失敗時に確認する場所**:
  * リロードや再接続で「満席」または「未入室」扱いになる場合：`chat_v2_room.js` で `sessionStorage` から `seatToken` を読み出して `v2:resume` を送っているか、`chatV2Socket.ts` の `disconnect` で誤って席削除を呼んでいないか。
  * 再接続後に同じメッセージが 2 件表示される場合：`chat_v2_room.js` の描画前重複チェック（メッセージ `id` の比較型が `number` で統一されているか）。
  * ルーム終了後も新しい部屋が作れない場合：`chatV2RoomModel.ts` の終了処理で `status = 'closed'` 更新と `chat_v2_seats` の `DELETE` が同一トランザクションで完了しているか。

---

### 工程 E: Vercel プレビュー、インスタンス間の通信、回帰確認

* **対応する要件・設計**:
  * **REQ**: `REQ-CHAT-V2-019`, `REQ-CHAT-V2-020`, `REQ-CHAT-V2-021`
  * **DES**: `DES-CHAT-V2-001`, `DES-CHAT-V2-009`, `DES-CHAT-V2-010`, `DES-CHAT-V2-012`
* **この工程で扱うファイル分割・新規作成・変更ファイル**:
  * **変更・確認対象**:
    * `public/js/chat_v2_socket_client.js`、`public/js/chat_v2_room.js`（複数実行インスタンス間でのメッセージ取りこぼしを防ぐため、`transports: ['polling', 'websocket']` による接続と `afterId` 差分同期ポーリング補完が正しく動作するかの最終調整）
    * `src/apps/chat_v2/chatV2Socket.ts`（`REDIS_URL` が設定されている場合の `@socket.io/redis-adapter` 接続と、未設定・障害時のフォールバック動作の確認）
    * `vercel.json`（存在有無・ルーティング・タイムアウト設定の確認、および Vercel プロジェクト設定での環境変数 `DATABASE_URL`・`CHAT_V2_ADMIN_KEY` の登録）
* **作業内容**:
  1. `vercel.json` の有無とビルド設定を確認し、Git の作業ブランチをプッシュして Vercel のプレビューデプロイ環境を作成する。
  2. Vercel の Preview 環境変数に検証用 Neon の `DATABASE_URL` と `CHAT_V2_ADMIN_KEY`（および利用可能な場合は `REDIS_URL`）を設定し、再デプロイする。
  3. 複数ブラウザ・複数タブから Preview URL にアクセスし、異なる実行インスタンスに振り分けられた場合でも Neon を単一の真実源として 5 部屋上限・5 席上限・同一席再利用・ルーム終了後の枠解放が一貫して機能すること、および別インスタンス接続タブ間でも新着メッセージが重複なく 1 件ずつ届くことを検証する。
  4. V1 チャット（`/chat`）および既存機能（`/`, `/ai/v2`, 存在しない URL の 404 応答）の全体回帰テストを実施し、要件定義書・設計書とのトレーサビリティとログへの秘密情報非出力を最終確認する。
* **確認手順**:
  1. ローカルで `npm run build` を実行し、本番ビルド（`./dist/index.js`）がエラーなく生成されることを確認する。
  2. Vercel の検証用プレビュー URL にアクセスし、以下を複数ブラウザ・複数タブで実施する。
     * ルーム作成（5 部屋上限・同時作成競合・維持時間設定）。
     * パスワード入室（誤パスワード拒否・5 席上限・明示退出による再利用）。
     * 同一ルーム内のリアルタイム投稿・受信（別インスタンス接続タブ間での到達確認）と別ルーム隔離。
     * 通信切断・ページ再読み込みからの同一席復帰と重複なし履歴再読込。
     * 維持時間満了および講師手動終了による全席解放・部屋枠解放・終了後アクセス拒否。
  3. 同じ Vercel プレビュー URL 上で既存機能の回帰確認を行う。
     * `/chat`（V1 全体チャット）の入室・履歴表示・投稿・受信ができ、V2 の 5 部屋カウントに影響しないこと。
     * `/`（TOP 画面）、`/ai/v2`（AI 質問画面）、`/not-found-test`（404 応答）が正常に動作すること。
  4. Vercel の Runtime Logs を確認し、リクエスト URL やエラーログにルームパスワードの平文・ハッシュ、`DATABASE_URL`、`CHAT_V2_ADMIN_KEY` が出力されていないことを確認する。
* **期待結果**:
  * Vercel の複数実行インスタンス環境においても、すべての `WISH-CHAT-V2-001`〜`009` の完了条件を満たし、既存 V1 機能にデグレードがない。
* **失敗時に確認する場所**:
  * Vercel 上で Socket.IO 接続がタイムアウトや 400 エラーになる場合：サーバー側・クライアント側のトランスポート設定（`polling` フォールバックが有効か）および Vercel のサーバーレス関数実行時間制限。
  * 別インスタンスに接続したタブに新着が届かない場合：`chat_v2_socket_client.js` の `afterId` 差分同期ポーリング間隔と `GET /api/chat/v2/rooms/:roomId/messages?afterId=...` の応答、および `chat_v2_room.js` の重複除去ロジック。
  * Vercel 上で DB 接続数超過エラーが出る場合：`db.ts` の `Pool` 設定（`max: 2`）と、トランザクションエラー時に `client.release()` が `finally` ブロックで確実に呼ばれているか全 Model ファイルを点検する。