# リアルタイムチャット V2 設計書 (`docs/chat_v2/02_design.md`)

## 1. 全体構成・画面遷移・V1共存設計

### 1.1 設計項目一覧と要件（REQ）トレーサビリティ

| 設計 ID | 設計項目名 | 対応する要件 ID |
| :--- | :--- | :--- |
| **DES-CHAT-V2-001** | 画面遷移とルーティング分離（V1 との共存） | `REQ-CHAT-V2-001`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-009`, `REQ-CHAT-V2-020` |
| **DES-CHAT-V2-002** | HTTP と Socket.IO の責務分担・名前空間分離 | `REQ-CHAT-V2-001`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-020` |
| **DES-CHAT-V2-003** | 新規作成・変更ファイル一覧 | `REQ-CHAT-V2-020`, `REQ-CHAT-V2-021` |
| **DES-CHAT-V2-004** | DB スキーマ設計（ルーム・席・投稿のひも付けと終了時刻管理） | `REQ-CHAT-V2-002`, `REQ-CHAT-V2-005`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-013` |
| **DES-CHAT-V2-005** | パスワードハッシュおよびタブ単位の再入室状態管理 | `REQ-CHAT-V2-002`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-017` |
| **DES-CHAT-V2-006** | 全操作における入室資格（有効席・開催中）検証設計 | `REQ-CHAT-V2-005`, `REQ-CHAT-V2-008`, `REQ-CHAT-V2-013`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-018` |
| **DES-CHAT-V2-007** | 5部屋上限を守るルーム作成の排他処理順 | `REQ-CHAT-V2-002`, `REQ-CHAT-V2-004` |
| **DES-CHAT-V2-008** | 各ルーム5席上限を守る入室・切断保持・再接続・解放の処理順 | `REQ-CHAT-V2-005`, `REQ-CHAT-V2-006`, `REQ-CHAT-V2-010`, `REQ-CHAT-V2-011`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-017` |
| **DES-CHAT-V2-009** | 複数インスタンス間配信（Neon + Socket.IO / Redis Adapter 候補検討）と Vercel 運用設計 | `REQ-CHAT-V2-019` |
| **DES-CHAT-V2-010** | 共有サービス（DB / Redis）障害時の画面表示と縮退処理 | `REQ-CHAT-V2-003`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-019` |
| **DES-CHAT-V2-011** | メッセージ保存→配信順序、最新20件表示、履歴と新着の重複除去・ルーム移動時切替 | `REQ-CHAT-V2-013`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-015`, `REQ-CHAT-V2-017` |
| **DES-CHAT-V2-012** | パスワード試行制限、XSS エスケープ、秘密情報の非露出設計 | `REQ-CHAT-V2-001`, `REQ-CHAT-V2-002`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-008` |
| **DES-CHAT-V2-013** | Service・Model・ブラウザ側 JavaScript の責務分割と処理トレース | `REQ-CHAT-V2-021` |

---

### 1.2 画面遷移と V1 との共存 (`DES-CHAT-V2-001`)
* **対応 REQ**: `REQ-CHAT-V2-001`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-009`, `REQ-CHAT-V2-020`
* **V1 との共存方針**:
  * V1 の画面ルート（`/chat`）、API（`/api/chat`）、Socket.IO デフォルト名前空間（`/` の `chat:join` 等）、DB テーブル（`chat_seats`, `chat_messages`）には一切手を加えない。
  * V2 は専用の URL プレフィックス（`/chat/v2`, `/api/chat/v2`）、専用の Socket.IO 名前空間（`/chat-v2`）、専用の DB テーブル群（`chat_v2_*`）で完全に分離する。

```text
[TOP画面: /] ──(リンク/直接アクセス)──> [V1 全体チャット: /chat]（既存・独立稼働）
      │
      └──(リンク/直接アクセス)──> [V2 ルーム一覧・作成画面: /chat/v2]
                                        │  ├─ 1. 新規ルーム作成（POST /api/chat/v2/rooms）→ 一覧更新
                                        │  ├─ 2. ルーム選択 → パスワード入力ダイアログ
                                        │  │     └─ 入室申込（POST /api/chat/v2/rooms/:roomId/join）
                                        │  │          ├─ 失敗（不一致/満席/試行ロック）→ 一覧にエラー表示
                                        │  │          └─ 成功（seatToken 発行・sessionStorage 保存）
                                        │  └─ 3. 講師による手動終了（POST /api/chat/v2/rooms/:roomId/close）
                                        ▼
                                  [V2 ルーム内チャット画面: /chat/v2/rooms/:roomId]
                                        ├─ 未認証・期限切れアクセス → /chat/v2 へ強制リダイレクト
                                        ├─ 入室・再接続復帰（Socket: v2:join / v2:resume）→ 履歴20件表示
                                        ├─ 投稿（Socket: v2:post）→ 保存後に同一ルームへ新着配信（v2:message）
                                        ├─ 通信切断 → 席を保持したまま投稿欄ロック・再接続時に自動復帰
                                        └─ 「退出」ボタン押下（Socket: v2:leave / POST leave）またはルーム終了通知
                                              └─ 席解放・sessionStorage 破棄 → [/chat/v2] へ戻る
```

