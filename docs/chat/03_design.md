# リアルタイムチャット機能 基本設計書 (`docs/chat/03_design.md`)

## 0. 設計項目と要件の対応表（トレーサビリティ）

| 設計ID | 設計項目 | 対応する要件ID |
| :--- | :--- | :--- |
| **DES-CHAT-001** | レイヤー構成・ファイル分割・責務定義 | REQ-CHAT-001, REQ-CHAT-016 |
| **DES-CHAT-002** | ルーティング・静的ファイル・ミドルウェア登録順と既存影響 | REQ-CHAT-001, REQ-CHAT-012, REQ-CHAT-016 |
| **DES-CHAT-003** | HTTP API 設計および参加資格検証 | REQ-CHAT-001, REQ-CHAT-004, REQ-CHAT-008, REQ-CHAT-010, REQ-CHAT-011 |
| **DES-CHAT-004** | Socket.IO イベント設計（接続とルーム参加の分離） | REQ-CHAT-002, REQ-CHAT-003, REQ-CHAT-007, REQ-CHAT-008, REQ-CHAT-009, REQ-CHAT-012, REQ-CHAT-014 |
| **DES-CHAT-005** | DB スキーマ・インデックス・SQL クエリ方針 | REQ-CHAT-003, REQ-CHAT-004, REQ-CHAT-005, REQ-CHAT-007, REQ-CHAT-009 |
| **DES-CHAT-006** | 処理シーケンス（参加・履歴統合・投稿・切断・再入室・リスナー管理） | REQ-CHAT-002, REQ-CHAT-003, REQ-CHAT-004, REQ-CHAT-005, REQ-CHAT-015 |
| **DES-CHAT-007** | 定員管理（1台／複数台）・複数インスタンス同期（DB同期採用）・障害時制御 | REQ-CHAT-006, REQ-CHAT-007, REQ-CHAT-008, REQ-CHAT-009, REQ-CHAT-010 |
| **DES-CHAT-008** | 入力検証・XSS対策・環境変数管理・エラーハンドリング連携 | REQ-CHAT-011, REQ-CHAT-012, REQ-CHAT-013 |
| **DES-CHAT-009** | Vercel Functions（Fluid compute）およびローカル起動・WebSocket限定構成 | REQ-CHAT-006, REQ-CHAT-014, REQ-CHAT-015, REQ-CHAT-016 |

---

## 1. アーキテクチャ・責務分割 (`DES-CHAT-001`)
対応要件: `REQ-CHAT-001`, `REQ-CHAT-016`

既存の TODO アプリ（`src/apps/todo/`）のレイヤー構成（Router / Controller / Service / Model）を踏襲しつつ、チャット機能特有の責務（Socket 制御、定員管理、履歴管理、クライアント描画・同期）をファイル単位で分割する。

### 1.1. サーバー側・フロント側・SQL のファイル分割と責務

