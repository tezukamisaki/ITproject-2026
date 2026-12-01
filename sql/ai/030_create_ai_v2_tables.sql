-- AI質問アプリ V2 専用テーブル定義（PostgreSQL）

-- 1. 会話（スレッド）管理テーブル
CREATE TABLE IF NOT EXISTS ai_v2_conversations (
  id SERIAL PRIMARY KEY,
  title VARCHAR(100) NOT NULL DEFAULT '新しい会話',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. 会話の往復履歴テーブル（1質問 + 1回答 = 1レコード）
CREATE TABLE IF NOT EXISTS ai_v2_turns (
  id SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES ai_v2_conversations(id) ON DELETE CASCADE,
  user_question TEXT NOT NULL,
  model_answer TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 会話IDごとの履歴取得を高速化するインデックス
CREATE INDEX IF NOT EXISTS idx_ai_v2_turns_conversation_id_id
  ON ai_v2_turns (conversation_id, id);