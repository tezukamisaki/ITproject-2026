import { pool } from '../../../db';
import { MAX_RECENT_MESSAGES } from './chatV2Validator';

export interface ChatV2MessageItem {
  id: number;
  roomId: number;
  seatNo: number;
  userName: string;
  comment: string;
  createdAt: string;
}

type MessageRow = {
  id: string | number;
  room_id: string | number;
  seat_no: number;
  user_name: string;
  comment: string;
  created_at: Date | string;
};

function toMessageItem(row: MessageRow): ChatV2MessageItem {
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    seatNo: Number(row.seat_no),
    userName: row.user_name,
    comment: row.comment,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

/** 開催中ルームの最新メッセージ履歴（直近50件を古い順）を取得する */
export async function listRecentRoomMessages(
  roomId: number,
  limit = MAX_RECENT_MESSAGES
): Promise<ChatV2MessageItem[]> {
  const result = await pool.query<MessageRow>(
    `SELECT m.id, m.room_id, m.seat_no, m.user_name, m.comment, m.created_at
     FROM chat_v2_messages m
     INNER JOIN chat_v2_rooms r ON r.id = m.room_id
     WHERE m.room_id = $1
       AND r.status = 'active'
       AND r.expires_at > NOW()
     ORDER BY m.id DESC
     LIMIT $2`,
    [roomId, limit]
  );

  return result.rows.reverse().map(toMessageItem);
}

/** 開催中ルームにメッセージを保存する */
export async function insertRoomMessage(params: {
  roomId: number;
  seatNo: number;
  userName: string;
  comment: string;
}): Promise<ChatV2MessageItem | null> {
  const result = await pool.query<MessageRow>(
    `INSERT INTO chat_v2_messages (room_id, seat_no, user_name, comment)
     SELECT r.id, $2, $3, $4
     FROM chat_v2_rooms r
     WHERE r.id = $1
       AND r.status = 'active'
       AND r.expires_at > NOW()
     RETURNING id, room_id, seat_no, user_name, comment, created_at`,
    [params.roomId, params.seatNo, params.userName, params.comment]
  );

  if (result.rows.length === 0) {
    return null;
  }
  return toMessageItem(result.rows[0]);
}