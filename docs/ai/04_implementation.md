# AI質問機能 実装手順書 (`04_implementation.md`)

## 1. ドキュメント概要

本書は、`03_design.md`（AI質問機能 詳細設計書）に基づき、Express / TypeScript 製アプリケーションへ「AI質問機能」を実装するための環境構築手順、各モジュールのソースコード、および既存アプリケーションへの統合手順を定義するものである。

---

## 2. 環境構築・パッケージ導入

### 2.1. パッケージインストール

プロジェクトルートで Google Gen AI 公式 SDK をインストールする。

    npm install @google/genai

### 2.2. 環境変数の設定（`.env`）

プロジェクトルートの `.env` ファイルに、以下の環境変数を追記する。

    GEMINI_API_KEY=your_gemini_api_key_here
    GEMINI_MODEL=gemini-2.5-flash

---

## 3. バックエンド実装コード

`src/apps/ai/` ディレクトリを作成し、以下の4ファイルを配置する。

### 3.1. 型定義・エラークラス (`src/apps/ai/aiTypes.ts`)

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

### 3.2. Gemini API サービス (`src/apps/ai/aiService.ts`)

    import { GoogleGenAI } from '@google/genai';
    import { AiAppError } from './aiTypes';

    const DEFAULT_MODEL = 'gemini-2.5-flash';
    const REQUEST_TIMEOUT_MS = 30000;

    export interface GenerateAnswerResult {
      answer: string;
      model: string;
    }

    export const generateAnswer = async (question: string): Promise<GenerateAnswerResult> => {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey || apiKey.trim() === '') {
        console.error('[AI Service] GEMINI_API_KEY is not configured.');
        throw new AiAppError(500, 'API_KEY_MISSING', 'AIサービスの設定エラーが発生しました。');
      }

      const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
      const ai = new GoogleGenAI({ apiKey });

      let timeoutId: NodeJS.Timeout | undefined;

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new AiAppError(504, 'AI_SERVICE_TIMEOUT', 'AIの応答がタイムアウトしました。時間をおいて再度お試しください。'));
        }, REQUEST_TIMEOUT_MS);
      });

      try {
        const apiPromise = ai.models.generateContent({
          model,
          contents: question,
          config: {
            systemInstruction: 'あなたは親切で優秀なアシスタントです。ユーザーの質問に対して、日本語で分かりやすく簡潔かつ正確に回答してください。',
          },
        });

        const response = await Promise.race([apiPromise, timeoutPromise]);
        const answerText = response.text?.trim() ?? '';

        if (!answerText) {
          throw new AiAppError(400, 'AI_EMPTY_RESPONSE', '回答を生成できませんでした。質問内容を変えてお試しください。');
        }

        return {
          answer: answerText,
          model,
        };
      } catch (error: unknown) {
        if (error instanceof AiAppError) {
          throw error;
        }

        const errObj = error as { status?: number; code?: number; message?: string };
        const status = errObj?.status ?? errObj?.code;

        console.error('[AI Service] Gemini API Error:', errObj?.message || error);

        if (status === 429) {
          throw new AiAppError(429, 'RATE_LIMIT_EXCEEDED', '現在リクエストが集中しています。しばらく待ってから再度お試しください。');
        }
        if (status === 401 || status === 403) {
          throw new AiAppError(500, 'API_KEY_MISSING', 'AIサービスの認証エラーが発生しました。');
        }

        throw new AiAppError(502, 'AI_SERVICE_ERROR', 'AIサービスとの通信に失敗しました。時間をおいて再度お試しください。');
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
    };

