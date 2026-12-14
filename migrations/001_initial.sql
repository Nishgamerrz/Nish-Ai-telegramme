CREATE TABLE IF NOT EXISTS user_consent (
  telegram_user_id TEXT PRIMARY KEY,
  consent_status TEXT NOT NULL DEFAULT 'unset' CHECK (consent_status IN ('unset', 'granted', 'declined')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  telegram_user_id TEXT NOT NULL,
  telegram_chat_id TEXT NOT NULL,
  chat_type TEXT NOT NULL DEFAULT 'private',
  rolling_summary TEXT NOT NULL DEFAULT '',
  summarized_through_id BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (telegram_user_id, telegram_chat_id)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  telegram_user_id TEXT NOT NULL,
  telegram_chat_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  tools_metadata JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_chat_id
  ON chat_messages (telegram_user_id, telegram_chat_id, id);

CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at
  ON chat_messages (created_at);
