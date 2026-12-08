# リアルタイムチャット機能 実装手順書 (`docs/chat/04_implementation.md`)

本ドキュメントは、確定した要件定義書（`02_requirements.md`）および基本設計書（`03_design.md`）に基づき、既存の Express / TypeScript アプリへリアルタイムチャット機能（`/chat`）を段階的に実装・検証するための手順書である。

> **前提・不明情報の確認方法**
> 現時点で既存リポジトリの `package.json`・ファイルツリー・起動ファイル・DB接続モジュール・`vercel.json` の実物が未共有のため、本手順書では要望書・設計書の構成を基準とし、実際の名称が異なる可能性がある箇所には **「調べ方」** を併記している。各工程の冒頭で必ず手元のリポジトリを確認し、実ファイル名・スクリプト名に読み替えて進めること。

---

## 事前確認：既存プロジェクトの調べ方（全工程共通）

作業開始前に、リポジトリルートで以下を確認しておく。

```bash
# 1. package.json の scripts（起動・ビルド・型チェック名）と依存関係を確認
cat package.json

# 2. ディレクトリ構成を確認（src/apps/todo 等の配置確認）
ls -la
ls -la src src/apps views public 2>/dev/null || true

# 3. DB接続方法（DATABASE_URL / DATABASE_URL_POOLED のどちらを使っているか）を検索
grep -rn "DATABASE_URL" src/ index.ts local.ts 2>/dev/null || true

# 4. 既存サーバーの listen 箇所（二重待ち受け防止の確認）とエラーハンドラーを検索
grep -rn "\.listen(" src/ index.ts local.ts 2>/dev/null || true
grep -rn "404\|errorHandler\|err, req, res, next" src/ index.ts 2>/dev/null || true

# 5. vercel.json の有無と中身を確認
cat vercel.json 2>/dev/null || echo "vercel.json は未作成"
```

* **環境変数ルールの徹底**: `.env` の実値（接続文字列・APIキー等）は絶対にソースコード・ドキュメント・ログ・Git へ出力しないこと。参照はサーバー側（`process.env.*`）のみに限定する。

---

## 工程 A：既存動作確認・ブランチ作成・Socket.IO導入・`/chat`疎通・Vercel早期デプロイ

### 目的
既存アプリが正常に動く状態を確認したうえで作業ブランチを切り、`socket.io` を導入する。既存の起動処理とポート競合させずに HTTP サーバー＋Socket.IO を統合し、ローカルと Vercel の双方で `/chat` 表示および WebSocket 接続ログを確認する（早期デプロイで Vercel 上の WebSocket 制約を先に潰す）。

### 対応する REQ / DES
* **REQ**: `REQ-CHAT-001`, `REQ-CHAT-014`, `REQ-CHAT-015`, `REQ-CHAT-016`
* **DES**: `DES-CHAT-001`, `DES-CHAT-002`, `DES-CHAT-004`, `DES-CHAT-009`

### 変更ファイル
* `package.json` / `package-lock.json`（`socket.io` 追加）
* `index.ts`（Express へのルーター追加、`http.createServer(app)` と Socket.IO の統合、Vercel 向けエクスポート）
* `local.ts`（ローカル起動用 `server.listen(...)` に一本化）
* `src/apps/chat/chatRouter.ts`（新規：`GET /chat`）
* `src/apps/chat/chatController.ts`（新規：`renderChatPage`）
* `src/apps/chat/chatSocketService.ts`（新規：接続ログのみの最小実装）
* `views/chat/index.ejs`（新規：初期画面シェル）
* `public/chat/chatClient.js`（新規：WebSocket 限定接続の最小実装）
* `vercel.json`（存在確認・必要に応じて `maxDuration` / ルート設定を確認）

### 追加・変更する処理
1. **二重 `listen` の防止**:
   * 既存の `index.ts` に `app.listen(...)` が書かれている場合は削除または `local.ts` へ移動し、**`http.createServer(app)` を1つだけ生成してエクスポート**する。
   * ローカル起動時は `local.ts` からその `server` を `listen` するだけに統一し、Express と Socket.IO が同じポートで二重待ち受け（`EADDRINUSE`）しない構成にする。
2. **WebSocket 限定設定**:
   * サーバー・クライアント双方で `transports: ['websocket']` を指定し、HTTP long-polling を無効化する。
