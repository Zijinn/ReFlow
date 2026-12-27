package storage

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
)

// Refresh, full-text extraction and restore use the same source of truth.
// A later RSS edit must not discard previously downloaded article text.
const insertSearchRows = `
		INSERT INTO entries_fts (entry_id, title, author, summary, plain_text)
		SELECT e.id, e.title, COALESCE(e.author, ''), COALESCE(e.summary, ''),
			COALESCE(NULLIF(ec.readability_text, ''), ec.plain_text, '')
		FROM entries e LEFT JOIN entry_contents ec ON ec.entry_id = e.id`

// The FTS5 entry_id column is UNINDEXED. Never scan it for a new UUID.
// A batch of edits needs one old-row scan per chunk, not one scan per entry.
// IN selects each final article once even when a feed repeats the same ID.
func writeSearchRows(ctx context.Context, tx *sql.Tx, ids []string, replace bool) error {
	for chunk := range slices.Chunk(ids, 500) {
		params := make([]any, len(chunk))
		for i, id := range chunk {
			params[i] = id
		}
		in := " IN (" + sqlPlaceholders(len(params)) + ")"
		if replace {
			if _, err := tx.ExecContext(ctx, "DELETE FROM entries_fts WHERE entry_id"+in, params...); err != nil {
				return fmt.Errorf("remove stale search rows: %w", err)
			}
		}
		if _, err := tx.ExecContext(ctx, insertSearchRows+" WHERE e.id"+in, params...); err != nil {
			return fmt.Errorf("index refreshed entries: %w", err)
		}
	}
	return nil
}
