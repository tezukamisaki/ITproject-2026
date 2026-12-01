import { NextFunction, Request, Response, Router } from 'express';
import {
  getConversations,
  getConversationTurns,
  postConversation,
  postMessage,
  renderAiV2Page,
} from './aiV2Controller';

export const aiV2PageRouter = Router();
export const aiV2ApiRouter = Router();

/**
 * 公開停止時の遮断ミドルウェア
 */
function checkAiV2Enabled(req: Request, res: Response, next: NextFunction): void {
  if (process.env.ENABLE_AI_V2 === 'false') {
    if (req.originalUrl.startsWith('/api/')) {
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: '現在 AI質問アプリ V2 は公開を停止しています。',
        },
      });
    } else {
      res.status(503).send('現在 AI質問アプリ V2 は公開を停止しています。');
    }
    return;
  }
  next();
}

aiV2PageRouter.use(checkAiV2Enabled);
aiV2ApiRouter.use(checkAiV2Enabled);

// 画面ルート（/ai/v2 配下）
aiV2PageRouter.get('/', renderAiV2Page);

// APIルート（/api/ai/v2 配下）
aiV2ApiRouter.get('/conversations', getConversations);
aiV2ApiRouter.post('/conversations', postConversation);
aiV2ApiRouter.get('/conversations/:id/turns', getConversationTurns);
aiV2ApiRouter.post('/conversations/:id/messages', postMessage);