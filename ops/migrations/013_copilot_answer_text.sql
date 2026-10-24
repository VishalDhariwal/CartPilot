-- Ask CartPilot: keep the short answer line of each turn so reopened chats show real answers.
-- Only the one-line answer is stored, never the result rows.
ALTER TABLE copilot_messages ADD COLUMN IF NOT EXISTS answer_text TEXT NULL;
