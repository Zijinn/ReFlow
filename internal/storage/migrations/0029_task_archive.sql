ALTER TABLE quick_tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1) AND (archived = 0 OR completed_at <> ''));
ALTER TABLE quick_tasks ADD COLUMN restored_at TEXT NOT NULL DEFAULT '';
ALTER TABLE task_threads ADD COLUMN restored_at TEXT NOT NULL DEFAULT '';

-- All placement and checklist edits reconcile the item stamp in the same transaction.
CREATE TRIGGER reopen_task_thread AFTER UPDATE OF closed_at ON task_items
WHEN OLD.closed_at <> '' AND NEW.closed_at = ''
BEGIN
    UPDATE task_threads SET archived = 0, restored_at = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = NEW.thread_id AND profile_id = NEW.profile_id AND archived = 1;
END;
