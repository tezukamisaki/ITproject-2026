import express, { Request, Response } from 'express';
import http from 'http';
import path from 'path';
import { pool } from './db';
import { aiV2ApiRouter, aiV2PageRouter } from './src/apps/ai/v2/aiV2Router';
import { chatApiRouter, chatPageRouter } from './src/apps/chat/chatRouter';
import { attachChatSocket } from './src/apps/chat/chatSocket';
import { chatV2ApiRouter, chatV2PageRouter } from './src/apps/chat_v2/chatV2Router';
import { attachChatV2Socket } from './src/apps/chat_v2/chatV2Socket';

const app = express(); // Expressアプリケーションを作成
const port: number = Number(process.env.PORT) || 3000; // ローカルで使用するポート番号

app.get('/api/db-check', async (_req, res) => {
  try {
    const result = await pool.query('SELECT 1 AS connection_test');
    res.json({
      status: 'ok',
      database: result.rows[0].connection_test === 1 ? 'connected' : 'error',
    });
  } catch (error) {
    console.error('DB接続確認に失敗しました', error);
    res.status(503).json({ status: 'error', database: 'unavailable' });
  }
});

// ------------------------------
// Expressの基本設定
// ------------------------------
app.use(express.json()); // JSON形式のリクエストボディを受け取れるようにする（V2 API用）
app.use(express.urlencoded({ extended: true })); // フォームから送信されたデータを受け取れるようにする
app.use(express.static(path.join(process.cwd(), 'public'))); // CSSや画像などの静的ファイルを公開する
app.set('view engine', 'ejs'); // テンプレートエンジンにEJSを設定
app.set('views', path.join(process.cwd(), 'views')); // EJSファイルを保存するフォルダーを指定

// ------------------------------
// ルーティング
// ------------------------------

// 「/」にアクセスされたときの処理
app.get('/', (req: Request, res: Response): void => {
  res.send('75/25');
});

// AI質問アプリ V2
app.use('/ai/v2', aiV2PageRouter);
app.use('/api/ai/v2', aiV2ApiRouter);

// チャットアプリ
app.use('/chat', chatPageRouter);
app.use('/api/chat', chatApiRouter);

// チャットアプリ V2
app.use('/chat/v2', chatV2PageRouter);
app.use('/api/chat/v2', chatV2ApiRouter);

// ------------------------------
// サーバー起動（HTTP + Socket.IO）
// ------------------------------
const httpServer = http.createServer(app);
attachChatSocket(httpServer);
attachChatV2Socket(httpServer);

httpServer.listen(port, (): void => {
  console.log(`Server started: http://localhost:${port}`);
});