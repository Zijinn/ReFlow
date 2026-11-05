-- Import receipts are local retry metadata, not portable library content.
-- Restores clear them in their transaction before checking foreign keys.
CREATE TABLE task_imports (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    import_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES task_threads(id) ON DELETE CASCADE,
    response_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (profile_id, import_id)
) STRICT;

CREATE INDEX idx_task_imports_thread ON task_imports(thread_id);