3. **ルーター登録順の維持**:
   * `index.ts` で既存の 404 ハンドラー・共通エラーハンドラーより**前**に `app.use('/chat', chatRouter)` を登録する。
4. **Vercel 公式設定の確認**:
   * Vercel ダッシュボード（Project Settings → Functions）で **Fluid compute** が有効であること、利用プランに応じた `maxDuration` 上限を最新公式ドキュメント（Vercel: WebSocket connections on Vercel Functions / Fluid compute）で確認する。

#### 最小コード例

`index.ts`（HTTP サーバーと Socket.IO の統合・二重 listen 防止）:
```ts
import http from 'http';
import express from 'express';
import { Server } from 'socket.io';
import { chatPageRouter } from './src/apps/chat/chatRouter';
import { attachChatSocket } from './src/apps/chat/chatSocketService';

const app = express();
// ...既存のミドルウェア、静的配信、TOP/TODO/AIルーター...

// 既存404・エラーハンドラーより前に登録
app.use('/chat', chatPageRouter);

// ...既存の404ハンドラー・共通エラーハンドラー...

const server = http.createServer(app);
const io = new Server(server, {
  path: '/socket.io',
  transports: ['websocket'],
  allowUpgrades: false,
});
attachChatSocket(io);

export { app, server, io };
export default server; // ※Vercel の最新公式ガイドに合わせて実行対象エクスポートを確認
```

`local.ts`（ローカル起動専用）:
```ts
import 'dotenv/config';
import { server } from './index';

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  console.log(`[local] server listening on http://localhost:${port}`);
});
```

`src/apps/chat/chatSocketService.ts`（最小接続ログ）:
```ts
import type { Server } from 'socket.io';

export function attachChatSocket(io: Server): void {
  io.on('connection', (socket) => {
    console.log(`[chat] connected: socketId=${socket.id}`);
    socket.on('disconnect', (reason) => {
      console.log(`[chat] disconnected: socketId=${socket.id}, reason=${reason}`);
    });
  });
}
```

`views/chat/index.ejs`（最小シェル・`<%= ... %>` 使用）:
```ejs
<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <title><%= title %></title>
</head>
<body>
  <h1><%= title %></h1>
  <p id="chat-status">接続中...</p>
  <script src="/socket.io/socket.io.js"></script>
  <script src="/chat/chatClient.js"></script>
</body>
</html>
```

`public/chat/chatClient.js`（WebSocket 限定・`textContent` 使用）:
```js
(() => {
  const statusEl = document.getElementById('chat-status');
  const socket = io({
    path: '/socket.io',
    transports: ['websocket'],
    reconnection: true,
  });

  socket.on('connect', () => {
    statusEl.textContent = 'WebSocket 接続成功';
  });

  socket.on('connect_error', () => {
    statusEl.textContent = 'WebSocket に接続できません。ネットワークを確認してください。';
  });
})();
```

### コマンドと実行場所
実行場所: プロジェクトルート

```bash
# 1. 既存アプリの動作確認（package.json の dev/start スクリプト名を確認して実行）
npm run dev

# 2. 作業ブランチ作成
git checkout -b feat/realtime-chat

# 3. socket.io のインストール
npm install socket.io

# 4. 型チェック・ビルド確認（package.json のスクリプト名に合わせる）
npm run build

# 5. ローカル起動確認
npm run dev

# 6. 早期デプロイ（Git push 連携または Vercel CLI）
npx vercel --prod
# ログ確認（別ターミナル）
npx vercel logs <デプロイ先URL>
```

### 確認操作と期待結果
1. ローカルで `GET /`, `GET /todo`, `GET /ai`（既存ルート）にアクセスし、変更前と同様に動作すること。
2. ローカルで `http://localhost:3000/chat` を開き、画面に「WebSocket 接続成功」、サーバーログに `[chat] connected: socketId=...` が出ること。ブラウザ開発者ツール（Network → WS）で `transport=websocket` のみ使われ、`transport=polling` が発生しないこと。
3. Vercel 早期デプロイ先 URL の `/chat` でも同様に WebSocket 接続が確立し、Vercel Runtime Logs に接続ログが出ること。