| 区分 | ファイルパス | 責務 |
| :--- | :--- | :--- |
| **ルーティング** | `src/apps/chat/chatRouter.ts` | `/chat` 画面表示ルートおよび `/api/chat/*` エンドポイントの定義。 |
| **コントローラー** | `src/apps/chat/chatController.ts` | HTTP リクエストの受付、パラメータ・ヘッダー検証、Service 呼び出し、JSON/HTML 応答、例外時の `next(err)` 連携。 |
| **検証ロジック** | `src/apps/chat/chatValidator.ts` | ユーザー名・コメント・roomId・seatToken 等の型・前後空白トリム・文字数検証（HTTP / Socket 双方で共用）。 |
| **サービス（Socket・進行）** | `src/apps/chat/chatSocketService.ts` | Socket.IO のイベント登録（`connection`, `chat:join`, `chat:heartbeat`, `chat:post`, `chat:sync`, `disconnect`）、ルーム参加制御、イベント内 `try/catch` 捕捉とログ・通知。 |
| **サービス（業務ロジック）** | `src/apps/chat/chatService.ts` | 入室可否判定・履歴取得・投稿保存と配信連携・差分同期・席更新/解放の業務オーケストレーション。 |
| **モデル（メッセージ）** | `src/apps/chat/chatMessageModel.ts` | `chat_messages` テーブルへのパラメータ化 SQL による INSERT、最新20件取得、差分（IDカーソル以降）取得。 |
| **モデル（参加席）** | `src/apps/chat/chatSeatModel.ts` | `chat_seats` テーブルを用いた原子的定員確認・席確保（トランザクション＋ロック）、有効期限更新、席解放、期限切れ席の回収。 |
| **ビュー** | `views/chat/index.ejs` | `/chat` 初期画面の描画。初期状態は「接続中（未入室）」とし、履歴・入力フォームを非活性状態で描画。`<%= ... %>` で自動エスケープを徹底。 |
| **ブラウザJS（制御）** | `public/chat/chatClient.js` | エントリーポイント。状態管理（未接続／接続済・未入室／入室済／満席／エラー）、Socket 接続・再接続、ハートビート、DB 差分同期タイマー制御。 |
| **ブラウザJS（描画）** | `public/chat/chatView.js` | DOM 操作専用。`textContent` を用いた安全なメッセージ描画、投稿IDによる重複排除・ソート統合、フォーム活性/非活性、満席・エラー表示切替。 |
| **DB定義SQL** | `sql/chat/040_create_chat_messages.sql` | `chat_messages` テーブルおよびインデックスの作成。 |
| **DB定義SQL** | `sql/chat/041_create_chat_seats.sql` | `chat_seats` テーブルおよびインデックスの作成（責務分離のためファイル分割）。 |
| **サーバー統合** | `index.ts` | Express アプリ生成、既存＋`/chat` ルーター登録、`http.createServer(app)` と Socket.IO の初期化・エクスポート（Vercel 実行対象）。 |
| **ローカル起動** | `local.ts` | `index.ts` から HTTP サーバーを読み込み、`PORT` で `server.listen(...)` を実行するローカル専用エントリーポイント。 |

---

## 2. ルーティング・静的ファイル・登録順と既存影響 (`DES-CHAT-002`)
対応要件: `REQ-CHAT-001`, `REQ-CHAT-012`, `REQ-CHAT-016`

### 2.1. 実 URL 一覧

| 種別 | 実 URL | 提供元 |
| :--- | :--- | :--- |
| チャット画面 | `GET /chat` | `chatRouter` → `views/chat/index.ejs` |
| チャット履歴 API | `GET /api/chat/messages` | `chatRouter` → `chatController` |
| チャット用静的 JS | `GET /chat/chatClient.js`, `GET /chat/chatView.js` | `express.static('public')`（`public/chat/*`） |
| Socket.IO クライアント | `GET /socket.io/socket.io.js`（または CDN/バンドル） | Socket.IO サーバー標準配信 |
| Socket.IO WebSocket | `wss://<host>/socket.io/?EIO=4&transport=websocket` | Socket.IO サーバー（HTTP サーバーの `upgrade` イベント） |

### 2.2. ミドルウェア・ルーター登録順（`index.ts`）
既存の 404 ハンドラーおよび共通エラーハンドラーを破壊しないよう、以下の順序で登録する。

1. 共通ミドルウェア（`express.json()`, `express.urlencoded()`, ログ等）
2. 静的ファイル配信（`express.static('public')`）
3. 既存ルーター（TOP `/`, TODO `/todo` 等, AI質問 `/ai` 等）
4. **チャットルーターの追加**:
   * `app.use('/chat', chatPageRouter)`（`GET /chat`）
   * `app.use('/api/chat', chatApiRouter)`（`GET /api/chat/messages` 等）
5. **既存 404 ハンドラー**（未一致ルートすべてを捕捉）
6. **既存 共通エラーハンドラー**（4引数 `(err, req, res, next)`）

