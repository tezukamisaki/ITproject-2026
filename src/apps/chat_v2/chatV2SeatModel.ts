import crypto from 'crypto';
import { pool } from '../../../db';
import {
  AUTH_LOCK_SECONDS,
  AUTH_MAX_FAILURES,
  MAX_SEATS_PER_ROOM,
  SEAT_TIMEOUT_SECONDS,
} from './chatV2Validator';

export interface ChatV2SeatInfo {
  roomId: number;
  seatNo: number;
  seatToken: string;
  userName: string;
}

export interface ChatV2SeatMember {
  seatNo: number;
  userName: string;
}

export type JoinRoomDbResult =
  | { ok: true; seat: ChatV2SeatInfo; members: ChatV2SeatMember[] }
  | {
      ok: false;
      code: 'ROOM_NOT_FOUND' | 'ROOM_FULL' | 'INVALID_PASSWORD' | 'AUTH_LOCKED';
      retryAfterSeconds?: number;
    };

function verifyPasswordHash(plainPassword: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(plainPassword, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

/** 期限切れ座席を削除し、現在の有効メンバー一覧を返す */
export async function getActiveRoomMembers(roomId: number): Promise<ChatV2SeatMember[]> {
  await pool.query(
    `DELETE FROM chat_v2_seats
     WHERE room_id = $1
       AND last_seen_at <= NOW() - make_interval(secs => $2)`,
    [roomId, SEAT_TIMEOUT_SECONDS]
  );

  const result = await pool.query<{ seat_no: number; user_name: string }>(
    `SELECT seat_no, user_name
     FROM chat_v2_seats
     WHERE room_id = $1
     ORDER BY seat_no ASC`,
    [roomId]
  );

  return result.rows.map((r) => ({
    seatNo: Number(r.seat_no),
    userName: r.user_name,
  }));
}

/** パスワード照合と5席以内の着席確保を原子的に行う */
export async function joinRoomWithSeat(params: {
  roomId: number;
  plainPassword: string;
  userName: string;
  existingSeatToken?: string;
  clientKey: string;
}): Promise<JoinRoomDbResult> {
  const attemptKey = `${params.roomId}:${params.clientKey}`;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    // ルーム単位のアドバイザリロック（同時入室でも5席上限を厳密に守る）
    await client.query(`SELECT pg_advisory_xact_lock($1, $2)`, [202602, params.roomId]);

    // 1. 連続失敗ロック確認
    const lockRes = await client.query<{
      fail_count: number;
      remaining_sec: number | null;
    }>(
      `SELECT
         fail_count,
         CASE
           WHEN locked_until IS NOT NULL AND locked_until > NOW()
           THEN CEIL(EXTRACT(EPOCH FROM (locked_until - NOW())))::INT
           ELSE NULL
         END AS remaining_sec
       FROM chat_v2_auth_attempts
       WHERE attempt_key = $1`,
      [attemptKey]
    );

    if (lockRes.rows.length > 0 && lockRes.rows[0].remaining_sec !== null) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        code: 'AUTH_LOCKED',
        retryAfterSeconds: Math.max(1, Number(lockRes.rows[0].remaining_sec)),
      };
    }

    // 2. 期限切れルームを終了更新し、対象ルームが有効か確認
    await client.query(
      `UPDATE chat_v2_rooms
       SET status = 'closed'
       WHERE id = $1 AND status = 'active' AND expires_at <= NOW()`,
      [params.roomId]
    );

    const roomRes = await client.query<{ password_hash: string }>(
      `SELECT password_hash
       FROM chat_v2_rooms
       WHERE id = $1 AND status = 'active' AND expires_at > NOW()`,
      [params.roomId]
    );

    if (roomRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'ROOM_NOT_FOUND' };
    }

    // 3. パスワード照合
    const isPasswordValid = verifyPasswordHash(
      params.plainPassword,
      roomRes.rows[0].password_hash
    );

    if (!isPasswordValid) {
      const prevFails =
        lockRes.rows.length > 0 && lockRes.rows[0].remaining_sec === null
          ? Number(lockRes.rows[0].fail_count)
          : 0;
      const nextFails = prevFails + 1;
      const shouldLock = nextFails >= AUTH_MAX_FAILURES;

      await client.query(
        `INSERT INTO chat_v2_auth_attempts (attempt_key, fail_count, locked_until)
         VALUES (
           $1,
           $2,
           CASE WHEN $3 THEN NOW() + make_interval(secs => $4) ELSE NULL END
         )
         ON CONFLICT (attempt_key) DO UPDATE SET
           fail_count = EXCLUDED.fail_count,
           locked_until = EXCLUDED.locked_until`,
        [attemptKey, shouldLock ? 0 : nextFails, shouldLock, AUTH_LOCK_SECONDS]
      );

      await client.query('COMMIT');
      if (shouldLock) {
        return {
          ok: false,
          code: 'AUTH_LOCKED',
          retryAfterSeconds: AUTH_LOCK_SECONDS,
        };
      }
      return { ok: false, code: 'INVALID_PASSWORD' };
    }

    // 照合成功時は失敗カウントをリセット
    await client.query(`DELETE FROM chat_v2_auth_attempts WHERE attempt_key = $1`, [
      attemptKey,
    ]);

    // 4. 30秒以上応答がない古い座席を解放
    await client.query(
      `DELETE FROM chat_v2_seats
       WHERE room_id = $1
         AND last_seen_at <= NOW() - make_interval(secs => $2)`,
      [params.roomId, SEAT_TIMEOUT_SECONDS]
    );

    const seatsRes = await client.query<{
      seat_no: number;
      seat_token: string;
      user_name: string;
    }>(
      `SELECT seat_no, seat_token, user_name
       FROM chat_v2_seats
       WHERE room_id = $1
       ORDER BY seat_no ASC`,
      [params.roomId]
    );

    // 5. 同一タブ（existingSeatToken）の再入室なら同じ席を再利用
    if (params.existingSeatToken) {
      const existing = seatsRes.rows.find(
        (s) => s.seat_token === params.existingSeatToken
      );
      if (existing) {
        await client.query(
          `UPDATE chat_v2_seats
           SET user_name = $1, last_seen_at = NOW()
           WHERE room_id = $2 AND seat_no = $3`,
          [params.userName, params.roomId, existing.seat_no]
        );

        const members: ChatV2SeatMember[] = seatsRes.rows.map((s) => ({
          seatNo: Number(s.seat_no),
          userName:
            Number(s.seat_no) === Number(existing.seat_no)
              ? params.userName
              : s.user_name,
        }));

        await client.query('COMMIT');
        return {
          ok: true,
          seat: {
            roomId: params.roomId,
            seatNo: Number(existing.seat_no),
            seatToken: existing.seat_token,
            userName: params.userName,
          },
          members,
        };
      }
    }

    // 6. 空き席（1〜5番）を探す
    const occupied = new Set(seatsRes.rows.map((s) => Number(s.seat_no)));
    let freeSeatNo: number | null = null;
    for (let n = 1; n <= MAX_SEATS_PER_ROOM; n++) {
      if (!occupied.has(n)) {
        freeSeatNo = n;
        break;
      }
    }

    if (freeSeatNo === null) {
      await client.query('COMMIT');
      return { ok: false, code: 'ROOM_FULL' };
    }

    const newSeatToken = crypto.randomBytes(24).toString('hex');
    await client.query(
      `INSERT INTO chat_v2_seats (room_id, seat_no, seat_token, user_name, last_seen_at)
       VALUES ($1, $2, $3, $4, NOW())`,
      [params.roomId, freeSeatNo, newSeatToken, params.userName]
    );

    const members: ChatV2SeatMember[] = [
      ...seatsRes.rows.map((s) => ({
        seatNo: Number(s.seat_no),
        userName: s.user_name,
      })),
      { seatNo: freeSeatNo, userName: params.userName },
    ].sort((a, b) => a.seatNo - b.seatNo);

    await client.query('COMMIT');
    return {
      ok: true,
      seat: {
        roomId: params.roomId,
        seatNo: freeSeatNo,
        seatToken: newSeatToken,
        userName: params.userName,
      },
      members,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** 座席トークンを検証し、有効なら生存時刻を更新して席番号を返す */
export async function verifyAndTouchSeat(
  roomId: number,
  seatToken: string
): Promise<{ ok: true; seatNo: number; userName: string } | { ok: false }> {
  await pool.query(
    `DELETE FROM chat_v2_seats
     WHERE room_id = $1
       AND last_seen_at <= NOW() - make_interval(secs => $2)`,
    [roomId, SEAT_TIMEOUT_SECONDS]
  );

  const res = await pool.query<{ seat_no: number; user_name: string }>(
    `UPDATE chat_v2_seats
     SET last_seen_at = NOW()
     WHERE room_id = $1 AND seat_token = $2
     RETURNING seat_no, user_name`,
    [roomId, seatToken]
  );

  if (res.rows.length === 0) {
    return { ok: false };
  }
  return {
    ok: true,
    seatNo: Number(res.rows[0].seat_no),
    userName: res.rows[0].user_name,
  };
}

/** 退室時に座席を即時解放する */
export async function releaseSeat(roomId: number, seatToken: string): Promise<boolean> {
  const res = await pool.query(
    `DELETE FROM chat_v2_seats
     WHERE room_id = $1 AND seat_token = $2`,
    [roomId, seatToken]
  );
  return (res.rowCount ?? 0) > 0;
}