### つまずいたときの切り分け
* **`Error: listen EADDRINUSE`**: 既存の `index.ts` 側に `app.listen(...)` が残っている。`grep -rn "\.listen("` で呼び出し箇所を1箇所（`local.ts` のみ）に絞る。
* **`/socket.io/socket.io.js` が 404**: Express の `app` だけをエクスポートしており、`http.createServer(app)` にアタッチした `server` が使われていない。または `vercel.json` のリライトが `/socket.io/*` を関数に流していない。
* **Vercel で WebSocket が接続失敗**: Vercel プロジェクト設定で Fluid compute が有効か、最新公式ドキュメントの Node.js サーバーエクスポート形式（`export default server` 等）と一致しているか確認する。

---

## 工程 B：検証用 Neon への SQL 適用・Model での投稿保存と最新20件取得

### 目的
検証用 Neon DB にチャット用テーブル（`chat_messages` / `chat_seats`）を作成し、既存の DB 接続モジュールを再利用して、パラメータ化 SQL による投稿保存と「最新20件を古い順」に取得する Model を実装・確認する。

### 対応する REQ / DES
* **REQ**: `REQ-CHAT-003`, `REQ-CHAT-004`, `REQ-CHAT-005`, `REQ-CHAT-013`
* **DES**: `DES-CHAT-001`, `DES-CHAT-005`

### 変更ファイル
* `sql/chat/040_create_chat_messages.sql`（新規）
* `sql/chat/041_create_chat_seats.sql`（新規）
* `src/apps/chat/chatMessageModel.ts`（新規）

### 追加・変更する処理
1. **既存 DB 接続の確認と再利用**:
   * 事前確認の `grep -rn "DATABASE_URL"` で特定した既存 DB 接続ファイル（例: `src/db/pool.ts` 等、`DATABASE_URL` または `DATABASE_URL_POOLED` を使用しているモジュール）をそのまま `import` して使用する。新規に `new Pool()` を乱立させない。
2. **SQL 定義の作成と検証用 Neon への適用**:
   * `chat_messages`（`id BIGSERIAL PRIMARY KEY`, `room_id`, `user_name`, `comment`, `created_at`）とインデックス `(room_id, id DESC)` を作成。
   * `chat_seats`（`seat_token`, `room_id`, `client_id`, `socket_id`, `expires_at`, `created_at`, `updated_at`）とユニーク制約 `(room_id, client_id)`・インデックスを作成。
3. **パラメータ化クエリ**:
   * `insertMessage(roomId, userName, comment)`: `$1, $2, $3` で INSERT し `RETURNING` で保存済みレコード（`id`, `created_at` 含む）を返す。
   * `getLatestMessages(roomId, limit = 20)`: 内側 `ORDER BY id DESC LIMIT $2` → 外側 `ORDER BY id ASC` で最新20件を時系列昇順に返す。

#### 最小コード例

`sql/chat/040_create_chat_messages.sql`:
```sql
CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  room_id VARCHAR(64) NOT NULL,
  user_name VARCHAR(50) NOT NULL,
  comment TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_room_id_id
  ON chat_messages (room_id, id DESC);
```

`sql/chat/041_create_chat_seats.sql`:
```sql
CREATE TABLE IF NOT EXISTS chat_seats (
  seat_token VARCHAR(64) PRIMARY KEY,
  room_id VARCHAR(64) NOT NULL,
  client_id VARCHAR(64) NOT NULL,
  socket_id VARCHAR(64),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_chat_seats_room_client UNIQUE (room_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_seats_room_expires
  ON chat_seats (room_id, expires_at);
```

`src/apps/chat/chatMessageModel.ts`（最小例・既存 `pool` をインポート）:
```ts
// ※既存の DB 接続モジュールパスに合わせて import を書き換えること
import { pool } from '../../db';

export interface ChatMessage {
  id: number;
  roomId: string;
  userName: string;
  comment: string;
  createdAt: string;
}

export async function insertMessage(
  roomId: string,
  userName: string,
  comment: string
): Promise<ChatMessage> {
  const sql = `
    INSERT INTO chat_messages (room_id, user_name, comment)
    VALUES ($1, $2, $3)
    RETURNING id, room_id AS "roomId", user_name AS "userName", comment, created_at AS "createdAt"
  `;
  const { rows } = await pool.query(sql, [roomId, userName, comment]);
  return { ...rows[0], id: Number(rows[0].id) };
}

export async function getLatestMessages(roomId: string, limit = 20): Promise<ChatMessage[]> {
  const sql = `
    SELECT id, room_id AS "roomId", user_name AS "userName", comment, created_at AS "createdAt"
    FROM (
      SELECT id, room_id, user_name, comment, created_at
      FROM chat_messages
      WHERE room_id = $1
      ORDER BY id DESC
      LIMIT $2
    ) AS recent
    ORDER BY id ASC
  `;
  const { rows } = await pool.query(sql, [roomId, limit]);
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}
```

