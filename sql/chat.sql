-- メッセージ履歴テーブル
CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  room_id VARCHAR(64) NOT NULL DEFAULT 'default',
  user_name VARCHAR(20) NOT NULL,
  comment VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_room_id_id
  ON chat_messages (room_id, id DESC);

-- 定員管理（席）テーブル
CREATE TABLE IF NOT EXISTS chat_seats (
  seat_token VARCHAR(64) PRIMARY KEY,
  room_id VARCHAR(64) NOT NULL DEFAULT 'default',
  socket_id VARCHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_seats_room_expires
  ON chat_seats (room_id, expires_at);