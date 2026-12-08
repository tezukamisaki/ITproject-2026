export const DEFAULT_ROOM_ID = 'default';
export const MAX_USER_NAME_LENGTH = 20;
export const MAX_COMMENT_LENGTH = 200;
const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export function normalizeRoomId(input: unknown): string {
  if (typeof input !== 'string') return DEFAULT_ROOM_ID;
  const trimmed = input.trim();
  if (!ROOM_ID_PATTERN.test(trimmed)) return DEFAULT_ROOM_ID;
  return trimmed;
}

export function validatePostPayload(
  payload: unknown
):
  | { ok: true; roomId: string; seatToken: string; userName: string; comment: string }
  | { ok: false; message: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, message: '入力形式が不正です。' };
  }

  const { roomId, seatToken, userName, comment } = payload as Record<string, unknown>;

  if (typeof seatToken !== 'string' || seatToken.trim().length === 0) {
    return { ok: false, message: '入室トークンが無効です。再入室してください。' };
  }

  if (typeof userName !== 'string' || typeof comment !== 'string') {
    return { ok: false, message: 'ユーザー名とコメントは文字列で入力してください。' };
  }

  const trimmedName = userName.trim();
  const trimmedComment = comment.trim();

  if (trimmedName.length === 0) {
    return { ok: false, message: 'ユーザー名を入力してください。' };
  }
  if (Array.from(trimmedName).length > MAX_USER_NAME_LENGTH) {
    return {
      ok: false,
      message: `ユーザー名は${MAX_USER_NAME_LENGTH}文字以内で入力してください。`,
    };
  }

  if (trimmedComment.length === 0) {
    return { ok: false, message: 'コメントを入力してください。' };
  }
  if (Array.from(trimmedComment).length > MAX_COMMENT_LENGTH) {
    return {
      ok: false,
      message: `コメントは${MAX_COMMENT_LENGTH}文字以内で入力してください。`,
    };
  }

  return {
    ok: true,
    roomId: normalizeRoomId(roomId),
    seatToken: seatToken.trim(),
    userName: trimmedName,
    comment: trimmedComment,
  };
}