### 3.3. コントローラー (`src/apps/ai/aiController.ts`)

    import { Request, Response, NextFunction } from 'express';
    import { generateAnswer } from './aiService';
    import { AiAppError, AskErrorResponse, AskRequestBody, AskSuccessResponse } from './aiTypes';

    const MAX_QUESTION_LENGTH = 2000;

    export const renderIndex = (_req: Request, res: Response): void => {
      res.render('ai/index', {
        title: 'AI質問アシスタント',
        maxLength: MAX_QUESTION_LENGTH,
      });
    };

    export const askQuestion = async (
      req: Request<unknown, AskSuccessResponse | AskErrorResponse, AskRequestBody>,
      res: Response<AskSuccessResponse | AskErrorResponse>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const { question } = req.body ?? {};

        if (typeof question !== 'string') {
          throw new AiAppError(400, 'VALIDATION_ERROR', '質問内容を入力してください。');
        }

        const trimmedQuestion = question.trim();

        if (trimmedQuestion.length === 0) {
          throw new AiAppError(400, 'VALIDATION_ERROR', '空白のみの質問は送信できません。');
        }

        if (trimmedQuestion.length > MAX_QUESTION_LENGTH) {
          throw new AiAppError(400, 'VALIDATION_ERROR', `質問は${MAX_QUESTION_LENGTH.toLocaleString()}文字以内で入力してください。`);
        }

        const result = await generateAnswer(trimmedQuestion);

        res.status(200).json({
          success: true,
          data: {
            answer: result.answer,
            model: result.model,
          },
        });
      } catch (error: unknown) {
        if (error instanceof AiAppError) {
          res.status(error.statusCode).json({
            success: false,
            error: {
              code: error.code,
              message: error.message,
            },
          });
          return;
        }

        console.error('[AI Controller] Unexpected Error:', error);
        next(error);
      }
    };

### 3.4. ルーター (`src/apps/ai/aiRouter.ts`)

    import express, { Router } from 'express';
    import { askQuestion, renderIndex } from './aiController';

    const aiRouter = Router();

    aiRouter.get('/', renderIndex);
    aiRouter.post('/ask', express.json(), askQuestion);

    export default aiRouter;

---

## 4. フロントエンド実装コード

### 4.1. 画面テンプレート (`views/ai/index.ejs`)

    <!DOCTYPE html>
    <html lang="ja">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title><%= title %></title>
      <style>
        body {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          max-width: 800px;
          margin: 2rem auto;
          padding: 0 1rem;
          line-height: 1.6;
          color: #333;
        }
        header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1px solid #ddd;
          padding-bottom: 0.75rem;
          margin-bottom: 1.5rem;
        }
        textarea {
          width: 100%;
          box-sizing: border-box;
          padding: 0.75rem;
          font-size: 1rem;
          border: 1px solid #ccc;
          border-radius: 6px;
          resize: vertical;
        }
        .meta-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-top: 0.5rem;
          font-size: 0.875rem;
          color: #666;
        }
        .actions {
          margin-top: 1rem;
          display: flex;
          gap: 0.75rem;
        }
        button {
          padding: 0.6rem 1.25rem;
          font-size: 1rem;
          border: none;
          border-radius: 6px;
          cursor: pointer;
        }
        #submit-btn {
          background-color: #2563eb;
          color: #fff;
        }
        #submit-btn:disabled {
          background-color: #93c5fd;
          cursor: not-allowed;
        }
        #clear-btn {
          background-color: #e5e7eb;
          color: #374151;
        }
        .box {
          margin-top: 1.5rem;
          padding: 1rem 1.25rem;
          border-radius: 6px;
        }
        #error-box {
          background-color: #fef2f2;
          border: 1px solid #fca5a5;
          color: #b91c1c;
        }
        #loading-box {
          background-color: #eff6ff;
          border: 1px solid #bfdbfe;
          color: #1d4ed8;
        }
        #answer-box {
          background-color: #f9fafb;
          border: 1px solid #d1d5db;
        }
        #answer-content {
          white-space: pre-wrap;
          word-break: break-word;
          margin-top: 0.5rem;
        }
      </style>
    </head>
    <body>
      <header>
        <h1><%= title %></h1>
        <nav>
          <a href="/">トップへ戻る</a>
        </nav>
      </header>

      <main>
        <form id="question-form" data-max-length="<%= maxLength %>">
          <label for="question-input">質問を入力してください（最大 <%= maxLength.toLocaleString() %> 文字）</label>
          <textarea
            id="question-input"
            name="question"
            rows="5"
            maxlength="<%= maxLength %>"
            placeholder="例: TypeScriptのインターフェースと型エイリアスの違いを教えてください。"
            required
          ></textarea>

          <div class="meta-row">
            <span>Ctrl + Enter（Macは Cmd + Enter）で送信</span>
            <span>現在: <strong id="char-count">0</strong> / <%= maxLength.toLocaleString() %> 文字</span>
          </div>

          <div class="actions">
            <button type="submit" id="submit-btn">質問する</button>
            <button type="button" id="clear-btn">クリア</button>
          </div>
        </form>

        <div id="error-box" class="box" role="alert" hidden></div>

        <div id="loading-box" class="box" aria-live="polite" hidden>
          AIが回答を生成しています...しばらくお待ちください。
        </div>

        <section id="answer-box" class="box" aria-live="polite" hidden>
          <h2>AIの回答</h2>
          <div id="answer-content"></div>
        </section>
      </main>

      <script src="/ai/ai.js" defer></script>
    </body>
    </html>