* **既存機能への影響確認**:
  * Socket.IO は Express のルート評価より前段の HTTP サーバーレベル（`request` / `upgrade` リスナー）で `/socket.io` パスを処理するため、Express の既存ルート・404・共通エラーハンドラーに干渉しない。
  * `/chat` および `/api/chat` 配下の存在しないパスは、既存の 404 ハンドラーへフォールバックする。
  * `/chat` および `/api/chat` の HTTP 処理で発生した予期せぬ例外は `next(err)` で既存の共通エラーハンドラーへ渡す。

---

## 3. HTTP API・Socket.IO イベント設計 (`DES-CHAT-003`, `DES-CHAT-004`)

### 3.1. HTTP エンドポイント一覧 (`DES-CHAT-003`)
対応要件: `REQ-CHAT-001`, `REQ-CHAT-004`, `REQ-CHAT-008`, `REQ-CHAT-010`, `REQ-CHAT-011`

| メソッド | パス | 認可・参加資格検証 | 正常応答 | エラー応答 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/chat` | なし（画面シェルのみ返却。履歴データは含めない） | `200 OK` (`text/html`, `views/chat/index.ejs`) | `500`（既存エラーハンドラーへ連携） |
| `GET` | `/api/chat/messages` | **必須**: リクエストヘッダー `X-Chat-Seat-Token`（およびクエリ `roomId`）を受け取り、`chat_seats` テーブル上で「有効期限内かつ該当ルームの席が存在すること」を DB 照合する。DB 障害時は確認不可として拒否（フェイルクローズ）。 | `200 OK` (`application/json`)<br>`{ messages: [...], serverTime }` | `400`: パラメータ不正<br>`403`: 参加資格なし／満席／席期限切れ<br>`503`: 共有状態（DB）確認不可<br>`500`: 想定外エラー（既存エラーハンドラーへ連携） |

* **HTTP 履歴取得時の参加資格検証方針**:
  * `chat:join` 成功時にサーバーが暗号学的乱数（UUID v4 等）で発行し、`chat_seats.seat_token` に保存したトークンをクライアントへ返却する。
  * HTTP で `/api/chat/messages` を呼び出す際は `X-Chat-Seat-Token` ヘッダーに同トークンを付与する。サーバーは毎回 DB の `chat_seats` を照合し、有効な席に紐づかないリクエストは `403 Forbidden` で拒否する（未入室者・6人目による直叩きを防止）。

### 3.2. Socket.IO イベント一覧 (`DES-CHAT-004`)
対応要件: `REQ-CHAT-002`, `REQ-CHAT-003`, `REQ-CHAT-007`, `REQ-CHAT-008`, `REQ-CHAT-009`, `REQ-CHAT-012`, `REQ-CHAT-014`

**「WebSocket 接続（`connection`）」と「ルーム参加（`chat:join`）」を明確に分離する。** 接続直後はどの Socket ルームにも所属させず、新着メッセージも配信しない。`chat:join` で共有状態の席確保に成功したクライアントのみ `socket.join(roomId)` を行う。

| イベント名 | 送信元 → 受信先 | Payload | Ack（応答） | 失敗時の挙動 |
| :--- | :--- | :--- | :--- | :--- |
| `connection` | クライアント → サーバー | なし（WebSocket 接続確立） | なし | 未入室状態のまま待機。ルームには参加させない。 |
| `chat:join` | クライアント → サーバー | `{ roomId: string, clientId: string }` | `{ ok: true, seatToken: string, roomId: string, expiresAt: string }` または `{ ok: false, code: 'ROOM_FULL' \| 'INVALID_INPUT' \| 'SERVICE_UNAVAILABLE', message: string }` | `ROOM_FULL`: ルーム未参加のまま満席案内を表示。<br>`SERVICE_UNAVAILABLE`: 共有状態確認不可として入室拒否・エラー表示。 |
| `chat:heartbeat` | クライアント → サーバー | `{ roomId: string, seatToken: string }` | `{ ok: true, expiresAt: string }` または `{ ok: false, code: 'SEAT_EXPIRED' \| 'SERVICE_UNAVAILABLE' }` | `SEAT_EXPIRED`: 投稿停止し再入室フローへ移行。<br>`SERVICE_UNAVAILABLE`: 警告表示・投稿一時停止。 |
| `chat:post` | クライアント → サーバー | `{ roomId: string, seatToken: string, userName: string, comment: string }` | `{ ok: true, message: { id, roomId, userName, comment, createdAt } }` または `{ ok: false, code: 'INVALID_INPUT' \| 'UNAUTHORIZED' \| 'DB_ERROR' \| 'SERVICE_UNAVAILABLE', message: string }` | 検証失敗・席無効・DB保存失敗時は **一切配信せず**、送信元へのみ ack でエラー返却。サーバーはクラッシュさせない。 |
| `chat:message` | サーバー → 同一ルーム参加者 | `{ id: number, roomId: string, userName: string, comment: string, createdAt: string }` | なし（ブロードキャスト） | DB 保存成功後のみ送信。受信側は `id` で重複排除して描画。 |
| `chat:sync` | クライアント → サーバー | `{ roomId: string, seatToken: string, afterId: number }` | `{ ok: true, messages: [...] }` または `{ ok: false, code: 'UNAUTHORIZED' \| 'SERVICE_UNAVAILABLE' }` | DB 同期用差分取得。席無効時は拒否。失敗時は次回周期で再試行。 |
| `disconnect` | クライアント切断 → サーバー | 切断理由（`reason`） | なし | 当該ソケットに紐づく席を `chat_seats` から即時削除（解放）。DB 障害時はログ記録し、TTL 回収に委ねる。 |

---

## 4. データベース設計 (`DES-CHAT-005`)
対応要件: `REQ-CHAT-003`, `REQ-CHAT-004`, `REQ-CHAT-005`, `REQ-CHAT-007`, `REQ-CHAT-009`

### 4.1. `chat_messages` テーブル（`sql/chat/040_create_chat_messages.sql`）

| 列名 | 型 | 制約 | 説明 |
| :--- | :--- | :--- | :--- |
| `id` | `BIGSERIAL` | `PRIMARY KEY` | 一意かつ単調増加する投稿ID（重複排除・カーソル同期キー）。 |
| `room_id` | `VARCHAR(64)` | `NOT NULL` | ルーム識別子（既定: `'default'`）。 |
| `user_name` | `VARCHAR(50)` | `NOT NULL` | トリム済みユーザー名（アプリ層で上限文字数を検証）。 |
| `comment` | `TEXT` | `NOT NULL` | トリム済みコメント本文（アプリ層で上限文字数を検証）。 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 投稿日時（UTC 基準）。 |

* **インデックス**:
  * `idx_chat_messages_room_id_id` ON `chat_messages (room_id, id DESC)` — ルーム別の最新20件取得および `id > $2` の差分同期を高速化。

### 4.2. `chat_seats` テーブル（`sql/chat/041_create_chat_seats.sql`）

| 列名 | 型 | 制約 | 説明 |
| :--- | :--- | :--- | :--- |
| `seat_token` | `VARCHAR(64)` | `PRIMARY KEY` | 入室許可時に発行する一意トークン。 |
| `room_id` | `VARCHAR(64)` | `NOT NULL` | ルーム識別子。 |
| `client_id` | `VARCHAR(64)` | `NOT NULL` | ブラウザタブ単位のクライアント識別子（リロード時の席再利用・重複防止用）。 |
| `socket_id` | `VARCHAR(64)` | `NULL` | 現在紐づく Socket.IO の `socket.id`。 |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` | 席の有効期限（ハートビートで延長。超過分は自動回収対象）。 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 入室日時。 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 最終更新日時。 |

