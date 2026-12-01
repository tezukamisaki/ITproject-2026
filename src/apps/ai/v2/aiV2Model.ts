import { pool } from '../../../../db';

export interface ConversationRow {
  id: number;
  title: string;
  created_at: Date;
  updated_at: Date;
}

export interface TurnRow {
  id: number;
  conversation_id: number;
  user_question: string;
  model_answer: string;
  created_at: Date;
}

/**
 * 会話一覧を最終更新日時が新しい順で取得する
 */
export async function findAllConversations(): Promise<ConversationRow[]> {
  const result = await pool.query<ConversationRow>(
    `SELECT id, title, created_at, updated_at
     FROM ai_v2_conversations
     ORDER BY updated_at DESC, id DESC`
  );
  return result.rows;
}

/**
 * 指定IDの会話を1件取得する（存在確認用）
 */
export async function findConversationById(id: number): Promise<ConversationRow | null> {
  const result = await pool.query<ConversationRow>(
    `SELECT id, title, created_at, updated_at
     FROM ai_v2_conversations
     WHERE id = $1`,
    [id]
  );
  return result.rows[0] ?? null;
}

/**
 * 新しい会話スレッドを作成する
 */
export async function createConversation(title?: string): Promise<ConversationRow> {
  const normalizedTitle = title && title.trim().length > 0 ? title.trim().slice(0, 100) : '新しい会話';
  const result = await pool.query<ConversationRow>(
    `INSERT INTO ai_v2_conversations (title)
     VALUES ($1)
     RETURNING id, title, created_at, updated_at`,
    [normalizedTitle]
  );
  return result.rows[0];
}

/**
 * 指定会話の直近N往復を取得し、古い順（id ASC）に並べ替えて返す
 * - 画面表示用: limit = 20
 * - Gemini送信用: limit = 5
 */
export async function findRecentTurns(conversationId: number, limit: number): Promise<TurnRow[]> {
  const result = await pool.query<TurnRow>(
    `SELECT id, conversation_id, user_question, model_answer, created_at
     FROM ai_v2_turns
     WHERE conversation_id = $1
     ORDER BY id DESC
     LIMIT $2`,
    [conversationId, limit]
  );
  return result.rows.reverse();
}

/**
 * 1往復を保存し、親会話の updated_at（および初回時は title）を更新する
 */
export async function createTurnAndUpdateConversation(
  conversationId: number,
  userQuestion: string,
  modelAnswer: string,
  newTitle?: string
): Promise<TurnRow> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const insertResult = await client.query<TurnRow>(
      `INSERT INTO ai_v2_turns (conversation_id, user_question, model_answer)
       VALUES ($1, $2, $3)
       RETURNING id, conversation_id, user_question, model_answer, created_at`,
      [conversationId, userQuestion, modelAnswer]
    );

    if (newTitle) {
      await client.query(
        `UPDATE ai_v2_conversations
         SET title = $1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [newTitle.slice(0, 100), conversationId]
      );
    } else {
      await client.query(
        `UPDATE ai_v2_conversations
         SET updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [conversationId]
      );
    }

    await client.query('COMMIT');
    return insertResult.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}