### 4.2. クライアントスクリプト (`public/ai/ai.js`)

    document.addEventListener('DOMContentLoaded', () => {
      const form = document.getElementById('question-form');
      const input = document.getElementById('question-input');
      const charCount = document.getElementById('char-count');
      const submitBtn = document.getElementById('submit-btn');
      const clearBtn = document.getElementById('clear-btn');
      const errorBox = document.getElementById('error-box');
      const loadingBox = document.getElementById('loading-box');
      const answerBox = document.getElementById('answer-box');
      const answerContent = document.getElementById('answer-content');

      const maxLength = Number(form.dataset.maxLength) || 2000;

      const updateCharCount = () => {
        charCount.textContent = String(input.value.length);
      };

      const setLoadingState = (isLoading) => {
        input.disabled = isLoading;
        submitBtn.disabled = isLoading;
        clearBtn.disabled = isLoading;
        loadingBox.hidden = !isLoading;
      };

      const showError = (message) => {
        errorBox.textContent = message;
        errorBox.hidden = false;
        answerBox.hidden = true;
      };

      const hideMessages = () => {
        errorBox.hidden = true;
        errorBox.textContent = '';
        answerBox.hidden = true;
        answerContent.textContent = '';
      };

      const submitQuestion = async () => {
        const trimmed = input.value.trim();

        if (trimmed.length === 0) {
          showError('質問内容を入力してください。');
          return;
        }

        if (trimmed.length > maxLength) {
          showError(`質問は${maxLength.toLocaleString()}文字以内で入力してください。`);
          return;
        }

        hideMessages();
        setLoadingState(true);

        try {
          const response = await fetch('/ai/ask', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ question: trimmed }),
          });

          const result = await response.json();

          if (!response.ok || !result.success) {
            const message = result?.error?.message || 'エラーが発生しました。時間をおいて再度お試しください。';
            showError(message);
            return;
          }

          answerContent.textContent = result.data.answer;
          answerBox.hidden = false;
        } catch (_error) {
          showError('サーバーとの通信に失敗しました。ネットワーク接続を確認してください。');
        } finally {
          setLoadingState(false);
        }
      };

      input.addEventListener('input', updateCharCount);

      input.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          if (!submitBtn.disabled) {
            submitQuestion();
          }
        }
      });

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitQuestion();
      });

      clearBtn.addEventListener('click', () => {
        input.value = '';
        updateCharCount();
        hideMessages();
        input.focus();
      });
    });

---

## 5. 既存サーバーへの統合 (`index.ts`)

既存の `index.ts` に以下の記述を追加する。  
※ **必ず既存の 404ハンドラーおよびグローバルエラーハンドラーより前**に配置すること。また、静的ファイル配信（`app.use(express.static('public'))`）が有効になっていることを確認する。

    import aiRouter from './src/apps/ai/aiRouter';

    // 既存のルーティング定義（TODOルーター等）の近くにマウント
    app.use('/ai', aiRouter);