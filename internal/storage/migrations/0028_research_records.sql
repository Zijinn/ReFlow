CREATE TABLE research_records (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  paper_id TEXT REFERENCES research_papers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('idea','source','version','submission','review')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  entry_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX research_records_paper ON research_records(profile_id,paper_id,created_at);

-- Local only. Neither portable backups nor cloud documents may supply recovery SQL data.
CREATE TABLE research_trash (
  id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, epoch TEXT NOT NULL,
  kind TEXT NOT NULL, title TEXT NOT NULL, deleted_at TEXT NOT NULL, payload BLOB NOT NULL
);
CREATE INDEX research_trash_date ON research_trash(profile_id,epoch,deleted_at);