---

### 1.3 HTTP と Socket.IO の責務分担 (`DES-CHAT-V2-002`)
* **対応 REQ**: `REQ-CHAT-V2-001`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-020`

| 通信方式 | エンドポイント / イベント名 | 主な責務 |
| :--- | :--- | :--- |
| **HTTP (GET)** | `GET /chat/v2` | 一覧・新規作成画面（EJS）の初期描画 |
| **HTTP (GET)** | `GET /chat/v2/rooms/:roomId` | ルーム内チャット画面（EJS）の骨格描画（実データは入室資格確認後に取得） |
| **HTTP (GET)** | `GET /api/chat/v2/rooms` | 開催中ルーム一覧の JSON 取得（パスワード・ハッシュは除外） |
| **HTTP (POST)** | `POST /api/chat/v2/rooms` | 新規ルーム作成（入力検証・5部屋上限排他チェック・DB保存） |
| **HTTP (POST)** | `POST /api/chat/v2/rooms/:roomId/join` | パスワード照合・5席上限排他チェック・`seatToken` 発行（URL にパスワードを出さないため POST ボディを使用） |
| **HTTP (POST)** | `POST /api/chat/v2/rooms/:roomId/leave` | 明示退出時の席解放（Socket 切断中やページ離脱時のフォールバック兼用） |
| **HTTP (POST)** | `POST /api/chat/v2/rooms/:roomId/close` | 講師用キー検証による使用済みルームの強制終了と残存席一括解放 |
| **HTTP (GET)** | `GET /api/chat/v2/rooms/:roomId/messages` | 入室時の過去履歴 20 件取得、および `afterId` 指定による差分メッセージ同期 |
| **Socket.IO** | 名前空間 `/chat-v2` の `v2:join` / `v2:resume` | 入室済み `seatToken` の検証、Socket ルーム（`room:${roomId}`）への参加、最新履歴 20 件返却 |
| **Socket.IO** | 名前空間 `/chat-v2` の `v2:post` | 入室資格とルーム開催状態の再確認、メッセージ DB 保存、保存完了後の `v2:message` ブロードキャスト |
| **Socket.IO** | 名前空間 `/chat-v2` の `v2:leave` | 明示退出イベント受付、DB 席解放、Socket ルームからの離脱 |
| **Socket.IO** | 名前空間 `/chat-v2` の `v2:room_closed` | 時間満了または講師操作でルーム終了した際の参加者画面への即時終了通知 |

---

### 1.4 新規作成・変更ファイル一覧 (`DES-CHAT-V2-003`)
* **対応 REQ**: `REQ-CHAT-V2-020`, `REQ-CHAT-V2-021`

| 区分 | ファイルパス | 役割概要 |
| :--- | :--- | :--- |
| **新規（DB）** | Neon SQL（マイグレーション用 SQL） | `chat_v2_rooms`, `chat_v2_seats`, `chat_v2_messages` のテーブル・インデックス定義 |
| **新規（検証）** | `src/apps/chat_v2/chatV2Validator.ts` | 定数（上限値・文字数）および作成・入室・投稿・退出ペイロードの形式検証 |
| **新規（Model）** | `src/apps/chat_v2/chatV2RoomModel.ts` | ルームテーブルの SQL 操作、期限切れ更新、5 部屋上限排他トランザクション |
| **新規（Model）** | `src/apps/chat_v2/chatV2SeatModel.ts` | 席テーブルの SQL 操作、5 席上限排他トランザクション、再入室検証、一括席解放 |
| **新規（Model）** | `src/apps/chat_v2/chatV2MessageModel.ts` | 投稿テーブルの SQL 操作、最新 20 件昇順取得、`afterId` 差分取得 |
| **新規（Service）** | `src/apps/chat_v2/chatV2RoomService.ts` | パスワードハッシュ化・照合、試行回数制限、ルーム作成・一覧・期限切れ／講師終了業務 |
| **新規（Service）** | `src/apps/chat_v2/chatV2ChatService.ts` | 入室席発行、再入室同一席再利用判定、1タブ1ルーム切替、投稿検証・保存、明示退出業務 |
| **新規（入口）** | `src/apps/chat_v2/chatV2Router.ts` | `/chat/v2` および `/api/chat/v2` の Express ルーター定義 |
| **新規（入口）** | `src/apps/chat_v2/chatV2Socket.ts` | Socket.IO `/chat-v2` 名前空間の接続・イベントハンドラ定義 |
| **新規（画面）** | `views/chat_v2/lobby.ejs` | ルーム一覧・新規作成・パスワード入力モーダル・講師終了操作の EJS テンプレート |
| **新規（画面）** | `views/chat_v2/room.ejs` | ルーム内チャット（履歴エリア・新着区切り線・投稿フォーム・退出ボタン）の EJS テンプレート |
| **新規（JS）** | `public/js/chat_v2_lobby.js` | 一覧画面の API 通信・残り時間カウントダウン・作成フォーム送信・入室認証処理 |
| **新規（JS）** | `public/js/chat_v2_socket_client.js` | Socket.IO `/chat-v2` 通信制御・切断検知・自動再接続・差分同期ポーリング制御 |
| **新規（JS）** | `public/js/chat_v2_room.js` | ルーム画面の DOM 描画・履歴/新着分離と重複除去・投稿フォーム制御・退出と `sessionStorage` 管理 |
| **変更（既存）** | `index.ts` | `chatV2PageRouter`, `chatV2ApiRouter` のマウント追加と `attachChatV2Socket` の呼び出し追加 |
| **変更（既存）** | `src/apps/chat/chatSocket.ts` | `attachChatSocket` が生成した `Server` インスタンスの戻り値利用確認（既存コードで既に `return io;` 済みのため原則無変更、トランスポート設定のみ Vercel 確認時に調整検討） |

---

## 2. データ設計・状態管理・入室資格検証

### 2.1 DB テーブル設計（ルーム・席・投稿のひも付けと終了時刻管理） (`DES-CHAT-V2-004`)
* **対応 REQ**: `REQ-CHAT-V2-002`, `REQ-CHAT-V2-005`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-013`
* **DB 接続**: 既存の `db.ts`（`DATABASE_URL` を用いた `pg.Pool`）を使用する。

