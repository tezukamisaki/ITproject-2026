import { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  createConversation,
  createTurnAndUpdateConversation,
  findAllConversations,
  findConversationById,
  findRecentTurns,
} from './aiV2Model';

const DISPLAY_TURN_LIMIT = 20;
const CONTEXT_TURN_LIMIT = 5;
const MAX_QUESTION_LENGTH = 2000;
const GEMINI_TIMEOUT_MS = 20000;

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

/**
 * GET /ai/v2
 * V2 メイン画面の表示
 */
export function renderAiV2Page(_req: Request, res: Response): void {
  res.render('ai/v2/index', {
    maxQuestionLength: MAX_QUESTION_LENGTH,
    contextTurnLimit: CONTEXT_TURN_LIMIT,
    displayTurnLimit: DISPLAY_TURN_LIMIT,
  });
}

/**
 * GET /api/ai/v2/conversations
 * 保存済み会話一覧の取得
 */
export async function getConversations(_req: Request, res: Response): Promise<void> {
  try {
    const rows = await findAllConversations();
    res.status(200).json({
      conversations: rows.map((row) => ({
        id: row.id,
        title: row.title,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  } catch (error) {
    console.error('[AI V2] 会話一覧の取得に失敗しました:', error);
    res.status(500).json({
      error: {
        code: 'DB_ERROR',
        message: '会話一覧の取得に失敗しました。',
      },
    });
  }
}

/**
 * POST /api/ai/v2/conversations
 * 新しい会話の作成
 */
export async function postConversation(req: Request, res: Response): Promise<void> {
  try {
    const rawTitle = typeof req.body?.title === 'string' ? req.body.title : undefined;
    const created = await createConversation(rawTitle);

    res.status(201).json({
      conversation: {
        id: created.id,
        title: created.title,
        createdAt: created.created_at,
        updatedAt: created.updated_at,
      },
    });
  } catch (error) {
    console.error('[AI V2] 新規会話の作成に失敗しました:', error);
    res.status(500).json({
      error: {
        code: 'DB_ERROR',
        message: '新しい会話の作成に失敗しました。',
      },
    });
  }
}

/**
 * GET /api/ai/v2/conversations/:id/turns
 * 指定会話の履歴取得（画面表示用：直近20往復）
 */
export async function getConversationTurns(req: Request, res: Response): Promise<void> {
  const conversationId = parsePositiveInt(String(req.params.id ?? ''));
  if (!conversationId) {
    res.status(400).json({
      error: {
        code: 'INVALID_ID',
        message: '会話IDが不正です。',
      },
    });
    return;
  }

  try {
    const conversation = await findConversationById(conversationId);
    if (!conversation) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: '指定された会話が見つかりません。',
        },
      });
      return;
    }

    const turns = await findRecentTurns(conversationId, DISPLAY_TURN_LIMIT);

    res.status(200).json({
      conversation: {
        id: conversation.id,
        title: conversation.title,
      },
      turns: turns.map((t) => ({
        id: t.id,
        userQuestion: t.user_question,
        modelAnswer: t.model_answer,
        createdAt: t.created_at,
      })),
    });
  } catch (error) {
    console.error('[AI V2] 会話履歴の取得に失敗しました:', error);
    res.status(500).json({
      error: {
        code: 'DB_ERROR',
        message: '会話履歴の取得に失敗しました。',
      },
    });
  }
}

/**
 * POST /api/ai/v2/conversations/:id/messages
 * 文脈付き質問の送信（直近5往復 + 今回の質問 → Gemini呼び出し → DB保存）
 */
export async function postMessage(req: Request, res: Response): Promise<void> {
  const conversationId = parsePositiveInt(String(req.params.id ?? ''));
  if (!conversationId) {
    res.status(400).json({
      error: {
        code: 'INVALID_ID',
        message: '会話IDが不正です。',
      },
    });
    return;
  }

  const rawQuestion = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!rawQuestion) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: '質問内容を入力してください。',
      },
    });
    return;
  }

  if (rawQuestion.length > MAX_QUESTION_LENGTH) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: `質問は${MAX_QUESTION_LENGTH}文字以内で入力してください。`,
      },
    });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(500).json({
      error: {
        code: 'CONFIG_ERROR',
        message: 'サーバー側に GEMINI_API_KEY が設定されていません。',
      },
    });
    return;
  }

  try {
    const conversation = await findConversationById(conversationId);
    if (!conversation) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: '指定された会話が見つかりません。',
        },
      });
      return;
    }

    const recentTurns = await findRecentTurns(conversationId, CONTEXT_TURN_LIMIT);
    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    for (const turn of recentTurns) {
      contents.push({ role: 'user', parts: [{ text: turn.user_question }] });
      contents.push({ role: 'model', parts: [{ text: turn.model_answer }] });
    }
    contents.push({ role: 'user', parts: [{ text: rawQuestion }] });

    const ai = new GoogleGenAI({ apiKey });
    const modelName = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), GEMINI_TIMEOUT_MS);

    let modelAnswer = '';
    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents,
        config: {
          abortSignal: abortController.signal,
        },
      });
      modelAnswer = (response.text ?? '').trim();
    } finally {
      clearTimeout(timeoutId);
    }

    if (!modelAnswer) {
      res.status(502).json({
        error: {
          code: 'AI_EMPTY_RESPONSE',
          message: 'AIからの応答が空でした。表現を変えて再度お試しください。',
        },
      });
      return;
    }

    const isFirstTurn = recentTurns.length === 0 && conversation.title === '新しい会話';
    const nextTitle = isFirstTurn ? rawQuestion.slice(0, 30) : undefined;

    const savedTurn = await createTurnAndUpdateConversation(
      conversationId,
      rawQuestion,
      modelAnswer,
      nextTitle
    );

    res.status(201).json({
      conversation: {
        id: conversation.id,
        title: nextTitle ?? conversation.title,
      },
      turn: {
        id: savedTurn.id,
        userQuestion: savedTurn.user_question,
        modelAnswer: savedTurn.model_answer,
        createdAt: savedTurn.created_at,
      },
    });
  } catch (error: unknown) {
    console.error('[AI V2] メッセージ送信・AI応答処理でエラーが発生しました:', error);
    const isAbort = error instanceof Error && error.name === 'AbortError';
    res.status(isAbort ? 504 : 502).json({
      error: {
        code: isAbort ? 'AI_TIMEOUT' : 'AI_ERROR',
        message: isAbort
          ? 'AIの応答がタイムアウトしました。時間をおいて再度お試しください。'
          : 'AIからの回答取得に失敗しました。',
      },
    });
  }
}