# AI質問機能 詳細設計書 (`03_design.md`)

## 1. ドキュメント概要

本書は、`02_requirements.md`（AI質問機能 要件定義書）に基づき、Express / TypeScript 製アプリケーションに追加する「AI質問機能」のモジュール構成、API仕様、処理フロー、例外設計、およびフロントエンド設計を定義するものである。

---

## 2. システムアーキテクチャ・ディレクトリ構成

既存の TODO アプリ（`src/apps/todo/`）の責務分離を踏襲し、以下の構成で新規モジュールを配置する。

- `index.ts`: `[修正]` `app.use('/ai', aiRouter)` の追加
- `src/apps/todo/`: `[既存]` 変更なし
- `src/apps/ai/`: `[新規]` AI質問機能モジュール
  - `aiRouter.ts`: ルーティング定義
  - `aiController.ts`: HTTPリクエスト/レスポンス制御・バリデーション
  - `aiService.ts`: Gemini API 連携・ビジネスロジック
  - `aiTypes.ts`: リクエスト・レスポンス・エラーの型定義
- `views/ai/index.ejs`: `[新規]` AI質問画面テンプレート
- `public/ai/ai.js`: `[新規]` フロントエンド非同期通信・UI制御

### 各層の責務

1. **Router (`aiRouter.ts`)**: URLパスとHTTPメソッドを Controller のハンドラへマッピングする。
2. **Controller (`aiController.ts`)**: リクエストボディの検証（型・空文字・文字数）、Service の呼び出し、HTTPステータスコードと JSON レスポンスの組み立てを行う。
3. **Service (`aiService.ts`)**: `@google/genai` SDK を用いて Gemini API へリクエストを送信し、応答テキストの抽出および外部API固有エラーの変換を行う。
4. **Types (`aiTypes.ts`)**: 機能内で共通利用する TypeScript インターフェースおよびカスタムエラークラスを定義する。

---

## 3. API インターフェース設計

### 3.1. 画面表示エンドポイント

- **Endpoint**: `GET /ai`
- **処理内容**: `views/ai/index.ejs` をレンダリングして返却する。
- **テンプレート変数**:
  - `title`: `'AI質問アシスタント'`
  - `maxLength`: `2000`

### 3.2. AI質問送信エンドポイント

- **Endpoint**: `POST /ai/ask`
- **Request Headers**: `Content-Type: application/json`
- **Request Body**:

    {
      "question": "ExpressとTypeScriptでエラーハンドリングを統一する方法は？"
    }

- **Response Body（正常系: `200 OK`）**:

    {
      "success": true,
      "data": {
        "answer": "ExpressとTypeScriptでエラーハンドリングを統一するには...",
        "model": "gemini-2.5-flash"
      }
    }

- **Response Body（異常系: `400` / `429` / `500` / `502` / `504`）**:

    {
      "success": false,
      "error": {
        "code": "VALIDATION_ERROR",
        "message": "質問内容を入力してください。"
      }
    }

### 3.3. TypeScript 型定義設計 (`src/apps/ai/aiTypes.ts`)

    export interface AskRequestBody {
      question?: unknown;
    }

    export interface AskSuccessResponse {
      success: true;
      data: {
        answer: string;
        model: string;
      };
    }

    export interface AskErrorResponse {
      success: false;
      error: {
        code: AiErrorCode;
        message: string;
      };
    }

    export type AiErrorCode =
      | 'VALIDATION_ERROR'
      | 'API_KEY_MISSING'
      | 'RATE_LIMIT_EXCEEDED'
      | 'AI_EMPTY_RESPONSE'
      | 'AI_SERVICE_TIMEOUT'
      | 'AI_SERVICE_ERROR'
      | 'INTERNAL_SERVER_ERROR';

    export class AiAppError extends Error {
      public readonly statusCode: number;
      public readonly code: AiErrorCode;

      constructor(statusCode: number, code: AiErrorCode, message: string) {
        super(message);
        this.name = 'AiAppError';
        this.statusCode = statusCode;
        this.code = code;
      }
    }

---

## 4. バックエンド詳細設計

### 4.1. `aiRouter.ts` 設計

| Method | Path | Handler | 備考 |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | `aiController.renderIndex` | マウント先 `/ai` と合わせて `GET /ai` |
| `POST` | `/ask` | `aiController.askQuestion` | マウント先 `/ai` と合わせて `POST /ai/ask` |

※ `index.ts` に `express.json()` ミドルウェアが未登録または特定パス限定の場合は、`aiRouter` 内で `express.json()` を適用する。

### 4.2. `aiController.ts` 処理フロー (`askQuestion`)

1. `req.body` から `question` を取得する。
2. **バリデーション実施**:
   - `typeof question !== 'string'` → `400` (`VALIDATION_ERROR`: 「質問内容を入力してください。」)
   - `const trimmed = question.trim()`
   - `trimmed.length === 0` → `400` (`VALIDATION_ERROR`: 「空白のみの質問は送信できません。」)
   - `trimmed.length > 2000` → `400` (`VALIDATION_ERROR`: 「質問は2,000文字以内で入力してください。」)