#### ① `chat_v2_rooms`（ルーム管理テーブル）
| カラム名 | 型・制約 | 説明 |
| :--- | :--- | :--- |
| `id` | `BIGSERIAL PRIMARY KEY` | ルーム一意 ID |
| `name` | `VARCHAR(30) NOT NULL` | ルーム名（1〜30文字） |
| `password_hash` | `TEXT NOT NULL` | ソルト付きパスワードハッシュ（`salt:derivedKey` 形式） |
| `duration_minutes` | `INTEGER NOT NULL` | 指定維持時間（1〜60 の整数） |
| `status` | `VARCHAR(16) NOT NULL DEFAULT 'active'` | ルーム状態（`'active'`：開催中、`'closed'`：終了済み） |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | 作成時刻 |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | 確定終了時刻（`created_at + duration_minutes * interval '1 minute'`） |

* **終了時刻と開催中判定の基準**:
  * 作成時に DB サーバー時刻基準で `expires_at` を確定保存する。
  * 「現在開催中」の判定条件は常に **`status = 'active' AND expires_at > NOW()`** とする。API 呼び出しや入室・投稿・作成の各トランザクション冒頭で `status = 'active' AND expires_at <= NOW()` のレコードを `'closed'` へ更新し、遅延なく枠を解放する。

#### ② `chat_v2_seats`（入室席管理テーブル）
| カラム名 | 型・制約 | 説明 |
| :--- | :--- | :--- |
| `seat_token` | `VARCHAR(64) PRIMARY KEY` | タブ単位で発行する暗号学的ランダムトークン |
| `room_id` | `BIGINT NOT NULL REFERENCES chat_v2_rooms(id) ON DELETE CASCADE` | 所属ルーム ID（外部キーでルームとひも付け） |
| `tab_id` | `VARCHAR(64) NOT NULL` | ブラウザタブ固有識別子（同一タブの二重着席防止用） |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | 着席時刻 |
| `last_seen_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | 最終通信・復帰時刻 |

* **設計上の重要点（V1 との違い）**: V1 の `chat_seats` のような短い TTL（45 秒）による自動削除は行わない。通信切断やタブ閉鎖中もレコードを保持し、**明示退出時（`DELETE`）またはルーム終了時（対象 `room_id` の全レコード `DELETE`）** にのみ解放する。

#### ③ `chat_v2_messages`（ルーム別投稿メッセージテーブル）
| カラム名 | 型・制約 | 説明 |
| :--- | :--- | :--- |
| `id` | `BIGSERIAL PRIMARY KEY` | メッセージ連番 ID（時系列順序・重複除去の基準） |
| `room_id` | `BIGINT NOT NULL REFERENCES chat_v2_rooms(id) ON DELETE CASCADE` | 投稿先ルーム ID（外部キーでルームとひも付け） |
| `user_name` | `VARCHAR(20) NOT NULL` | 投稿者の表示名（1〜20文字） |
| `comment` | `VARCHAR(200) NOT NULL` | 投稿本文（1〜200文字） |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | 投稿時刻 |

* **インデックス**: `(room_id, id DESC)` の複合インデックスを張り、ルームごとの最新 20 件取得と `id > afterId` の差分取得を高速化する。

---

### 2.2 パスワードハッシュおよびタブ単位の再入室状態管理 (`DES-CHAT-V2-005`)
* **対応 REQ**: `REQ-CHAT-V2-002`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-017`