* **制約・インデックス**:
  * `uq_chat_seats_room_client` `UNIQUE (room_id, client_id)` — 同一タブの再接続・リロード時に重複して2席消費するのを防止。
  * `idx_chat_seats_room_expires` ON `chat_seats (room_id, expires_at)` — 有効席数カウント・期限切れ席の回収を高速化。

### 4.3. パラメータ化クエリと「最新20件を古い順に表示」する方針
* すべての SQL は `pg` 等のプレースホルダ（`$1, $2, ...`）を用いたパラメータ化クエリとし、文字列結合による SQL 組み立てを禁止する。
* **最新20件を古い順（時系列昇順）に取得する方法**:
  * サブクエリで `WHERE room_id = $1 ORDER BY id DESC LIMIT 20` により最新20件を抽出し、外側クエリで `ORDER BY id ASC` に並び替えて返却する。
  * `id`（`BIGSERIAL`）は同一 DB 内で単調増加するため、同一ミリ秒に複数投稿があっても順序が一意に定まる。

---

## 5. 処理シーケンス・履歴統合・リスナー管理 (`DES-CHAT-006`)
対応要件: `REQ-CHAT-002`, `REQ-CHAT-003`, `REQ-CHAT-004`, `REQ-CHAT-005`, `REQ-CHAT-015`