3. `aiService.generateAnswer(trimmed)` を `await` で呼び出す。
4. 取得した結果を `200 OK` (`AskSuccessResponse`) で返却する。
5. **例外捕捉 (`try / catch`)**:
   - `err instanceof AiAppError` の場合: `err.statusCode` と `AskErrorResponse` を JSON で返却する。
   - その他の予期せぬエラーの場合: サーバーログにエラーを出力し、`next(err)` で既存のグローバルエラーハンドラーへ委譲する。

### 4.3. `aiService.ts` 設計 (`generateAnswer`)

- **SDK初期化**:
  - `process.env.GEMINI_API_KEY` の存在を確認。未設定の場合は `AiAppError(500, 'API_KEY_MISSING', 'AIサービスの設定エラーが発生しました。')` をスローする。
  - `const ai = new GoogleGenAI({ apiKey });`
  - 使用モデル: `process.env.GEMINI_MODEL || 'gemini-2.5-flash'`
- **システム指示（System Instruction）**:
  - 日本語で簡潔かつ正確に回答するようプロンプト方針を設定する。
- **タイムアウト制御**:
  - `AbortController` または `Promise.race` を用い、**30,000ms（30秒）** でタイムアウトさせる。
- **レスポンス抽出**:
  - `response.text` を取得し、`trim()` 後に空文字であれば `AiAppError(400, 'AI_EMPTY_RESPONSE', '回答を生成できませんでした。質問内容を変えてお試しください。')` をスローする。
- **SDKエラーの変換マッピング**:

| 検知条件 | 変換後の `AiAppError` |
| :--- | :--- |
| HTTPステータス `429` / クォータ超過 | `429` (`RATE_LIMIT_EXCEEDED`: 「現在リクエストが集中しています。しばらく待ってから再度お試しください。」) |
| HTTPステータス `401` / `403` | `500` (`API_KEY_MISSING`: 「AIサービスの認証エラーが発生しました。」) |
| タイムアウト検知 | `504` (`AI_SERVICE_TIMEOUT`: 「AIの応答がタイムアウトしました。時間をおいて再度お試しください。」) |
| その他ネットワーク・SDK例外 | `502` (`AI_SERVICE_ERROR`: 「AIサービスとの通信に失敗しました。時間をおいて再度お試しください。」) |

---

## 5. フロントエンド詳細設計

### 5.1. 画面構成・DOM設計 (`views/ai/index.ejs`)

- **ヘッダー領域**: タイトル「AI質問アシスタント」および `[TODO一覧へ]` 遷移リンク
- **入力フォーム領域**:
  - ラベル: 「質問を入力してください（最大2,000文字）」
  - テキストエリア: `<textarea id="question-input" rows="5">`
  - 文字数カウンター: `現在: <span id="char-count">0</span> / 2000 文字`
  - アクションボタン: `[質問する (#submit-btn)]` / `[クリア (#clear-btn)]`
- **ステータス・結果表示領域**:
  - エラー表示領域: `<div id="error-box" hidden>`（エラーメッセージ表示用）
  - ローディング表示領域: `<div id="loading-box" hidden>`（「AIが回答を生成しています...」）
  - 回答表示領域: `<div id="answer-box" hidden>`（見出し `<h3>AIの回答</h3>` と本文 `<div id="answer-content"></div>`）

### 5.2. クライアントスクリプト状態遷移 (`public/ai/ai.js`)

| 状態 | `textarea` / 送信ボタン | `#loading-box` | `#error-box` | `#answer-box` |
| :--- | :--- | :--- | :--- | :--- |
| **初期状態** | 有効 | 非表示 | 非表示 | 非表示 |
| **送信中 (Loading)** | 無効 (`disabled = true`) | 表示 | 非表示 | 非表示 |
| **成功 (Success)** | 有効 (`disabled = false`) | 非表示 | 非表示 | 表示（`textContent` に反映） |
| **失敗 (Error)** | 有効 (`disabled = false`) | 非表示 | 表示（エラー文言反映） | 非表示 |

- **改行保持とXSS防止**:
  - `#answer-content` には CSS で `white-space: pre-wrap; word-break: break-word;` を適用し、JS側では `answerContent.textContent = data.answer;` を使用することで、安全に改行を再現する。
- **ショートカット操作（UX向上）**:
  - テキストエリア内での `Ctrl + Enter`（Macは `Cmd + Enter`）押下でもフォーム送信を実行する。

---

## 6. 既存ファイルへの影響確認

- `index.ts`:
  - `import aiRouter from './src/apps/ai/aiRouter';` を追加。
  - 既存の TODO ルーター定義の前後（404ハンドラーおよびグローバルエラーハンドラーより**前**）に `app.use('/ai', aiRouter);` を追加する。
- 既存の `src/apps/todo/` 配下のファイルには一切変更を加えない。