| 管理対象 | 保存場所 | 形式・ライフサイクル |
| :--- | :--- | :--- |
| **パスワードハッシュ** | Neon (`chat_v2_rooms.password_hash`) | Node.js 標準 `crypto.randomBytes(16)` のソルトと `crypto.scryptSync(password, salt, 64)` で生成した 16 進文字列を `salt:hash` 形式で保存。照合時は `crypto.timingSafeEqual` を使用し、クライアントやログへは一切返却しない。 |
| **タブ識別子 (`tabId`)** | ブラウザ `sessionStorage` (`chat_v2_tab_id`) | タブ単位で独立する `sessionStorage` に UUID を生成・保持する（別タブ・別ウィンドウとは共有されないため「1タブ＝1席」を正確に表現できる）。 |
| **再入室情報 (`seatToken`, `roomId`)** | ブラウザ `sessionStorage` (`chat_v2_active_seat`) と Neon (`chat_v2_seats`) | 入室許可時に発行された `{ roomId, seatToken }` を `sessionStorage` に保存する。ページ再読み込みやネットワーク再接続時はこの情報を送信してサーバーの `chat_v2_seats` と照合し、明示退出またはルーム終了時に破棄する。 |

---

### 2.3 全操作における入室資格（有効席・開催中）検証設計 (`DES-CHAT-V2-006`)
* **対応 REQ**: `REQ-CHAT-V2-005`, `REQ-CHAT-V2-008`, `REQ-CHAT-V2-013`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-018`
* 入室申込以外のすべての操作（過去履歴の初回取得、差分メッセージ取得、Socket ルーム参加、メッセージ投稿、復帰リクエスト）において、サーバー側は必ず以下の **2段階資格検証** を DB 上で実行する。
  1. **ルーム開催確認**: `chat_v2_rooms` で対象 `room_id` が `status = 'active' AND expires_at > NOW()` であること（期限切れなら即座に `'closed'` へ更新し席を解放してエラー応答）。
  2. **有効席確認**: `chat_v2_seats` に `seat_token = $1 AND room_id = $2` のレコードが存在すること。
* いずれか一方でも満たさない場合、履歴データの返却・メッセージ保存・新着配信を一切行わず、エラーコード（`ROOM_CLOSED` または `UNAUTHORIZED_SEAT`）を返してクライアントを一覧画面へ誘導する。

---

## 3. 排他制御・席管理の処理順設計

### 3.1 5部屋上限を守るルーム作成の処理順 (`DES-CHAT-V2-007`)
* **対応 REQ**: `REQ-CHAT-V2-002`, `REQ-CHAT-V2-004`
* **共有状態**: Neon の `chat_v2_rooms` テーブルおよびトランザクション単位のアドバイザリロック（`pg_advisory_xact_lock(hashtext('chat_v2_rooms_create'))`）。
* **処理順（4部屋状態からの同時作成2件でも5部屋を超えない手順）**:
  1. **[入力検証]** `chatV2Validator` でルーム名（1〜30文字・空白のみ不可）、パスワード（4〜50文字・空白のみ不可）、維持時間（1〜60の整数）を検証する。
  2. **[ハッシュ化]** `chatV2RoomService` でパスワードをソルト付きハッシュへ変換する（平文はここで破棄）。
  3. **[トランザクション開始・直列化]** `chatV2RoomModel` で `BEGIN` を実行し、`pg_advisory_xact_lock(hashtext('chat_v2_rooms_create'))` を取得して後続の同時作成リクエストを待機させる。
  4. **[期限切れ回収]** `UPDATE chat_v2_rooms SET status = 'closed' WHERE status = 'active' AND expires_at <= NOW()` を実行し、満了済みルームの枠を空ける。
  5. **[開催中部屋数カウント]** `SELECT COUNT(*) FROM chat_v2_rooms WHERE status = 'active' AND expires_at > NOW()` を実行する（参加者 0 人の部屋も含めてカウント）。件数が **5 以上** なら `ROLLBACK` し、`ROOM_LIMIT_EXCEEDED` を返す。
  6. **[開催中同名チェック]** 開催中ルーム内に同一 `name` が存在すれば `ROLLBACK` し、`DUPLICATE_ROOM_NAME` を返す。
  7. **[保存・確定]** `INSERT INTO chat_v2_rooms` で `expires_at = NOW() + (duration_minutes || ' minutes')::INTERVAL` を確定保存し、`COMMIT`（同時にアドバイザリロック解放）して作成したルーム情報を返す。

---

### 3.2 各ルーム5席上限を守る入室・切断保持・再接続・解放の処理順 (`DES-CHAT-V2-008`)
* **対応 REQ**: `REQ-CHAT-V2-005`, `REQ-CHAT-V2-006`, `REQ-CHAT-V2-010`, `REQ-CHAT-V2-011`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-017`
* **共有状態**: Neon の `chat_v2_rooms`、`chat_v2_seats` およびルーム単位のアドバイザリロック（`pg_advisory_xact_lock(hashtext('chat_v2_seat_' || roomId))`）。

