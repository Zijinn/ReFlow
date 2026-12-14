ALTER TABLE subscriptions ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1));

CREATE INDEX idx_active_subscriptions_feed ON subscriptions(feed_id, profile_id) WHERE is_archived = 0;

CREATE VIEW active_subscriptions AS SELECT * FROM subscriptions WHERE is_archived = 0;

-- On unsubscribe entry_states records exactly which articles the profile can keep.
-- Another profile may continue receiving new entries from the same feed.
CREATE VIEW library_entry_memberships AS
SELECT e.id AS entry_id, s.profile_id, s.title_override, s.folder_id, s.hide_from_timeline
FROM subscriptions s JOIN entries e ON e.feed_id = s.feed_id
WHERE s.is_archived = 0 OR EXISTS (
    SELECT 1 FROM entry_states state WHERE state.profile_id = s.profile_id AND state.entry_id = e.id
);
