-- Two opt-ins can share a clock tick. Keep the timestamp for history only.
ALTER TABLE journal_supplements ADD COLUMN grant_id TEXT NOT NULL DEFAULT '';
UPDATE journal_supplements SET grant_id=lower(hex(randomblob(16)));