#### ① 新規入室（パスワード照合〜席確保）の処理順
1. **[試行制限・入力検証]** 当該ルームに対するパスワード連続失敗回数ロック（5回失敗で30秒ロック）中でないか確認し、パスワード未入力を弾く。
2. **[開催確認とパスワード照合]** 対象ルームを取得し、`status = 'active' AND expires_at > NOW()` であることを確認したうえで `password_hash` を照合する。不一致なら失敗回数を加算して拒否する。
3. **[1タブ1ルーム制御]** リクエスト元タブが別のルームの `seatToken` を送信してきた場合、先に旧ルームの席を解放する。
4. **[トランザクション開始・ルーム単位直列化]** `BEGIN` 後に `pg_advisory_xact_lock(hashtext('chat_v2_seat_' || roomId))` を取得し、同一ルームへの同時入室を直列化する。
5. **[ルーム終了再確認]** ロック取得後に再度ルームの `status = 'active' AND expires_at > NOW()` を確認する（ロック待機中に時間満了・講師終了された場合を防止）。終了済みなら対象ルームの残席を削除して `ROLLBACK` する。
6. **[同一タブ重複着席防止]** 同一 `tab_id` がすでに当該ルームの `chat_v2_seats` に存在する場合は、新規発行せず既存の `seat_token` を更新して再利用する（二重カウント防止）。
7. **[5席上限チェック]** `SELECT COUNT(*) FROM chat_v2_seats WHERE room_id = $1` を実行する。件数が **5 以上** なら `ROLLBACK` し、`ROOM_FULL`（満席）を返す。
8. **[席発行・確定]** 新規 `seat_token` を生成して `INSERT INTO chat_v2_seats` を実行し、`COMMIT` して `seatToken` を返す。

#### ② 切断・再接続・明示退出・ルーム終了時のライフサイクル処理順
* **通信切断・タブ閉鎖時**: Socket の `disconnect` イベント発生時、サーバーは Socket ルームからの離脱のみ行い、**`chat_v2_seats` のレコードは削除しない**。クライアント側は切断バナーを表示し投稿入力を無効化する。
* **再接続・リロード復帰時 (`v2:resume`)**: クライアントは `sessionStorage` の `{ roomId, seatToken, tabId }` を送信する。サーバーはトランザクション内でルームが開催中かつ `chat_v2_seats` に一致するレコードがあることを確認し、`last_seen_at = NOW()` を更新して**同じ席を再利用**する（席数は増えない）。ルームがすでに終了していれば復帰を拒否し、クライアントの `sessionStorage` を消去する。
* **明示退出時 (`v2:leave` / `POST /leave`)**: 対象 `seat_token` を `chat_v2_seats` から `DELETE` し、即座に空席を 1 つ戻す。
* **ルーム終了時（時間満了または講師手動終了）**: トランザクション内で `chat_v2_rooms` の `status` を `'closed'` に更新すると同時に、`DELETE FROM chat_v2_seats WHERE room_id = $1` で残存する全席を一括解放する。

---

## 4. Vercel・複数インスタンス構成と障害時の設計

### 4.1 Neon + Socket.IO / Redis Adapter 候補検討と Vercel 起動設計 (`DES-CHAT-V2-009`)
* **対応 REQ**: `REQ-CHAT-V2-019`
* **複数インスタンス構成の比較検討**:
  * **候補 A（Adopted：Neon 真実源 ＋ Socket.IO ＋ `@socket.io/redis-adapter` オプション併用 ＋ `afterId` 差分同期フォールバック）**:
    * すべての状態（開催中ルーム数・終了時刻・着席状況・投稿履歴）を Neon に集約することで、どの実行インスタンスがリクエストを受けても 5 部屋・5 席の上限と再入室復帰が破綻しない。
    * リアルタイム配信は、環境変数 `REDIS_URL`（Upstash Redis 等）が設定されている場合は `@socket.io/redis-adapter` を有効化してインスタンス間を即時プッシュ連携する。加えて、`REDIS_URL` が未設定の検証環境や WebSocket 断絶時でも別インスタンスの投稿が確実に届くよう、入室中タブから一定間隔（例：2〜3 秒ごと）で `GET /api/chat/v2/rooms/:roomId/messages?afterId=<最新ID>` を取得する**差分同期フォールバック**を組み合わせる。
  * **候補 B（Redis Adapter のみ依存）**: Redis 未契約の環境ではインスタンス間の Socket 配信が分断されるため、単体採用は見送る。
