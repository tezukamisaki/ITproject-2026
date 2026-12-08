import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import {
  acquireSeat,
  getRecentMessages,
  insertMessage,
  isValidSeat,
  MAX_SEATS,
  releaseSeat,
  renewSeat,
} from './chatRepository';
import { normalizeRoomId, validatePostPayload } from './chatValidator';

interface SocketData {
  roomId?: string;
  seatToken?: string;
}

export function attachChatSocket(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    transports: ['websocket'],
  });

  io.on('connection', (socket: Socket) => {
    const data = socket.data as SocketData;

    // 入室（席の確保＋最新履歴の取得）
    socket.on(
      'chat:join',
      async (
        payload: { roomId?: unknown } | undefined,
        ack?: (res: Record<string, unknown>) => void
      ) => {
        try {
          const roomId = normalizeRoomId(payload?.roomId);

          // すでに席を持っている場合は一度解放
          if (data.seatToken) {
            await releaseSeat(data.seatToken);
            if (data.roomId) socket.leave(data.roomId);
            data.seatToken = undefined;
            data.roomId = undefined;
          }

          const seat = await acquireSeat(roomId, socket.id);
          if (!seat) {
            ack?.({
              ok: false,
              code: 'ROOM_FULL',
              message: `満席です（上限${MAX_SEATS}人）。少し待ってから再試行してください。`,
            });
            return;
          }

          data.roomId = roomId;
          data.seatToken = seat.seatToken;
          await socket.join(roomId);

          const messages = await getRecentMessages(roomId);
          ack?.({
            ok: true,
            roomId,
            seatToken: seat.seatToken,
            activeCount: seat.activeCount,
            messages,
          });
        } catch (error) {
          console.error('chat:join に失敗しました', error);
          ack?.({ ok: false, message: '入室処理でエラーが発生しました。' });
        }
      }
    );

    // ハートビート（席の有効期限延長）
    socket.on(
      'chat:heartbeat',
      async (ack?: (res: { ok: boolean }) => void) => {
        try {
          if (!data.seatToken || !data.roomId) {
            ack?.({ ok: false });
            return;
          }
          const renewed = await renewSeat(data.seatToken, data.roomId);
          ack?.({ ok: renewed });
        } catch (error) {
          console.error('chat:heartbeat に失敗しました', error);
          ack?.({ ok: false });
        }
      }
    );

    // メッセージ投稿
    socket.on(
      'chat:post',
      async (
        payload: unknown,
        ack?: (res: Record<string, unknown>) => void
      ) => {
        try {
          const validated = validatePostPayload(payload);
          if (!validated.ok) {
            ack?.({ ok: false, message: validated.message });
            return;
          }

          const validSeat = await isValidSeat(
            validated.seatToken,
            validated.roomId
          );
          if (!validSeat) {
            ack?.({
              ok: false,
              code: 'SEAT_EXPIRED',
              message: '入室状態が切れました。再読み込みして入室し直してください。',
            });
            return;
          }

          const saved = await insertMessage(
            validated.roomId,
            validated.userName,
            validated.comment
          );

          io.to(validated.roomId).emit('chat:message', saved);
          ack?.({ ok: true, message: saved });
        } catch (error) {
          console.error('chat:post に失敗しました', error);
          ack?.({ ok: false, message: '送信に失敗しました。' });
        }
      }
    );

    // 切断時に席を解放
    socket.on('disconnect', async () => {
      if (!data.seatToken) return;
      const token = data.seatToken;
      data.seatToken = undefined;
      data.roomId = undefined;
      try {
        await releaseSeat(token);
      } catch (error) {
        console.error('切断時の席解放に失敗しました', error);
      }
    });
  });

  return io;
}