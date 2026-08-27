DELETE FROM inbox_items
WHERE status = 'active' AND id NOT IN (
  SELECT MAX(id)
  FROM inbox_items
  WHERE status = 'active'
  GROUP BY user_id, chat_id
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_one_active_chat
ON inbox_items(user_id, chat_id)
WHERE status = 'active';