* **Vercel 上の起動方法・WebSocket・トランスポート設計**:
  * **リポジトリ確認状況**: `vercel.json` の有無および Vercel プロジェクト側のビルド・関数タイムアウト設定は現時点で**要確認**。
  * **起動・ルーティング構成**: Express アプリケーションをサーバーレス関数（またはカスタムサーバー構成）として公開する。
  * **トランスポート設計**: 既存の `chatSocket.ts` では `transports: ['websocket']` のみが指定されているが、Vercel のプロキシやネットワーク環境によっては初回 WebSocket ハンドシェイクが制限される場合があるため、V2 クライアント・サーバー間では **`transports: ['polling', 'websocket']`**（HTTP ロングポーリングからのアップグレード許可）を採用する方針とする（V1 の挙動は変更しない）。
* **Vercel プレビューでの検証方法**:
  1. Git の作業ブランチをプッシュし、Vercel の Preview デプロイ URL を発行する。
  2. Preview 環境の環境変数に検証用 Neon の `DATABASE_URL` および `CHAT_V2_ADMIN_KEY`（および用意できる場合は `REDIS_URL`）を設定する。
  3. 異なる 2 つのブラウザ（およびシークレットウィンドウ）から Preview URL にアクセスし、ルーム作成・同時上限競合・別タブ間での新着到達・オフライン切替からの再入室・時間満了後の枠解放を検証する。

---

### 4.2 共有サービス（DB / Redis）障害時の画面表示と処理 (`DES-CHAT-V2-010`)
* **対応 REQ**: `REQ-CHAT-V2-003`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-019`

| 障害発生箇所 | サーバー側の処理 | 画面表示とクライアント側の処理 |
| :--- | :--- | :--- |
| **Neon (DB) 接続・保存失敗** | 例外を捕捉してトランザクションを `ROLLBACK` し、HTTP `503` / `500` または Socket ACK `{ ok: false, code: 'DB_ERROR', message }` を返す（スタックトレースや接続文字列は隠蔽）。 | エラーバナーに「データベースへの保存／取得に失敗しました。入力内容は保持されていますので時間をおいて再試行してください。」と表示し、**フォームの入力文字列（ルーム名・コメント等）をクリアせず保持**する。 |
| **Redis Adapter 障害（使用時）** | Redis 接続エラーをログ記録し、単一インスタンス内の Socket 配信は継続する。 | クライアント側の `afterId` 差分同期ポーリングが自動的に新着メッセージを補完するため、利用者は会話を継続できる。 |
| **Socket.IO 通信断** | DB 上の `chat_v2_seats` レコードは削除せず保持する。 | ヘッダーの接続バッジを「切断中（再接続待機）」に切り替え、**送信ボタンを無効化**する。再接続完了時に自動で `v2:resume` を実行して復帰する。 |

---

## 5. 会話履歴・新着配信・重複除去の設計

### 5.1 保存→配信順序、最新20件表示、重複除去、ルーム移動時切替 (`DES-CHAT-V2-011`)
* **対応 REQ**: `REQ-CHAT-V2-013`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-015`, `REQ-CHAT-V2-017`

1. **保存してから配信する順序**:
   * クライアントから `v2:post` を受信 → サーバーで入力検証と入室資格（有効席＋開催中ルーム）を確認 → **`INSERT INTO chat_v2_messages ... RETURNING id, ...` で Neon への永続化が完了した直後**に、`nsp.to('room:' + roomId).emit('v2:message', savedMessage)` で配信し、送信元へ完了 ACK を返す。DB 保存前に配信することは一切しない。
2. **最新 20 件の表示順**:
   * 入室（`v2:join`）および再接続復帰（`v2:resume`）時に、`SELECT * FROM (SELECT ... FROM chat_v2_messages WHERE room_id = $1 ORDER BY id DESC LIMIT 20) sub ORDER BY id ASC` を実行し、**直近最大 20 件を古い順（昇順）**で返却して履歴エリアへ描画する。
3. **履歴と新着の分離および重複除去（冪等描画）**:
   * クライアント側（`chat_v2_room.js`）は描画済みメッセージ ID の集合（`renderedMessageIds: Set<number>`）と、取得済み最大 ID（`lastMessageId: number`）をメモリ上に保持する。
   * 初回入室時は履歴 20 件を「過去履歴リスト」に描画した直下に**「── ここから新着メッセージ ──」の区切り線**を配置し、それ以降に到着したメッセージは「新着リスト」へ追加する。
   * 再接続復帰時の履歴再読込・Socket リアルタイム受信・差分同期ポーリングのいずれの経路でメッセージが届いた場合も、描画前に `renderedMessageIds.has(msg.id)` を検査し、**登録済みの ID はスキップ**することで重複表示を完全に防ぐ。