### コマンドと実行場所
実行場所: プロジェクトルート（または Neon コンソールの SQL Editor）

```bash
# 既存の SQL 適用スクリプトがあるか確認
ls -la sql/ scripts/ 2>/dev/null || true

# psql を使う場合（環境変数名は既存の .env に合わせる。実値は表示しない）
set -a && source .env && set +a
psql "$DATABASE_URL" -f sql/chat/040_create_chat_messages.sql
psql "$DATABASE_URL" -f sql/chat/041_create_chat_seats.sql

# テーブル作成確認
psql "$DATABASE_URL" -c "\dt chat_*"
```

### 確認操作と期待結果
1. `\dt chat_*` で `chat_messages` と `chat_seats` が作成されていること。
2. 簡易確認スクリプト（または工程 C のテスト）で 25 件 INSERT した際、`getLatestMessages('default', 20)` が **ID 6〜25 の20件を古い順（昇順）** で返すこと。

### つまずいたときの切り分け
* **`SSL/TLS required` 等の接続エラー**: Neon は SSL 必須。既存の DB 接続モジュールを再利用していれば解消する。`psql` 実行時は接続文字列に `sslmode=require` が含まれているか `.env` 側（手元のみ）で確認する。
* **`id` が文字列で返る**: `pg` ドライバは `BIGINT` (`BIGSERIAL`) をデフォルトで `string` として返すため、`Number(row.id)` で数値化して比較・ソート時のズレを防ぐ。

---

## 工程 C：投稿フォーム・サーバー検証・DB保存後の同一ルーム配信・2タブ確認

### 目的
ユーザー名・コメントの入力フォームと安全な描画（`textContent`）を実装し、サーバー側で型・前後空白・文字数を検証 → DB 保存 → **保存成功後のみ同一ルームへ配信**する一連の流れを2タブで確認する。

### 対応する REQ / DES
* **REQ**: `REQ-CHAT-001`, `REQ-CHAT-002`, `REQ-CHAT-003`, `REQ-CHAT-005`, `REQ-CHAT-011`, `REQ-CHAT-013`
* **DES**: `DES-CHAT-001`, `DES-CHAT-004`, `DES-CHAT-006`, `DES-CHAT-008`

### 変更ファイル
* `src/apps/chat/chatValidator.ts`（新規）
* `src/apps/chat/chatService.ts`（新規）
* `src/apps/chat/chatSocketService.ts`（更新：`chat:post` と `chat:message` 配信を追加）
* `views/chat/index.ejs`（更新：入力フォーム・メッセージ一覧・エラー表示領域を追加）
* `public/chat/chatView.js`（新規：`textContent` 描画と投稿ID重複排除）
* `public/chat/chatClient.js`（更新：フォーム送信と受信イベント連携）

### 追加・変更する処理
1. **入力検証（`chatValidator.ts`）**:
   * `typeof === 'string'` チェック → 前後の半角・全角空白をトリム → 0文字拒否 → コードポイント数で上限チェック（例: ユーザー名 20文字、コメント 200文字 ※確定値に合わせる）。
2. **DB 保存後の配信**:
   * `insertMessage` が成功して確定レコードを受け取ってから `io.to(roomId).emit('chat:message', saved)` を実行する。DB 保存で例外が出た場合は配信せず、ack でエラーを返す。
3. **XSS 対策と重複排除（`chatView.js`）**:
   * `Map<number, Message>` で表示済み ID を管理し、同一 ID は二重描画しない。
   * DOM 生成時は必ず `document.createElement` + `el.textContent = ...` を使い、`innerHTML` は一切使わない。

#### 最小コード例

