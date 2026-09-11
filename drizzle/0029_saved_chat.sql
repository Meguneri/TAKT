ALTER TABLE chats ADD COLUMN saved_owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_saved_owner
  ON chats(saved_owner_id) WHERE saved_owner_id IS NOT NULL;
