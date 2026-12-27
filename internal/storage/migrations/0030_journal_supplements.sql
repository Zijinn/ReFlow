-- A row is local consent to a specific supplementary provider. This runtime
-- state does not travel in portable backups or sync snapshots.
CREATE TABLE journal_supplements (
    feed_id TEXT PRIMARY KEY REFERENCES feeds(id) ON DELETE CASCADE,
    source_url TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('crossref','wiley','qiushi')),
    enabled_at TEXT NOT NULL,
    last_checked_at TEXT,
    last_success_at TEXT,
    last_error TEXT,
    active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0,1))
) WITHOUT ROWID;
