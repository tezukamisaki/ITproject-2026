import crypto from 'crypto';
import {
  ChatV2MessageItem,
  insertRoomMessage,
  listRecentRoomMessages,
} from './chatV2MessageModel';
import {
  ChatV2RoomSummary,
  forceCloseRoomById,
  getActiveRoomById,
  insertRoomWithLimit,
  listActiveRooms,
} from './chatV2RoomModel';
import {
  ChatV2SeatInfo,
  ChatV2SeatMember,
  getActiveRoomMembers,
  joinRoomWithSeat,
  releaseSeat,
  verifyAndTouchSeat,
} from './chatV2SeatModel';
import {
  MAX_ACTIVE_ROOMS,
  MAX_SEATS_PER_ROOM,
  validateCreateRoomPayload,
  validateJoinRoomPayload,
  validatePostMessagePayload,
} from './chatV2Validator';

export function hashRoomPassword(plainPassword: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export async function getLobbyRooms(): Promise<ChatV2RoomSummary[]> {
  return listActiveRooms();
}

export async function getRoomDetailForEntry(roomId: number): Promise<ChatV2RoomSummary | null> {
  return getActiveRoomById(roomId);
}

export async function createChatV2Room(
  payload: unknown
): Promise<
  | { ok: true; room: ChatV2RoomSummary }
  | { ok: false; status: number; code: string; message: string }
> {
  const validated = validateCreateRoomPayload(payload);
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: validated.message,
    };
  }

  const passwordHash = hashRoomPassword(validated.data.password);

  const created = await insertRoomWithLimit({
    name: validated.data.name,
    passwordHash,
    durationMinutes: validated.data.durationMinutes,
  });

  if (!created.ok) {
    if (created.code === 'ROOM_LIMIT_EXCEEDED') {
      return {
        ok: false,
        status: 409,
        code: 'ROOM_LIMIT_EXCEEDED',
        message: `開催中のルームが上限（${MAX_ACTIVE_ROOMS}部屋）に達しているため作成できません。`,
      };
    }
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_ROOM_NAME',
      message: '同じ名前のルームがすでに開催中です。別のルーム名を入力してください。',
    };
  }

  return {
    ok: true,
    room: created.room,
  };
}

export async function joinChatV2Room(params: {
  roomId: number;
  payload: unknown;
  clientKey: string;
}): Promise<
  | {
      ok: true;
      room: ChatV2RoomSummary;
      seat: ChatV2SeatInfo;
      members: ChatV2SeatMember[];
      messages: ChatV2MessageItem[];
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      retryAfterSeconds?: number;
    }
> {
  if (!Number.isInteger(params.roomId) || params.roomId <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_ROOM_ID',
      message: 'ルームIDが不正です。',
    };
  }

  const validated = validateJoinRoomPayload(params.payload);
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: validated.message,
    };
  }

  const joined = await joinRoomWithSeat({
    roomId: params.roomId,
    plainPassword: validated.data.password,
    userName: validated.data.userName,
    existingSeatToken: validated.data.seatToken,
    clientKey: params.clientKey,
  });

  if (!joined.ok) {
    if (joined.code === 'AUTH_LOCKED') {
      return {
        ok: false,
        status: 429,
        code: 'AUTH_LOCKED',
        message: `パスワードの誤りが続いたためロックされています。${joined.retryAfterSeconds ?? 30}秒後に再試行してください。`,
        retryAfterSeconds: joined.retryAfterSeconds,
      };
    }
    if (joined.code === 'ROOM_NOT_FOUND') {
      return {
        ok: false,
        status: 404,
        code: 'ROOM_NOT_FOUND',
        message: 'このルームはすでに終了しているか存在しません。',
      };
    }
    if (joined.code === 'ROOM_FULL') {
      return {
        ok: false,
        status: 409,
        code: 'ROOM_FULL',
        message: `このルームは満席（最大${MAX_SEATS_PER_ROOM}名）のため入室できません。`,
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'INVALID_PASSWORD',
      message: 'パスワードが正しくありません。',
    };
  }

  const room = await getActiveRoomById(params.roomId);
  if (!room) {
    return {
      ok: false,
      status: 404,
      code: 'ROOM_NOT_FOUND',
      message: 'このルームはすでに終了しています。',
    };
  }

  const messages = await listRecentRoomMessages(params.roomId);

  return {
    ok: true,
    room,
    seat: joined.seat,
    members: joined.members,
    messages,
  };
}