4. **ルーム移動時の古い履歴・イベントの扱い**:
   * 別のルームへ移動する際は、必ず一覧画面へ戻る導線を通り、旧ルームの明示退出（DB 席削除・`sessionStorage` クリア・Socket ルーム離脱）を完了させる。
   * 新しいルーム画面へ遷移した時点でクライアント側の `renderedMessageIds`・履歴 DOM・新着 DOM はすべて初期化され、さらに受信イベントハンドラ内でも `msg.roomId === currentRoomId` を検証することで、旧ルームの遅延イベントが混入するのを防ぐ。

---

## 6. セキュリティ・秘密情報管理設計

### 6.1 パスワード試行制限、画面エスケープ、秘密情報の扱い (`DES-CHAT-V2-012`)
* **対応 REQ**: `REQ-CHAT-V2-001`, `REQ-CHAT-V2-002`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-008`

| 項目 | 設計仕様 |
| :--- | :--- |
| **パスワード試行制限** | サーバーメモリまたはセッション単位で `(roomId, clientIp または tabId)` ごとの連続失敗回数を記録する。同一ルームに対して **5 回連続**でパスワードが不一致となった場合、**30 秒間**その対象からの入室申込を拒否し、残り待機秒数を案内する（認証成功時にカウントをリセット）。 |
| **画面のエスケープ（XSS 対策）** | EJS テンプレート出力時はすべてエスケープ出力タグ（`<%= ... %>`）を使用し、非エスケープ出力（`<%- ... %>`）は使用しない。ブラウザ側 JavaScript で動的描画するルーム名・ユーザー名・コメント本文はすべて `document.createElement` と `element.textContent` を用いて DOM 構築し、`innerHTML` への文字列連結は禁止する。 |
| **秘密情報の扱い（パスワード・鍵）** | 1. ルームパスワードは作成・入室ともに HTTP `POST` ボディまたは Socket ペイロードでのみ送信し、URL パスやクエリ文字列には絶対に含めない。<br>2. DB には `scryptSync` によるハッシュ値のみを保存し、一覧 API や部屋詳細 API のレスポンス型から `password` / `passwordHash` フィールドを除外する。<br>3. エラーログ・アクセスログにリクエストボディの `password` や環境変数 `DATABASE_URL`、`CHAT_V2_ADMIN_KEY` を出力しない。 |

---

## 7. ファイル分割設計と処理フロー追跡 (`DES-CHAT-V2-013`)

* **対応 REQ**: `REQ-CHAT-V2-021`（`WISH-CHAT-V2-009`）

### 7.1 分割理由と各ファイルの責務・参照関係

1. **なぜ分割するか（分割理由）**:
   * **SQL と業務ロジックの分離（Model と Service）**: 5 部屋上限・5 席上限のトランザクション排他制御 SQL と、パスワードハッシュ照合・試行制限・状態遷移判定を分離することで、DB スキーマ変更時の影響範囲を Model に閉じ込め、業務ルールの見通しとテスト性を高める。
   * **通信入口と業務処理の分離（Router / Socket と Service）**: HTTP リクエストと Socket.IO イベントという 2 つの入口から同じ業務ルール（席検証・開催確認・投稿保存）を呼び出せるようにし、仕様の二重実装を防ぐ。
   * **ブラウザ側 JavaScript の画面・通信責務分離（3 ファイル分割）**: 「一覧・作成画面の操作（`chat_v2_lobby.js`）」「Socket 通信と再接続制御（`chat_v2_socket_client.js`）」「ルーム内 DOM 描画と重複除去（`chat_v2_room.js`）」に分けることで、通信断復帰の複雑さと画面描画処理を独立して保守できるようにする。

2. **ファイル一覧（計 8 つの TS/JS モジュール）と参照関係図**:

```text
[ブラウザ側 EJS]
  ├── views/chat_v2/lobby.ejs ──> public/js/chat_v2_lobby.js ──(HTTP fetch)──┐
  └── views/chat_v2/room.ejs  ──> public/js/chat_v2_room.js                   │
                                        │                                     │
                                        ▼                                     ▼
                          public/js/chat_v2_socket_client.js ──(Socket/HTTP)─┤
                                                                              │
[サーバー側入口 (src/apps/chat_v2/)]                                           ▼
  ├── chatV2Router.ts（HTTP API / 画面描画） ◄────────────────────────────────┤
  └── chatV2Socket.ts（Socket.IO /chat-v2）  ◄────────────────────────────────┘
        │                 │
        ▼                 ▼
