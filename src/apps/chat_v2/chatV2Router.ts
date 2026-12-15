import { Request, Response, Router } from 'express';
import {
  adminForceCloseRoom,
  createChatV2Room,
  getLobbyRooms,
  getRoomDetailForEntry,
  heartbeatChatV2Seat,
  joinChatV2Room,
  leaveChatV2Seat,
  postChatV2Message,
} from './chatV2RoomService';
import { getActiveRoomMembers } from './chatV2SeatModel';
import {
  emitChatV2MembersUpdated,
  emitChatV2NewMessage,
  emitChatV2RoomClosed,
} from './chatV2Socket';
import {
  MAX_ACTIVE_ROOMS,
  MAX_COMMENT_LENGTH,
  MAX_DURATION_MINUTES,
  MAX_PASSWORD_LENGTH,
  MAX_ROOM_NAME_LENGTH,
  MAX_SEATS_PER_ROOM,
  MAX_USER_NAME_LENGTH,
  MIN_DURATION_MINUTES,
  MIN_PASSWORD_LENGTH,
} from './chatV2Validator';

export const chatV2PageRouter = Router();
export const chatV2ApiRouter = Router();

function extractClientKey(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const ip = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : req.ip || 'unknown';
  return ip.slice(0, 64);
}

// チャット v2 ルーム一覧・作成画面（EJS）
chatV2PageRouter.get('/', async (_req: Request, res: Response): Promise<void> => {
  try {
    const rooms = await getLobbyRooms();
    res.render('chat_v2/lobby', {
      rooms,
      maxRooms: MAX_ACTIVE_ROOMS,
      maxSeats: MAX_SEATS_PER_ROOM,
      minDurationMinutes: MIN_DURATION_MINUTES,
      maxDurationMinutes: MAX_DURATION_MINUTES,
      maxRoomNameLength: MAX_ROOM_NAME_LENGTH,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      initialError: null,
    });
  } catch (error) {
    console.error(
      'チャットv2一覧画面の取得に失敗しました:',
      error instanceof Error ? error.message : error
    );
    res.status(503).render('chat_v2/lobby', {
      rooms: [],
      maxRooms: MAX_ACTIVE_ROOMS,
      maxSeats: MAX_SEATS_PER_ROOM,
      minDurationMinutes: MIN_DURATION_MINUTES,
      maxDurationMinutes: MAX_DURATION_MINUTES,
      maxRoomNameLength: MAX_ROOM_NAME_LENGTH,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      initialError: 'ルーム一覧の読み込みに失敗しました。時間をおいて再読み込みしてください。',
    });
  }
});

// チャット v2 個別ルーム画面（EJS：直URLアクセス時も必ずパスワード確認ゲートを通す）
chatV2PageRouter.get('/rooms/:roomId', async (req: Request, res: Response): Promise<void> => {
  const roomId = Number(req.params.roomId);
  if (!Number.isInteger(roomId) || roomId <= 0) {
    res.redirect('/chat/v2');
    return;
  }

  try {
    const room = await getRoomDetailForEntry(roomId);
    res.render('chat_v2/room', {
      roomId,
      room,
      maxSeats: MAX_SEATS_PER_ROOM,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      maxUserNameLength: MAX_USER_NAME_LENGTH,
      maxCommentLength: MAX_COMMENT_LENGTH,
    });
  } catch (error) {
    console.error(
      'チャットv2ルーム画面の取得に失敗しました:',
      error instanceof Error ? error.message : error
    );
    res.status(503).render('chat_v2/room', {
      roomId,
      room: null,
      maxSeats: MAX_SEATS_PER_ROOM,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      maxUserNameLength: MAX_USER_NAME_LENGTH,
      maxCommentLength: MAX_COMMENT_LENGTH,
    });
  }
});

// 開催中ルーム一覧取得 API
chatV2ApiRouter.get('/rooms', async (_req: Request, res: Response): Promise<void> => {
  try {
    const rooms = await getLobbyRooms();
    res.json({ ok: true, rooms, maxRooms: MAX_ACTIVE_ROOMS, maxSeats: MAX_SEATS_PER_ROOM });
  } catch (error) {
    console.error(
      'チャットv2ルーム一覧APIの取得に失敗しました:',
      error instanceof Error ? error.message : error
    );
    res.status(503).json({
      ok: false,
      message: 'ルーム一覧の取得に失敗しました。再試行してください。',
    });
  }
});

// ルーム新規作成 API
chatV2ApiRouter.post('/rooms', async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await createChatV2Room(req.body);
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        message: result.message,
      });
      return;
    }

    res.status(201).json({
      ok: true,
      room: result.room,
    });
  } catch (error) {
    console.error(
      'チャットv2ルームの作成に失敗しました:',
      error instanceof Error ? error.message : error
    );
    res.status(500).json({
      ok: false,
      message: 'ルームの保存に失敗しました。入力内容は保持されていますので再試行してください。',
    });
  }
});