export async function heartbeatChatV2Seat(params: {
  roomId: number;
  seatToken: string;
}): Promise<
  | {
      ok: true;
      room: ChatV2RoomSummary;
      seatNo: number;
      userName: string;
      members: ChatV2SeatMember[];
      messages: ChatV2MessageItem[];
    }
  | { ok: false; status: number; code: string; message: string }
> {
  const room = await getActiveRoomById(params.roomId);
  if (!room) {
    return {
      ok: false,
      status: 410,
      code: 'ROOM_CLOSED',
      message: 'このルームは終了しました。',
    };
  }

  const verified = await verifyAndTouchSeat(params.roomId, params.seatToken);
  if (!verified.ok) {
    return {
      ok: false,
      status: 401,
      code: 'SEAT_EXPIRED',
      message: '座席の有効期限が切れたか、入室認証が必要です。パスワードを入力して入室してください。',
    };
  }

  const [members, messages] = await Promise.all([
    getActiveRoomMembers(params.roomId),
    listRecentRoomMessages(params.roomId),
  ]);

  return {
    ok: true,
    room,
    seatNo: verified.seatNo,
    userName: verified.userName,
    members,
    messages,
  };
}

export async function postChatV2Message(params: {
  roomId: number;
  payload: unknown;
}): Promise<
  | { ok: true; messageItem: ChatV2MessageItem }
  | { ok: false; status: number; code: string; message: string }
> {
  if (!Number.isInteger(params.roomId) || params.roomId <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_ROOM_ID',
      message: 'ルームIDが不正です。',
    };
  }

  const validated = validatePostMessagePayload(params.payload);
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: validated.message,
    };
  }

  const room = await getActiveRoomById(params.roomId);
  if (!room) {
    return {
      ok: false,
      status: 410,
      code: 'ROOM_CLOSED',
      message: 'このルームは終了したため投稿できません。',
    };
  }

  const verified = await verifyAndTouchSeat(params.roomId, validated.data.seatToken);
  if (!verified.ok) {
    return {
      ok: false,
      status: 401,
      code: 'SEAT_EXPIRED',
      message: '入室認証が無効です。再度パスワードを入力して入室してください。',
    };
  }

  const saved = await insertRoomMessage({
    roomId: params.roomId,
    seatNo: verified.seatNo,
    userName: verified.userName,
    comment: validated.data.comment,
  });

  if (!saved) {
    return {
      ok: false,
      status: 410,
      code: 'ROOM_CLOSED',
      message: 'このルームは終了したため投稿できません。',
    };
  }

  return {
    ok: true,
    messageItem: saved,
  };
}

export async function leaveChatV2Seat(params: {
  roomId: number;
  seatToken: string;
}): Promise<void> {
  if (!Number.isInteger(params.roomId) || params.roomId <= 0) return;
  if (!params.seatToken) return;
  await releaseSeat(params.roomId, params.seatToken);
}

function isValidAdminKey(providedKey: string): boolean {
  const configuredKey = process.env.CHAT_V2_ADMIN_KEY;
  if (!configuredKey || configuredKey.trim().length === 0) {
    return false;
  }
  const a = Buffer.from(providedKey, 'utf8');
  const b = Buffer.from(configuredKey, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export async function adminForceCloseRoom(params: {
  roomId: number;
  adminKey: string;
}): Promise<
  | { ok: true; roomName: string }
  | { ok: false; status: number; code: string; message: string }
> {
  if (!Number.isInteger(params.roomId) || params.roomId <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_ROOM_ID',
      message: 'ルームIDが不正です。',
    };
  }

  if (!process.env.CHAT_V2_ADMIN_KEY || process.env.CHAT_V2_ADMIN_KEY.trim().length === 0) {
    return {
      ok: false,
      status: 503,
      code: 'ADMIN_KEY_NOT_CONFIGURED',
      message: 'サーバー側に管理者キー（CHAT_V2_ADMIN_KEY）が設定されていません。',
    };
  }

  if (!params.adminKey || !isValidAdminKey(params.adminKey)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: '管理者キーが正しくないため操作を拒否しました。',
    };
  }

  const closedRes = await forceCloseRoomById(params.roomId);
  if (!closedRes.closed) {
    return {
      ok: false,
      status: 404,
      code: 'ROOM_NOT_FOUND',
      message: '対象のルームはすでに終了しているか存在しません。',
    };
  }

  return {
    ok: true,
    roomName: closedRes.roomName ?? '',
  };
}