-- A member's private catch-up position in one discussion thread. Posts at or before (seen_at, seen_post_id) count as read.
-- thread_id is "general" or the checkpoint ID, and the checkpoint column lets a removed checkpoint take its cursors with it.
CREATE TABLE discussion_cursors (
  read_id TEXT NOT NULL REFERENCES reads(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  checkpoint_id TEXT REFERENCES checkpoints(id) ON DELETE CASCADE,
  seen_at INTEGER NOT NULL,
  seen_post_id TEXT NOT NULL CHECK (length(seen_post_id) = 36),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (read_id, account_id, thread_id),
  CHECK (thread_id = COALESCE(checkpoint_id, 'general'))
);
CREATE INDEX discussion_cursors_account ON discussion_cursors(account_id);
CREATE INDEX discussion_cursors_checkpoint ON discussion_cursors(checkpoint_id);