`src/apps/chat/chatValidator.ts`:
```ts
const MAX_USER_NAME = 20; // ※要件確定値に合わせる
const MAX_COMMENT = 200;  // ※要件確定値に合わせる

function trimSpaces(value: string): string {
  return value.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
}

export function validatePostInput(payload: unknown):
  | { ok: true; userName: string; comment: string }
  | { ok: false; message: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, message: '入力形式が不正です。' };
  }
  const { userName, comment } = payload as Record<string, unknown>;
  if (typeof userName !== 'string' || typeof comment !== 'string') {
    return { ok: false, message: 'ユーザー名とコメントは文字列で入力してください。' };
  }
  const trimmedName = trimSpaces(userName);
  const trimmedComment = trimSpaces(comment);
  if (!trimmedName || !trimmedComment) {
    return { ok: false, message: 'ユーザー名とコメントは空白のみで送信できません。' };
  }
  if (Array.from(trimmedName).length > MAX_USER_NAME) {
    return { ok: false, message: `ユーザー名は${MAX_USER_NAME}文字以内で入力してください。` };
  }
  if (Array.from(trimmedComment).length > MAX_COMMENT) {
    return { ok: false, message: `コメントは${MAX_COMMENT}文字以内で入力してください。` };
  }
  return { ok: true, userName: trimmedName, comment: trimmedComment };
}
```

`public/chat/chatView.js`（`textContent`・ID 重複排除の最小例）:
```js
window.ChatView = (() => {
  const messageMap = new Map();

  function renderMessages(listEl, messages) {
    for (const msg of messages) {
      messageMap.set(Number(msg.id), msg);
    }
    const sorted = Array.from(messageMap.values()).sort((a, b) => a.id - b.id);
    listEl.textContent = '';
    for (const m of sorted) {
      const li = document.createElement('li');
      const meta = document.createElement('strong');
      meta.textContent = `${m.userName} (${new Date(m.createdAt).toLocaleTimeString()}): `;
      const body = document.createElement('span');
      body.textContent = m.comment; // XSS対策: textContent のみ使用
      li.appendChild(meta);
      li.appendChild(body);
      listEl.appendChild(li);
    }
  }

  function getLastMessageId() {
    let maxId = 0;
    for (const id of messageMap.keys()) {
      if (id > maxId) maxId = id;
    }
    return maxId;
  }

  return { renderMessages, getLastMessageId };
})();
```

### コマンドと実行場所
実行場所: プロジェクトルート

```bash
npm run build
npm run dev
```

### 確認操作と期待結果
1. ブラウザで2つのタブを開き、両方で `/chat` にアクセスする。
2. タブ1からユーザー名「Alice」、コメント「こんにちは」を送信 → 両タブにリアルタイム表示され、タブ1のコメント欄がクリアされること。
3. 空白のみ（`"   "` / `"  "`）や文字数超過を送信 → エラーメッセージが表示され、DB にも保存されず他タブにも配信されないこと。
4. `<script>alert(1)</script>` を送信 → アラートが発火せず、文字列そのまま表示されること。

### つまずいたときの切り分け
* **送信しても相手タブに出ない**: `socket.join(roomId)` が完了していない、または `io.to(roomId).emit(...)` の `roomId` が一致していない。サーバーログで `socket.rooms` を確認する。
* **DB に保存失敗したのに画面に出てしまった**: クライアントが送信時に楽観描画しているか、`insertMessage` の `await` より前に `emit` している。必ず `await insertMessage(...)` 成功後に配信する。

---

## 工程 D：5人制限・切断時の席解放・再入室と履歴同期・画面への例外表示

### 目的
共有テーブル（`chat_seats`）による原子的5人定員管理、6人目の入室・履歴・配信・投稿の完全制限、正常切断時の席解放＋TTL 回収、切断復帰時の自動再入室・最新20件復元（履歴取得中の新着統合含む）、および全エラーの画面表示を実装する。

### 対応する REQ / DES
* **REQ**: `REQ-CHAT-004`, `REQ-CHAT-007`, `REQ-CHAT-008`, `REQ-CHAT-009`, `REQ-CHAT-010`, `REQ-CHAT-012`, `REQ-CHAT-015`
* **DES**: `DES-CHAT-003`, `DES-CHAT-004`, `DES-CHAT-006`, `DES-CHAT-007`, `DES-CHAT-008`