[Service 層（業務処理・認証・状態遷移）]
  ├── chatV2RoomService.ts（ルーム作成・一覧・パスワード照合・試行制限・手動終了）
  └── chatV2ChatService.ts（入室席確保・再接続復帰・投稿保存検証・明示退出）
        │                 │                 │
        ▼                 ▼                 ▼
[共通検証]          [Model 層（Neon SQL・トランザクション排他制御）]
  chatV2Validator.ts  ├── chatV2RoomModel.ts    ──> db.ts (Neon)
                      ├── chatV2SeatModel.ts    ──> db.ts (Neon)
                      └── chatV2MessageModel.ts ──> db.ts (Neon)
```

---

### 7.2 主要 4 処理の入口から終了までのトレース

#### ① ルーム作成フロー
1. **[ブラウザ]`chat_v2_lobby.js`**: 作成フォーム送信を検知し、クライアント事前検証のうえ `POST /api/chat/v2/rooms` へ送信。
2. **[入口]`chatV2Router.ts`**: リクエストボディを受け取り `chatV2RoomService.createChatV2Room()` を呼び出す。
3. **[Service]`chatV2RoomService.ts`**: `chatV2Validator` で入力検証後、パスワードをハッシュ化し `chatV2RoomModel.insertRoomWithLimit()` を呼び出す。
4. **[Model]`chatV2RoomModel.ts`**: トランザクション＋排他ロック内で期限切れルームのクローズ、開催中 5 部屋上限・同名チェックを行い、`chat_v2_rooms` へ `INSERT` して確定結果を返却。
5. **[ブラウザ]`chat_v2_lobby.js`**: `201 Created` を受けてフォームをリセットし、一覧を再取得して画面を更新。

#### ② 入室フロー
1. **[ブラウザ]`chat_v2_lobby.js`**: パスワード入力ダイアログから `POST /api/chat/v2/rooms/:roomId/join` へ `{ password, tabId }` を送信。
2. **[入口]`chatV2Router.ts`**: `chatV2ChatService.joinRoom()` を呼び出す。
3. **[Service]`chatV2ChatService.ts`**: `chatV2RoomService` で試行ロック確認・開催確認・パスワードハッシュ照合を行い、一致すれば `chatV2SeatModel.acquireSeat()` を呼び出す。
4. **[Model]`chatV2SeatModel.ts`**: ルーム単位排他ロック内で開催再確認・5 席上限チェックを行い、`chat_v2_seats` へ新規 `seat_token` を登録。
5. **[ブラウザ]`chat_v2_lobby.js` → `chat_v2_room.js`**: 返却された `{ roomId, seatToken }` を `sessionStorage` に保存して `/chat/v2/rooms/:roomId` へ遷移し、`chat_v2_socket_client.js` 経由で `v2:join` を送信して最新履歴 20 件を受信・描画。

#### ③ メッセージ投稿フロー
1. **[ブラウザ]`chat_v2_room.js`**: 投稿フォーム送信時に `chat_v2_socket_client.js` の `postMessage()` を呼び出し、`v2:post`（`{ roomId, seatToken, userName, comment }`）を送信。
2. **[入口]`chatV2Socket.ts`**: `v2:post` を受信し `chatV2ChatService.postMessage()` を呼び出す。
3. **[Service]`chatV2ChatService.ts`**: `chatV2Validator` で文字数・空白検証を行い、`chatV2RoomModel` と `chatV2SeatModel` で開催中かつ有効席であることを検証したうえで `chatV2MessageModel.insertMessage()` を呼び出す。
4. **[Model]`chatV2MessageModel.ts`**: `chat_v2_messages` へ `INSERT ... RETURNING` を実行し、保存済みレコードを返却。
5. **[入口 → ブラウザ]`chatV2Socket.ts` → `chat_v2_room.js`**: 保存完了後に `nsp.to('room:' + roomId).emit('v2:message', saved)` で同室参加者へ配信し、各タブの `chat_v2_room.js` が ID 重複チェック後に新着エリアへ 1 件追加。

#### ④ 明示退出フロー
1. **[ブラウザ]`chat_v2_room.js`**: 「退出」ボタン押下時に `chat_v2_socket_client.js` 経由で `v2:leave`（フォールバックとして `POST /api/chat/v2/rooms/:roomId/leave`）を送信。
2. **[入口]`chatV2Socket.ts` / `chatV2Router.ts`**: `chatV2ChatService.leaveRoom(roomId, seatToken)` を呼び出す。
3. **[Service → Model]`chatV2ChatService.ts` → `chatV2SeatModel.ts`**: `DELETE FROM chat_v2_seats WHERE seat_token = $1 AND room_id = $2` を実行して席を即座に解放。
4. **[ブラウザ]`chat_v2_room.js`**: `sessionStorage` から入室情報を削除し、`/chat/v2`（一覧画面）へ遷移。