### 5.1. 基本シーケンス（参加 → 履歴取得 → 投稿 → 配信 → 切断 → 再入室）
1. **初期表示**: ブラウザが `GET /chat` を取得。画面は「接続中・入力無効」で初期化。`sessionStorage` にタブ固有の `clientId` を生成・保持する。
2. **接続**: クライアントが Socket.IO（WebSocket 限定）で接続。
3. **入室（`chat:join`）**: `connect` イベント発火時に `chat:join` を送信。サーバーは DB トランザクション内で期限切れ席を回収し、有効席数が 5 未満（または同一 `clientId` の既存席あり）なら席を確保して `seatToken` を返却し、`socket.join(roomId)` を実行。
4. **履歴取得と新着統合**:
   * 入室成功後、クライアントは `GET /api/chat/messages?roomId=default`（ヘッダー `X-Chat-Seat-Token`）で最新20件を取得する。
   * **履歴取得中の新着メッセージの統合**: 履歴取得リクエスト中に `chat:message` で新着が届いた場合、クライアントは `Map<number, Message>`（キー = 投稿 `id`）に一時保持・統合する。履歴取得完了後、取得した20件と `Map` 内の新着を `id` でマージし、`id` 昇順でソートして描画する（重複排除＋取りこぼし防止）。
5. **投稿・検証・DB保存・配信**:
   * 送信時、クライアントは送信ボタンを無効化し `chat:post` を送信。
   * サーバーは `chat_seats` で `seatToken` の有効性を確認 → `chatValidator` で入力検証 → `chat_messages` へ INSERT → **INSERT 成功後のみ** `io.to(roomId).emit('chat:message', savedMessage)` で同一ルームへ配信し、送信元へ ack を返す。
6. **切断**:
   * サーバー側 `disconnect` で該当 `socket_id` の席を削除（解放）。
   * クライアント側は `disconnect` 検知時に即座に「再接続中」表示へ切り替え、**送信ボタンを無効化**し、ハートビート・同期タイマーを停止する。
7. **再接続・再入室**:
   * Socket.IO の自動再接続で `connect` が再発火したら、再度 `chat:join` を実行する。
   * **再入室が許可されるまで投稿操作は無効化・サーバー側も拒否**する。
   * 再入室成功後、最新20件（または `afterId` 以降の差分＋最新20件整合）を取得して画面を復元し、投稿を再開する。再入室時に満席（`ROOM_FULL`）だった場合は満席表示へ遷移する。

### 5.2. 切断後にイベントリスナーが増えない設計
* **クライアント側**: `socket` インスタンスはページライフサイクル内で1回のみ生成し、`socket.on('connect', ...)`, `socket.on('chat:message', ...)`, `socket.on('disconnect', ...)` 等のリスナー登録も初期化関数内で1回のみ行う。`connect` コールバック内で新たな `socket.on(...)` や `form.addEventListener(...)` を登録しない。
* **タイマー管理**: ハートビート用・DB 同期用の `setInterval` は変数で保持し、再入室時に新規開始する前および `disconnect` 時に必ず `clearInterval` して多重起動を防ぐ。
* **サーバー側**: `io.on('connection', (socket) => { ... })` 内でソケット単位のリスナーを1回のみ登録する。