### 変更ファイル
* `src/apps/chat/chatSeatModel.ts`（新規：原子的席確保・更新・解放・有効確認）
* `src/apps/chat/chatService.ts`（更新：入室・履歴取得・投稿の参加資格チェック統合）
* `src/apps/chat/chatController.ts`（更新：`GET /api/chat/messages` と `X-Chat-Seat-Token` 検証、`next(err)` 連携）
* `src/apps/chat/chatRouter.ts`（更新：`/api/chat/messages` マウント）
* `src/apps/chat/chatSocketService.ts`（更新：`chat:join`, `chat:heartbeat`, `chat:post`, `disconnect` の `try/catch` 捕捉）
* `public/chat/chatClient.js`（更新：リスナー1回登録、再接続時投稿停止、ハートビート、満席・エラー表示）

### 追加・変更する処理
1. **原子的定員管理（`chatSeatModel.ts`）**:
   * `pg_advisory_xact_lock(hashtext($1))` でルーム単位ロック → 期限切れ席（`expires_at <= NOW()`）を削除 → 同一 `client_id` があれば更新、なければ有効席数 `< 5` を確認して INSERT（TTL = 45秒）。
2. **フェイルクローズ**:
   * `chat_seats` の照合で DB エラーが発生した場合は `SERVICE_UNAVAILABLE` を返し、入室・履歴取得・投稿を一切許可しない。
3. **履歴取得 API の参加資格検証**:
   * `GET /api/chat/messages` は `X-Chat-Seat-Token` を受け取り、`chat_seats` で有効な席が存在する場合のみ最新20件を返す。存在しない場合は `403`。
4. **リスナー増殖防止と再接続制御（`chatClient.js`）**:
   * `socket.on(...)` は初期化時に1回だけ登録する。
   * `disconnect` 時は即座にフォームを無効化し、ハートビートタイマーを `clearInterval`。
   * 再接続で `connect` が再発火したら `chat:join` → 許可後に履歴取得（取得中に届いた `chat:message` も `ChatView.renderMessages` の `Map` で ID 統合）→ フォーム再有効化。

#### 最小コード例

`src/apps/chat/chatSeatModel.ts`（原子的席確保の核心部）:
```ts
import crypto from 'crypto';
import { pool } from '../../db'; // ※既存 DB 接続モジュールに合わせる

const MAX_SEATS = 5;
const SEAT_TTL_SECONDS = 45;

export async function acquireSeat(roomId: string, clientId: string, socketId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [roomId]);
    await client.query('DELETE FROM chat_seats WHERE room_id = $1 AND expires_at <= NOW()', [roomId]);

    const existing = await client.query(
      'SELECT seat_token FROM chat_seats WHERE room_id = $1 AND client_id = $2',
      [roomId, clientId]
    );
    const seatToken = existing.rows[0]?.seat_token ?? crypto.randomUUID();

    if (existing.rows.length === 0) {
      const countRes = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM chat_seats WHERE room_id = $1 AND expires_at > NOW()',
        [roomId]
      );
      if (countRes.rows[0].cnt >= MAX_SEATS) {
        await client.query('COMMIT');
        return { ok: false as const, code: 'ROOM_FULL' as const };
      }
      await client.query(
        `INSERT INTO chat_seats (seat_token, room_id, client_id, socket_id, expires_at)
         VALUES ($1, $2, $3, $4, NOW() + ($5 * INTERVAL '1 second'))`,
        [seatToken, roomId, clientId, socketId, SEAT_TTL_SECONDS]
      );
    } else {
      await client.query(
        `UPDATE chat_seats
         SET socket_id = $1, expires_at = NOW() + ($2 * INTERVAL '1 second'), updated_at = NOW()
         WHERE seat_token = $3`,
        [socketId, SEAT_TTL_SECONDS, seatToken]
      );
    }

    await client.query('COMMIT');
    return { ok: true as const, seatToken };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
```

### コマンドと実行場所
実行場所: プロジェクトルート

```bash
npm run build
npm run dev

# 参加資格なしの履歴 API 直叩き拒否確認（別ターミナル）
curl -i "http://localhost:3000/api/chat/messages?roomId=default"
```

### 確認操作と期待結果
1. 5つのタブで `/chat` を開き、すべて入室できて最新20件が表示されること。
2. 6つ目のタブで `/chat` を開くと満席案内が表示され、履歴が表示されず、入力欄が無効化され、他タブの投稿も届かないこと。
3. 上記 `curl` でトークンなしの `/api/chat/messages` が `403` を返すこと。
4. 参加中の1タブを閉じると即座に席が解放され、6つ目のタブで再試行すると入室できること。
5. サーバーを一時停止 → 再起動すると、クライアントが「再接続中（投稿不可）」になり、再起動後に自動再入室・履歴復元・投稿再開されること。再接続後に1回投稿してもメッセージが2回表示されないこと（リスナー増殖なし）。

