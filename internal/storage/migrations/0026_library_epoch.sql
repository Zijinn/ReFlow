-- Local runtime generation: never travels in portable backups or cloud snapshots.
CREATE TABLE library_runtime (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    epoch TEXT NOT NULL
) STRICT;
INSERT INTO library_runtime (id, epoch) VALUES (1, lower(hex(randomblob(16))));
