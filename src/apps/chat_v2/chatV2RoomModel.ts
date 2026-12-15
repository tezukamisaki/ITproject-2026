import { pool } from '../../../db';
import { MAX_ACTIVE_ROOMS, SEAT_TIMEOUT_SECONDS } from './chatV2Validator';

export interface ChatV2RoomSummary {
  id: number;
  name: string;
  durationMinutes: number;
  status: 'active' | 'closed';
  createdAt: string;
  expiresAt: string;
  seatedCount: number;
}

type RoomRow = {
  id: string | number;
  name: string;
  duration_minutes: number;
  status: 'active' | 'closed';
  created_at: Date | string;
  expires_at: Date | string;
  seated_count?: string | number;
};

function toRoomSummary(row: RoomRow): ChatV2RoomSummary {
  return {
    id: Number(row.id),
    name: row.name,
    durationMinutes: Number(row.duration_minutes),
    status: row.status,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    expiresAt:
      row.expires_at instanceof Date
        ? row.expires_at.toISOString()
        : String(row.expires_at),
    seatedCount: Number(row.seated_count ?? 0),
  };
}

/** 終了時刻を迎えた開催中ルームを終了状態へ更新する */
export async function closeExpiredRooms(): Promise<void> {
  await pool.query(
    `UPDATE chat_v2_rooms
     SET status = 'closed'
     WHERE status = 'active' AND expires_at <= NOW()`
  );
}

/** 開催中のルーム一覧と現在の着席人数を取得する（パスワード・ハッシュは取得しない） */
export async function listActiveRooms(): Promise<ChatV2RoomSummary[]> {
  await closeExpiredRooms();
  const result = await pool.query<RoomRow>(
    `SELECT
       r.id,
       r.name,
       r.duration_minutes,
       r.status,
       r.created_at,
       r.expires_at,
       COUNT(s.seat_no) AS seated_count
     FROM chat_v2_rooms r
     LEFT JOIN chat_v2_seats s
       ON s.room_id = r.id
      AND s.last_seen_at > NOW() - make_interval(secs => $1)
     WHERE r.status = 'active' AND r.expires_at > NOW()
     GROUP BY r.id, r.name, r.duration_minutes, r.status, r.created_at, r.expires_at
     ORDER BY r.created_at ASC, r.id ASC`,
    [SEAT_TIMEOUT_SECONDS]
  );
  return result.rows.map(toRoomSummary);
}

/** 単一ルームの概要を取得する */
export async function getActiveRoomById(roomId: number): Promise<ChatV2RoomSummary | null> {
  await closeExpiredRooms();
  const result = await pool.query<RoomRow>(
    `SELECT
       r.id,
       r.name,
       r.duration_minutes,
       r.status,
       r.created_at,
       r.expires_at,
       COUNT(s.seat_no) AS seated_count
     FROM chat_v2_rooms r
     LEFT JOIN chat_v2_seats s
       ON s.room_id = r.id
      AND s.last_seen_at > NOW() - make_interval(secs => $2)
     WHERE r.id = $1 AND r.status = 'active' AND r.expires_at > NOW()
     GROUP BY r.id, r.name, r.duration_minutes, r.status, r.created_at, r.expires_at`,
    [roomId, SEAT_TIMEOUT_SECONDS]
  );
  if (result.rows.length === 0) {
    return null;
  }
  return toRoomSummary(result.rows[0]);
}

export type CreateRoomDbResult =
  | { ok: true; room: ChatV2RoomSummary }
  | { ok: false; code: 'ROOM_LIMIT_EXCEEDED' | 'DUPLICATE_ROOM_NAME' };

/** 5部屋上限・開催中同名禁止を守ってルームを原子的に作成する */
export async function insertRoomWithLimit(params: {
  name: string;
  passwordHash: string;
  durationMinutes: number;
}): Promise<CreateRoomDbResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('chat_v2_rooms_create'))`);

    await client.query(
      `UPDATE chat_v2_rooms
       SET status = 'closed'
       WHERE status = 'active' AND expires_at <= NOW()`
    );

    const countResult = await client.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt
       FROM chat_v2_rooms
       WHERE status = 'active' AND expires_at > NOW()`
    );
    if (Number(countResult.rows[0].cnt) >= MAX_ACTIVE_ROOMS) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'ROOM_LIMIT_EXCEEDED' };
    }

    const dupResult = await client.query(
      `SELECT 1
       FROM chat_v2_rooms
       WHERE status = 'active' AND expires_at > NOW() AND name = $1
       LIMIT 1`,
      [params.name]
    );
    if (dupResult.rows.length > 0) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'DUPLICATE_ROOM_NAME' };
    }

    const insertResult = await client.query<RoomRow>(
      `INSERT INTO chat_v2_rooms (name, password_hash, duration_minutes, expires_at)
       VALUES ($1, $2, $3, NOW() + make_interval(mins => $3))
       RETURNING id, name, duration_minutes, status, created_at, expires_at, 0 AS seated_count`,
      [params.name, params.passwordHash, params.durationMinutes]
    );

    await client.query('COMMIT');
    return { ok: true, room: toRoomSummary(insertResult.rows[0]) };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** 管理者操作により指定ルームを即時終了し、座席も全解放する */
export async function forceCloseRoomById(
  roomId: number
): Promise<{ closed: boolean; roomName?: string }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock($1, $2)`, [202602, roomId]);

    const updateRes = await client.query<{ name: string }>(
      `UPDATE chat_v2_rooms
       SET status = 'closed'
       WHERE id = $1 AND status = 'active'
       RETURNING name`,
      [roomId]
    );

    if (updateRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { closed: false };
    }

    await client.query(`DELETE FROM chat_v2_seats WHERE room_id = $1`, [roomId]);

    await client.query('COMMIT');
    return { closed: true, roomName: updateRes.rows[0].name };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}