### つまずいたときの切り分け
* **5人未満なのに満席になる**: `chat_seats` に過去のテストで残った席がないか確認（`SELECT * FROM chat_seats;`）。`disconnect` の削除処理が `socket_id` で一致しているか確認する。
* **リロードしたら満席扱いになる**: `sessionStorage` に保存した `clientId` を `chat:join` で送れていない。タブ単位の `clientId` が維持されているか確認する。

---

## 工程 E：複数インスタンス向け DB 同期・異なる2台での確認・既存機能の回帰確認

### 目的
異なるインスタンスに接続されたユーザー間でもメッセージが取りこぼし・重複なく届くよう DB 差分同期（`chat:sync`）を実装し、ローカルでポートを変えた2台のサーバーを起動して複数台動作と既存機能の回帰を検証する。

### 対応する REQ / DES
* **REQ**: `REQ-CHAT-005`, `REQ-CHAT-006`, `REQ-CHAT-007`, `REQ-CHAT-009`, `REQ-CHAT-016`
* **DES**: `DES-CHAT-005`, `DES-CHAT-007`

### 変更ファイル
* `src/apps/chat/chatMessageModel.ts`（更新：`getMessagesAfterId(roomId, afterId, limit = 50)` 追加）
* `src/apps/chat/chatSocketService.ts`（更新：`chat:sync` イベントハンドラー追加、起動ログにインスタンス識別子出力）
* `public/chat/chatClient.js`（更新：入室中のみ3秒間隔で `chat:sync` を実行し `ChatView.renderMessages` で統合、切断時は `clearInterval`）

### 追加・変更する処理
1. **DB 差分同期（`getMessagesAfterId`）**:
   * `WHERE room_id = $1 AND id > $2 ORDER BY id ASC LIMIT 50` で欠落分を取得。
   * 呼び出し前に `chat_seats` で `seatToken` の有効性を確認し、未入室・満席クライアントからの同期要求は拒否する。
2. **クライアント側 3秒同期タイマー**:
   * `chat:join` 成功後に開始し、`ChatView.getLastMessageId()` を `afterId` として送信。受信した配列を `ChatView.renderMessages` へ渡すことで ID による重複排除を保証する。

#### 最小コード例

`src/apps/chat/chatMessageModel.ts`（追加分）:
```ts
export async function getMessagesAfterId(
  roomId: string,
  afterId: number,
  limit = 50
): Promise<ChatMessage[]> {
  const sql = `
    SELECT id, room_id AS "roomId", user_name AS "userName", comment, created_at AS "createdAt"
    FROM chat_messages
    WHERE room_id = $1 AND id > $2
    ORDER BY id ASC
    LIMIT $3
  `;
  const { rows } = await pool.query(sql, [roomId, afterId, limit]);
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}
```

### コマンドと実行場所
実行場所: プロジェクトルート（2つのターミナルを使用）

```bash
# ビルド確認
npm run build

# ターミナル1（インスタンス A）
PORT=3001 INSTANCE_ID=A npm run dev

# ターミナル2（インスタンス B）
PORT=3002 INSTANCE_ID=B npm run dev
```

### 確認操作と期待結果
1. **複数台定員制限**: `http://localhost:3001/chat` に3タブ、`http://localhost:3002/chat` に2タブ接続（合計5名入室成功）。6タブ目を `3001` または `3002` で開くと満席拒否されること。
2. **複数台メッセージ同期**: `3001` 側のタブで投稿すると、`3001` 側には即時、`3002` 側のタブにも3秒以内に重複なく表示されること。
3. **異常終了時の席回収**: `3002` 側のターミナルを `kill -9`（強制終了）し、約45秒後に `3001` 側から新規タブで入室できること。
4. **既存機能の回帰確認**: TOP 画面、TODO（一覧・追加・更新・削除）、AI 質問（送信・回答表示）、存在しない URL の 404 応答、エラー処理がすべて正常動作すること。