// パスワード照合＋着席確保 API
chatV2ApiRouter.post('/rooms/:roomId/join', async (req: Request, res: Response): Promise<void> => {
  const roomId = Number(req.params.roomId);
  try {
    const result = await joinChatV2Room({
      roomId,
      payload: req.body,
      clientKey: extractClientKey(req),
    });

    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        message: result.message,
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }

    emitChatV2MembersUpdated(roomId, result.members);

    res.json({
      ok: true,
      room: result.room,
      seat: result.seat,
      members: result.members,
      messages: result.messages,
    });
  } catch (error) {
    console.error(
      'チャットv2入室処理に失敗しました:',
      error instanceof Error ? error.message : error
    );
    res.status(500).json({
      ok: false,
      message: '入室処理に失敗しました。時間をおいて再試行してください。',
    });
  }
});

// 着席生存確認（ハートビート）＋ルーム状態・履歴取得 API
chatV2ApiRouter.get('/rooms/:roomId/state', async (req: Request, res: Response): Promise<void> => {
  const roomId = Number(req.params.roomId);
  const seatToken = typeof req.query.seatToken === 'string' ? req.query.seatToken : '';

  if (!Number.isInteger(roomId) || roomId <= 0 || !seatToken) {
    res.status(401).json({
      ok: false,
      code: 'UNAUTHORIZED',
      message: '入室認証が必要です。',
    });
    return;
  }

  try {
    const result = await heartbeatChatV2Seat({ roomId, seatToken });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        message: result.message,
      });
      return;
    }

    res.json({
      ok: true,
      room: result.room,
      seatNo: result.seatNo,
      userName: result.userName,
      members: result.members,
      messages: result.messages,
    });
  } catch (error) {
    console.error(
      'チャットv2状態取得に失敗しました:',
      error instanceof Error ? error.message : error
    );
    res.status(503).json({
      ok: false,
      message: 'ルーム状態の取得に失敗しました。',
    });
  }
});

// メッセージ投稿 API
chatV2ApiRouter.post(
  '/rooms/:roomId/messages',
  async (req: Request, res: Response): Promise<void> => {
    const roomId = Number(req.params.roomId);
    try {
      const result = await postChatV2Message({
        roomId,
        payload: req.body,
      });

      if (!result.ok) {
        res.status(result.status).json({
          ok: false,
          code: result.code,
          message: result.message,
        });
        return;
      }

      emitChatV2NewMessage(roomId, result.messageItem);

      res.status(201).json({
        ok: true,
        message: result.messageItem,
      });
    } catch (error) {
      console.error(
        'チャットv2メッセージ投稿に失敗しました:',
        error instanceof Error ? error.message : error
      );
      res.status(500).json({
        ok: false,
        message: 'メッセージの送信に失敗しました。入力内容は保持されていますので再試行してください。',
      });
    }
  }
);

// 退室・座席解放 API（通常の退室ボタン＆タブ閉鎖 sendBeacon 両対応）
chatV2ApiRouter.post('/rooms/:roomId/leave', async (req: Request, res: Response): Promise<void> => {
  const roomId = Number(req.params.roomId);
  const seatToken =
    req.body && typeof req.body === 'object' && typeof req.body.seatToken === 'string'
      ? req.body.seatToken
      : '';

  try {
    await leaveChatV2Seat({ roomId, seatToken });
    if (Number.isInteger(roomId) && roomId > 0) {
      const members = await getActiveRoomMembers(roomId);
      emitChatV2MembersUpdated(roomId, members);
    }
    res.json({ ok: true });
  } catch {
    res.json({ ok: false });
  }
});

// 管理者強制クローズ API（環境変数 CHAT_V2_ADMIN_KEY による認証必須）
chatV2ApiRouter.post(
  '/admin/rooms/:roomId/close',
  async (req: Request, res: Response): Promise<void> => {
    const roomId = Number(req.params.roomId);
    const headerKey = req.headers['x-admin-key'];
    const adminKey =
      typeof headerKey === 'string'
        ? headerKey
        : req.body && typeof req.body === 'object' && typeof req.body.adminKey === 'string'
          ? req.body.adminKey
          : '';

    try {
      const result = await adminForceCloseRoom({ roomId, adminKey });
      if (!result.ok) {
        res.status(result.status).json({
          ok: false,
          code: result.code,
          message: result.message,
        });
        return;
      }

      emitChatV2RoomClosed(roomId, '管理者によりこのルームは強制終了されました。');

      res.json({
        ok: true,
        message: `ルーム「${result.roomName}」を強制終了しました。`,
      });
    } catch (error) {
      console.error(
        'チャットv2管理者強制クローズに失敗しました:',
        error instanceof Error ? error.message : error
      );
      res.status(500).json({
        ok: false,
        message: '強制終了処理に失敗しました。',
      });
    }
  }
);