---

## 6. 定員管理と複数インスタンス同期 (`DES-CHAT-007`)
対応要件: `REQ-CHAT-006`, `REQ-CHAT-007`, `REQ-CHAT-008`, `REQ-CHAT-009`, `REQ-CHAT-010`

### 6.1. 複数インスタンス同期方式の選定：**DB 同期を採用**
* **判断理由**:
  * 既存アプリは Neon（PostgreSQL）を利用しており、DB 同期であれば外部 Redis サービスの追加契約・`REDIS_URL` 管理・接続障害点の増加を回避でき、ローカル・Vercel 双方で一貫して動作する。
  * 定員5名の小規模チャットであり、Neon DB への負荷も許容範囲に収まる。
  * 同一インスタンス内のユーザーには Socket.IO で即時配信しつつ、別インスタンスで投稿されたメッセージは定期差分同期（`chat:sync`）で補完するハイブリッド構成とする。
  * ※将来的に大規模化・ミリ秒単位の多台間即時性が必要になった場合は、`chatSocketService` に `@socket.io/redis-adapter` を差し込めるよう、配信呼び出しをサービス層に局所化する。

### 6.2. DB 同期の取りこぼし・重複防止と同期間隔
* **同期間隔**: 入室中クライアントが **3秒ごと** に `chat:sync`（`afterId = クライアントが保持する最大投稿ID`）を送信する（Socket.IO の HTTP long-polling とは完全に独立したアプリケーション層の WebSocket イベント）。
* **取りこぼし防止**: サーバーは `WHERE room_id = $1 AND id > $2 ORDER BY id ASC LIMIT 50` で欠落分をすべて返却する。
* **重複防止**: クライアントは受信したメッセージを投稿 `id` をキーとする `Map` で管理し、描画済みの `id` はスキップする。

### 6.3. 1台・複数台共通の定員管理（共有状態による原子的席確保）
1台構成・複数台構成のどちらでもプロセス内メモリで人数を数えず、常に Neon DB の `chat_seats` を唯一の正とする。

1. **原子的席確保（トランザクション＋アドバイザリーロック）**:
   * `BEGIN`
   * `SELECT pg_advisory_xact_lock(hashtext($1))`（ルーム単位のトランザクションロックにより、複数インスタンスからの同時入室競合を直列化）
   * 期限切れ席の回収: `DELETE FROM chat_seats WHERE room_id = $1 AND expires_at <= NOW()`
   * 既存席の確認（リロード・再接続時の同一 `client_id`）: 存在すれば `seat_token`・`socket_id`・`expires_at` を更新して許可。
   * 新規入室判定: `SELECT COUNT(*) FROM chat_seats WHERE room_id = $1 AND expires_at > NOW()` が **5 未満** なら INSERT して許可、**5 以上** なら `ROOM_FULL` で拒否。
   * `COMMIT`
2. **席の有効期限（TTL）・更新・異常終了時の回収**:
   * **TTL**: 45秒（`NOW() + INTERVAL '45 seconds'`）
   * **更新（ハートビート）**: クライアントが **15秒ごと** に `chat:heartbeat` を送信し、`expires_at` を 45秒先へ延長する。
   * **正常解放**: `disconnect` 時に `DELETE FROM chat_seats WHERE socket_id = $1` で即時解放。
   * **異常終了回収**: ブラウザ強制終了・サーバークラッシュで `disconnect` が走らなくても、45秒経過後に次回の入室判定・カウント時に自動削除される。
3. **共有状態障害時のフェイルクローズ**:
   * `chat_seats` へのクエリが失敗（タイムアウト・接続断）した場合、入室・履歴取得・投稿のすべてを拒否し、`SERVICE_UNAVAILABLE` を返却する（メモリ上の仮許可は行わない）。