### つまずいたときの切り分け
* **2台目へメッセージが同期されない**: `chat:sync` の `afterId` が `NaN` や未初期化になっていないか、クライアントのタイマーが起動しているかブラウザのコンソールで確認する。
* **同じメッセージが二重表示される**: `ChatView` の `Map` キーが文字列と数値で混在していないか（必ず `Number(msg.id)` に統一する）。

---

## 工程 F：Vercel 再デプロイと公開 URL での最終検証

### 目的
完成したチャット機能を Vercel へ再デプロイし、公開 URL 上で送受信・最新20件履歴・5人定員・切断復帰・既存機能の回帰を実測検証する。

### 対応する REQ / DES
* **REQ**: `REQ-CHAT-013`, `REQ-CHAT-014`, `REQ-CHAT-015`, `REQ-CHAT-016`
* **DES**: `DES-CHAT-008`, `DES-CHAT-009`

### 変更ファイル
* 必要に応じて `vercel.json`（`maxDuration`・ルーティング最終調整のみ。機能コードの変更は原則なし）

### 追加・変更する処理
1. **Vercel 環境変数の確認**:
   * Vercel ダッシュボード（Settings → Environment Variables）に既存の DB 接続環境変数（`DATABASE_URL` / `DATABASE_URL_POOLED`）が Production / Preview 向けに設定されていることを確認する（実値はコード・ドキュメントに書かない）。
2. **Fluid compute と `maxDuration` の確認**:
   * Vercel 最新公式資料に基づき、Fluid compute が有効であること、`maxDuration` が利用プランの上限内で適切に設定されていることを確認する。
3. **ビルド・デプロイ・ログ確認**:
   * ビルドエラーがないことを確認し、デプロイ後に Runtime Logs でエラーや未捕捉例外が発生していないことを監視する。

### コマンドと実行場所
実行場所: プロジェクトルート

```bash
# 1. ローカルで最終ビルド確認
npm run build

# 2. コミット & プッシュ（Git連携デプロイの場合）または Vercel CLI でデプロイ
git status
npx vercel --prod

# 3. デプロイ先ログのリアルタイム確認
npx vercel logs <公開URL> --follow
```

### 確認操作と期待結果
公開 URL（`https://<your-app>.vercel.app`）上で以下をすべて実測確認し、結果を次フェーズの `06_test_results.md` に記録する。
1. **WebSocket 接続**: `/chat` を開き、`wss://.../socket.io/?EIO=4&transport=websocket` のみで接続されること。
2. **送受信と履歴**: 複数端末（PC＋スマホ等）で相互にリアルタイム送受信でき、リロード後に最新20件が古い順で復元されること。
3. **5人定員制限**: 5タブ/端末が入室中の状態で6つ目が満席表示となり、履歴閲覧・新着受信・投稿がいずれも不可であること。
4. **切断復帰・席回収**: ネットワーク一時遮断や Function の最大実行時間到達による切断後、自動で再接続・再入室・履歴復元が行われ、再入室完了まで投稿が停止すること。強制終了した席が約45秒後に回収されること。
5. **複数インスタンス検証の扱い**: 公開 URL で複数インスタンス分散を意図的に再現できない場合は、工程 E（ローカル2台起動）の結果と「Vercel 実環境で未実施の理由」を区別して記録し、未実施を合格扱いとしないこと。
6. **既存機能の回帰確認**: 公開 URL 上で TOP・TODO・AI 質問・404・エラー処理が正常に動作すること。

### つまずいたときの切り分け
* **デプロイは成功するが `/chat` が 500**: Vercel Runtime Logs でスタックトレースを確認。`views/chat/index.ejs` がビルド成果物に含まれていない、または Vercel の環境変数（`DATABASE_URL` 等）が未設定のケースが多い。
* **一定時間後に切断されたまま戻らない**: クライアントの `reconnection: true` 設定、および再接続時の `connect` イベントで `chat:join` が再実行されているか確認する。
* **DB 接続数エラー（Neon）**: 既存の接続方式が `DATABASE_URL_POOLED` を使っているにもかかわらず、新規コードで非プール接続を使っていないか確認し、既存モジュールへ統一する。

---

## 参考公式資料（実装・設定時に最新版を確認すること）
* Vercel: WebSocket support is now generally available
* Vercel: WebSocket connections on Vercel Functions / Fluid compute
* Socket.IO: Client options / Using multiple nodes