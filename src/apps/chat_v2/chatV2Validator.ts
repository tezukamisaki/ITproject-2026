export const MAX_ACTIVE_ROOMS = 5;
export const MAX_SEATS_PER_ROOM = 5;
export const SEAT_TIMEOUT_SECONDS = 30;
export const AUTH_MAX_FAILURES = 5;
export const AUTH_LOCK_SECONDS = 30;

export const MIN_DURATION_MINUTES = 1;
export const MAX_DURATION_MINUTES = 60;
export const MAX_ROOM_NAME_LENGTH = 30;
export const MIN_PASSWORD_LENGTH = 4;
export const MAX_PASSWORD_LENGTH = 50;
export const MAX_USER_NAME_LENGTH = 20;
export const MAX_COMMENT_LENGTH = 200;
export const MAX_RECENT_MESSAGES = 50;

export type ValidatedCreateRoomInput = {
  name: string;
  password: string;
  durationMinutes: number;
};

export function validateCreateRoomPayload(
  payload: unknown
): { ok: true; data: ValidatedCreateRoomInput } | { ok: false; message: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, message: '入力形式が不正です。' };
  }

  const { name, password, durationMinutes } = payload as Record<string, unknown>;

  if (typeof name !== 'string') {
    return { ok: false, message: 'ルーム名を入力してください。' };
  }
  const trimmedName = name.trim();
  if (trimmedName.length === 0) {
    return { ok: false, message: 'ルーム名を入力してください。' };
  }
  if (Array.from(trimmedName).length > MAX_ROOM_NAME_LENGTH) {
    return {
      ok: false,
      message: `ルーム名は${MAX_ROOM_NAME_LENGTH}文字以内で入力してください。`,
    };
  }

  if (typeof password !== 'string') {
    return { ok: false, message: 'パスワードを入力してください。' };
  }
  if (password.trim().length === 0) {
    return { ok: false, message: 'パスワードを入力してください（空白のみは不可）。' };
  }
  const passwordLength = Array.from(password).length;
  if (passwordLength < MIN_PASSWORD_LENGTH || passwordLength > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      message: `パスワードは${MIN_PASSWORD_LENGTH}〜${MAX_PASSWORD_LENGTH}文字で入力してください。`,
    };
  }

  const parsedDuration =
    typeof durationMinutes === 'number'
      ? durationMinutes
      : typeof durationMinutes === 'string' && durationMinutes.trim() !== ''
        ? Number(durationMinutes.trim())
        : NaN;

  if (
    !Number.isInteger(parsedDuration) ||
    parsedDuration < MIN_DURATION_MINUTES ||
    parsedDuration > MAX_DURATION_MINUTES
  ) {
    return {
      ok: false,
      message: `維持時間は${MIN_DURATION_MINUTES}〜${MAX_DURATION_MINUTES}分の整数で入力してください。`,
    };
  }

  return {
    ok: true,
    data: {
      name: trimmedName,
      password,
      durationMinutes: parsedDuration,
    },
  };
}

export type ValidatedJoinRoomInput = {
  password: string;
  userName: string;
  seatToken?: string;
};

export function validateJoinRoomPayload(
  payload: unknown
): { ok: true; data: ValidatedJoinRoomInput } | { ok: false; message: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, message: '入力形式が不正です。' };
  }

  const { password, userName, seatToken } = payload as Record<string, unknown>;

  if (typeof password !== 'string' || password.trim().length === 0) {
    return { ok: false, message: 'パスワードを入力してください。' };
  }
  if (Array.from(password).length > MAX_PASSWORD_LENGTH) {
    return { ok: false, message: 'パスワードが長すぎます。' };
  }

  const rawName = typeof userName === 'string' ? userName.trim() : '';
  const safeName = rawName.length > 0 ? rawName : '匿名';
  if (Array.from(safeName).length > MAX_USER_NAME_LENGTH) {
    return {
      ok: false,
      message: `ユーザー名は${MAX_USER_NAME_LENGTH}文字以内で入力してください。`,
    };
  }

  const validToken =
    typeof seatToken === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(seatToken)
      ? seatToken
      : undefined;

  return {
    ok: true,
    data: {
      password,
      userName: safeName,
      seatToken: validToken,
    },
  };
}

export type ValidatedPostMessageInput = {
  seatToken: string;
  comment: string;
};

export function validatePostMessagePayload(
  payload: unknown
): { ok: true; data: ValidatedPostMessageInput } | { ok: false; message: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, message: '入力形式が不正です。' };
  }

  const { seatToken, comment } = payload as Record<string, unknown>;

  if (typeof seatToken !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(seatToken)) {
    return { ok: false, message: '入室認証が必要です。パスワードを入力して入室してください。' };
  }

  if (typeof comment !== 'string' || comment.trim().length === 0) {
    return { ok: false, message: 'メッセージを入力してください（空白のみは送信できません）。' };
  }

  const trimmedComment = comment.trim();
  if (Array.from(trimmedComment).length > MAX_COMMENT_LENGTH) {
    return {
      ok: false,
      message: `メッセージは${MAX_COMMENT_LENGTH}文字以内で入力してください。`,
    };
  }

  return {
    ok: true,
    data: {
      seatToken,
      comment: trimmedComment,
    },
  };
}