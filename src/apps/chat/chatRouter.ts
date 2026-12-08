import { Router, Request, Response } from 'express';
import {
  getMessagesAfter,
  getRecentMessages,
  MAX_SEATS,
} from './chatRepository';
import {
  MAX_COMMENT_LENGTH,
  MAX_USER_NAME_LENGTH,
  normalizeRoomId,
} from './chatValidator';

export const chatPageRouter = Router();
export const chatApiRouter = Router();

// チャット画面（EJS）
chatPageRouter.get('/', (_req: Request, res: Response): void => {
  res.render('chat', {
    maxSeats: MAX_SEATS,
    maxUserNameLength: MAX_USER_NAME_LENGTH,
    maxCommentLength: MAX_COMMENT_LENGTH,
  });
});

// 履歴取得・差分同期 API
chatApiRouter.get('/messages', async (req: Request, res: Response): Promise<void> => {
  try {
    const roomId = normalizeRoomId(req.query.roomId);
    const afterIdRaw = req.query.afterId;
    const afterId =
      typeof afterIdRaw === 'string' && /^\d+$/.test(afterIdRaw)
        ? Number(afterIdRaw)
        : null;

    const messages =
      afterId !== null
        ? await getMessagesAfter(roomId, afterId)
        : await getRecentMessages(roomId);

    res.json({ ok: true, roomId, messages });
  } catch (error) {
    console.error('チャット履歴の取得に失敗しました', error);
    res.status(500).json({ ok: false, message: '履歴の取得に失敗しました。' });
  }
});