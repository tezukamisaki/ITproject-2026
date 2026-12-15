import http from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { getActiveRoomById } from './chatV2RoomModel';
import { getActiveRoomMembers, verifyAndTouchSeat } from './chatV2SeatModel';

let ioRef: SocketIOServer | null = null;

export function getChatV2RoomChannel(roomId: number): string {
  return `chat_v2:room:${roomId}`;
}

export function attachChatV2Socket(httpServer: http.Server): void {
  const io = new SocketIOServer(httpServer, {
    path: '/socket.io-v2',
  });
  ioRef = io;

  io.on('connection', (socket: Socket) => {
    socket.on(
      'chat_v2:subscribe',
      async (payload: { roomId?: unknown; seatToken?: unknown }) => {
        const roomId = Number(payload?.roomId);
        const seatToken =
          typeof payload?.seatToken === 'string' ? payload.seatToken : '';

        if (!Number.isInteger(roomId) || roomId <= 0 || !seatToken) {
          socket.emit('chat_v2:auth_required', {
            message: '入室認証が必要です。',
          });
          return;
        }

        try {
          const room = await getActiveRoomById(roomId);
          if (!room) {
            socket.emit('chat_v2:room_closed', {
              roomId,
              message: 'このルームは終了しました。',
            });
            return;
          }

          const verified = await verifyAndTouchSeat(roomId, seatToken);
          if (!verified.ok) {
            socket.emit('chat_v2:auth_required', {
              message: '座席の有効期限が切れています。再度入室してください。',
            });
            return;
          }

          await socket.join(getChatV2RoomChannel(roomId));
          const members = await getActiveRoomMembers(roomId);
          io.to(getChatV2RoomChannel(roomId)).emit('chat_v2:members_updated', {
            roomId,
            members,
          });
        } catch {
          // 接続エラー時はクライアントの定期ポーリングが補完する
        }
      }
    );
  });
}

export function emitChatV2NewMessage(roomId: number, messageItem: unknown): void {
  if (!ioRef) return;
  ioRef.to(getChatV2RoomChannel(roomId)).emit('chat_v2:new_message', {
    roomId,
    message: messageItem,
  });
}

export function emitChatV2MembersUpdated(roomId: number, members: unknown): void {
  if (!ioRef) return;
  ioRef.to(getChatV2RoomChannel(roomId)).emit('chat_v2:members_updated', {
    roomId,
    members,
  });
}

export function emitChatV2RoomClosed(roomId: number, reason: string): void {
  if (!ioRef) return;
  ioRef.to(getChatV2RoomChannel(roomId)).emit('chat_v2:room_closed', {
    roomId,
    message: reason,
  });
}