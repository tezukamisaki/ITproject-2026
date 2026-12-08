import crypto from 'crypto';
import { pool } from '../../../db';

export const MAX_SEATS = 5;
export const SEAT_TTL_SECONDS = 45;
export const HISTORY_LIMIT = 20;

export interface ChatMessage {
  id: number;
  roomId: string;
  userName: string;
  comment: string;
  createdAt: string;
}

type MessageRow = {
  id: string | number;
  room_id: string;
  user_name: string;
  comment: string;
  created_at: Date | string;
};

function toChatMessage(row: MessageRow): ChatMessage {
  return {
    id: Number(row.id),
    roomId: row.room_id,
    userName: row.user_name,
    comment: row.comment,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

/** 席を原子的に確保する（満席なら null を返す） */
export async function acquireSeat(
  roomId: string,
  socketId: string
): Promise<{ seatToken: string; activeCount: number } | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // ルーム単位で直列化（複数インスタンス同時入室でも5席を超えないようにする）
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [roomId]);

    // 期限切れの席を回収
    await client.query(
      'DELETE FROM chat_seats WHERE room_id = $1 AND expires_at <= NOW()',
      [roomId]
    );

    const countResult = await client.query<{ cnt: string }>(
      'SELECT COUNT(*) AS cnt FROM chat_seats WHERE room_id = $1',
      [roomId]
    );
    const currentCount = Number(countResult.rows[0].cnt);

    if (currentCount >= MAX_SEATS) {
      await client.query('ROLLBACK');
      return null;
    }

    const seatToken = crypto.randomBytes(24).toString('hex');
    await client.query(
      `INSERT INTO chat_seats (seat_token, room_id, socket_id, expires_at)
       VALUES ($1, $2, $3, NOW() + ($4 || ' seconds')::INTERVAL)`,
      [seatToken, roomId, socketId, SEAT_TTL_SECONDS]
    );

    await client.query('COMMIT');
    return { seatToken, activeCount: currentCount + 1 };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** 席の有効期限を延長する（ハートビート用） */
export async function renewSeat(
  seatToken: string,
  roomId: string
): Promise<boolean> {
  const result = await pool.query(
    `UPDATE chat_seats
     SET expires_at = NOW() + ($3 || ' seconds')::INTERVAL
     WHERE seat_token = $1 AND room_id = $2 AND expires_at > NOW()`,
    [seatToken, roomId, SEAT_TTL_SECONDS]
  );
  return (result.rowCount ?? 0) > 0;
}

/** 席を解放する */
export async function releaseSeat(seatToken: string): Promise<void> {
  await pool.query('DELETE FROM chat_seats WHERE seat_token = $1', [seatToken]);
}

/** 席が有効かどうか確認する */
export async function isValidSeat(
  seatToken: string,
  roomId: string
): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM chat_seats
     WHERE seat_token = $1 AND room_id = $2 AND expires_at > NOW()
     LIMIT 1`,
    [seatToken, roomId]
  );
  return result.rows.length > 0;
}

/** メッセージを保存する */
export async function insertMessage(
  roomId: string,
  userName: string,
  comment: string
): Promise<ChatMessage> {
  const result = await pool.query<MessageRow>(
    `INSERT INTO chat_messages (room_id, user_name, comment)
     VALUES ($1, $2, $3)
     RETURNING id, room_id, user_name, comment, created_at`,
    [roomId, userName, comment]
  );
  return toChatMessage(result.rows[0]);
}

/** 最新20件を古い順（昇順）で取得する */
export async function getRecentMessages(roomId: string): Promise<ChatMessage[]> {
  const result = await pool.query<MessageRow>(
    `SELECT id, room_id, user_name, comment, created_at
     FROM (
       SELECT id, room_id, user_name, comment, created_at
       FROM chat_messages
       WHERE room_id = $1
       ORDER BY id DESC
       LIMIT $2
     ) sub
     ORDER BY id ASC`,
    [roomId, HISTORY_LIMIT]
  );
  return result.rows.map(toChatMessage);
}

/** 指定 ID より新しいメッセージを取得する（複数インスタンス間の差分同期用） */
export async function getMessagesAfter(
  roomId: string,
  afterId: number
): Promise<ChatMessage[]> {
  const result = await pool.query<MessageRow>(
    `SELECT id, room_id, user_name, comment, created_at
     FROM chat_messages
     WHERE room_id = $1 AND id > $2
     ORDER BY id ASC
     LIMIT 50`,
    [roomId, afterId]
  );
  return result.rows.map(toChatMessage);
}