### 6.4. 接続先が別の2台を使う確認方法
* **ローカル複数起動**: 同一の Neon DB を参照しつつ、ポートを変えて2プロセスを起動する（例: `PORT=3001` をインスタンス A、`PORT=3002` をインスタンス B）。起動時にインスタンス識別子（例: `INSTANCE_ID=A` / `B`）をログ出力する。
* **確認手順**:
  1. インスタンス A に3タブ、インスタンス B に2タブ接続し、合計5人が入室できることを確認。
  2. 6タブ目をインスタンス A（および B）へ接続し、全台合算5人のため `ROOM_FULL` で拒否されることを確認。
  3. インスタンス A のタブから投稿し、インスタンス B のタブへ 3秒以内の同期で重複なく表示されることを確認。
  4. インスタンス B のプロセスを強制終了（`SIGKILL` 等）し、45秒後に別タブから入室可能（席回収）であることを確認。

---

## 7. セキュリティ・入力検証・エラーハンドリング (`DES-CHAT-008`)
対応要件: `REQ-CHAT-011`, `REQ-CHAT-012`, `REQ-CHAT-013`

### 7.1. 入力検証（`chatValidator.ts`）
クライアント側（UX）とサーバー側（必須）で同一ルールを適用する。
* **型チェック**: `typeof value === 'string'` 以外は即座に拒否。
* **前後空白**: 半角・全角空白（`/^[\s\u3000]+|[\s\u3000]+$/g`）をトリム後に評価。トリム後 0 文字（空文字・空白のみ）は拒否。
* **文字数上限**: コードポイント単位（`Array.from(str).length`）でカウントし、上限超過を拒否（仮値: ユーザー名 20文字、コメント 200文字 ※末尾「要確認」）。

### 7.2. XSS 対策
* **EJS**: `views/chat/index.ejs` では `<%= ... %>` のみ使用し、`<%- ... %>` を使用しない。
* **ブラウザ JS**: `public/chat/chatView.js` では `element.textContent = ...` を用いてユーザー名・コメント・時刻・エラー文言を挿入し、`innerHTML` / `insertAdjacentHTML` を禁止する。

### 7.3. サーバー専用環境変数
* `DATABASE_URL` / `DATABASE_URL_POOLED`（既存共有）はサーバー側コードのみから `process.env` で参照する。
* ローカルは `.env`（`.gitignore` 対象）、Vercel はプロジェクト環境変数で管理し、クライアント JS・EJS・ドキュメントへ実値を出力しない。

### 7.4. エラーハンドリング連携
* **HTTP（Express）**: `chatController.ts` でバリデーションエラー・403・503 は構造化 JSON を返し、予期せぬ例外は `next(err)` で既存のグローバルエラーハンドラーへ委譲する。
* **Socket.IO**: `chatSocketService.ts` の全イベントハンドラーを `async` + `try / catch` で囲み、例外発生時はサーバーログ（イベント名・socketId・エラー概要）を記録し、ack または `chat:error` イベントで安全なユーザー向けメッセージを返却する（未捕捉例外によるプロセス終了を防止）。

---

## 8. Vercel Functions（Fluid compute）・ローカル起動構成 (`DES-CHAT-009`)
対応要件: `REQ-CHAT-006`, `REQ-CHAT-014`, `REQ-CHAT-015`, `REQ-CHAT-016`

### 8.1. HTTP サーバー実行対象・エクスポートとローカル起動
* **`index.ts`（Vercel 実行対象）**:
  * Express アプリ `app` を生成し、既存ルート＋チャットルートを登録。
  * `const server = http.createServer(app)` を生成し、`new Server(server, { path: '/socket.io', transports: ['websocket'], allowUpgrades: false })` で Socket.IO をアタッチ。
  * Vercel の Node.js / Fluid compute で HTTP + WebSocket を扱える形式で `server`（または公式推奨のサーバーエクスポート形式）をデフォルトエクスポートする。
* **`local.ts`（ローカル起動用）**:
  * `index.ts` から `server` をインポートし、`server.listen(process.env.PORT || 3000)` を実行する。

### 8.2. WebSocket 限定設定と接続不可時の案内
* **サーバー側**: `transports: ['websocket']`（HTTP long-polling を無効化）。
* **クライアント側**: `io({ path: '/socket.io', transports: ['websocket'], reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 1000, reconnectionDelayMax: 5000 })`。
* **接続不可時**: `connect_error` を捕捉し、「リアルタイム通信（WebSocket）に接続できません。ネットワーク環境を確認してください。」等の案内を画面に表示し、投稿を無効化する。

### 8.3. Vercel 設定（Fluid compute・`maxDuration`・環境変数）
* **Fluid compute**: Vercel プロジェクト設定で Fluid compute を有効化し、WebSocket 接続の同時処理と実行時間を有効活用する。
* **`maxDuration`**: プロジェクトの Vercel プラン上限に合わせて `vercel.json` 等で適切な最大実行時間を設定する（一般的に Fluid compute 有効時の上限はプランにより異なるため、適用前に現行プランの上限を確認する）。
* **切断前提の設計**: `maxDuration` 到達や再デプロイによる切断は正常系として扱い、クライアントの自動再接続 → `chat:join`（同一 `clientId` での席再確保）→ 履歴復元で業務継続する。
* **静的ファイルと Socket.IO パス**: `public/chat/*` は Express の静的配信または Vercel の静的アセット設定と競合しないよう `/chat/*` で配信し、`/socket.io/*` は必ずサーバー Function へルーティングされるよう `vercel.json` のリライト／ルート設定を確認する。

### 8.4. 参考にした公式資料と判断理由
* **Vercel: WebSocket support is now generally available / WebSocket connections on Vercel Functions**
  * 判断理由: Vercel Functions（Fluid compute）上で WebSocket を維持できる一方、最大実行時間による切断や複数インスタンス分散が発生するため、「WebSocket 限定」「自動再接続・再入室」「外部 DB での共有状態管理」を必須とした。
* **Socket.IO: Client options / Using multiple nodes**
  * 判断理由: 複数インスタンス環境では HTTP long-polling がスティッキーセッションを要求するため `transports: ['websocket']` に限定し、プロセス内メモリに依存しない DB 同期＋共有 DB 定員管理を採用した。

---

## 9. 未確定事項と前提

### 9.1. 前提条件（現時点で置いた仮定）
* 既存アプリは Express / TypeScript / EJS / Neon（PostgreSQL）で構成され、ルートは `/`（TOP）、`/todo`、`/ai` 等が存在する前提。
* 既存アプリにはログイン認証がなく、`/chat` は一般ユーザーがユーザー名を任意入力して利用する前提。
* ルームは固定1ルーム（`room_id = 'default'`）とし、参加人数は「1タブ（`sessionStorage` の `clientId`）＝ 1名」としてカウントする前提。
* 複数インスタンス間の同期は、追加インフラ不要な **DB 同期（3秒間隔）** を第一案として設計した。

### 9.2. 実装開始前の未確定事項（要確認）
1. **既存コードの実態確認**: `index.ts`、`local.ts`、`package.json`、`vercel.json`、既存 DB 接続モジュール（`DATABASE_URL` / `DATABASE_URL_POOLED` の使い分け）、既存 404・共通エラーハンドラーの正確な実装とパス。
2. **文字数上限の確定**: ユーザー名（仮: 20文字）、コメント（仮: 200文字）の最終確定。
3. **満席時の再試行 UI**: 手動「再入室を試す」ボタンのみとするか、自動再試行を併用するか。
4. **Vercel プランと Fluid compute 設定**: 利用プラン（Hobby / Pro 等）における現行の `maxDuration` 上限、および Vercel Functions での HTTP サーバーエクスポート形式の最新仕様確認。