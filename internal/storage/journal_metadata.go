package storage

import (
	"context"
	"database/sql"
	"fmt"
	"github.com/Zijinn/ReFlow/internal/domain"
)

// Upgrade in place. Entry IDs, existing DOI values, tags, notes, read states
// and timestamps remain untouched. Never merge historical records here.
func backfillJournalMetadata(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = repairJournalMetadata(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

func repairJournalMetadata(ctx context.Context, tx *sql.Tx) error {
	// Bounded keyset batches avoid loading full texts or holding open rows
	// across writes to the same table.
	last := ""
	for {
		rows, err := tx.QueryContext(ctx, `SELECT id,canonical_url FROM entries WHERE id>? AND (doi IS NULL OR doi='')
   AND (canonical_url LIKE 'http%://%doi.org/%' OR canonical_url LIKE 'http%://link.springer.com/article/%')
   ORDER BY id LIMIT 500`, last)
		if err != nil {
			return err
		}
		type fix struct{ id, doi string }
		var batch []fix
		count := 0
		for rows.Next() {
			var raw string
			if err := rows.Scan(&last, &raw); err != nil {
				rows.Close()
				return err
			}
			count++
			if doi := domain.ArticleDOI(raw); doi != "" {
				batch = append(batch, fix{last, doi})
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		for _, v := range batch {
			if _, err = tx.ExecContext(ctx, `UPDATE entries SET doi=? WHERE id=? AND (doi IS NULL OR doi='')`, v.doi, v.id); err != nil {
				return fmt.Errorf("repair journal DOI: %w", err)
			}
		}
		if count < 500 {
			break
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT f.id, f.url, COALESCE(f.site_url,''), COUNT(e.id),
   COUNT(NULLIF(e.doi,'')) FROM feeds f LEFT JOIN entries e ON e.feed_id=f.id
   WHERE f.content_kind='general' GROUP BY f.id`)
	if err != nil {
		return err
	}
	var promote []string
	for rows.Next() {
		var id, raw, site string
		var total, dois int
		if err := rows.Scan(&id, &raw, &site, &total, &dois); err != nil {
			rows.Close()
			return err
		}
		if domain.HasJournalDOIs(dois, total) || domain.DetectContentKind(raw, &site, nil) == domain.ContentKindLiterature {
			promote = append(promote, id)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, id := range promote {
		if _, err = tx.ExecContext(ctx, "UPDATE feeds SET content_kind='literature' WHERE id=? AND content_kind='general'", id); err != nil {
			return err
		}
	}
	return nil
}

func resetJournalSupplements(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM journal_supplements"); err != nil {
		return err
	}
	return repairJournalMetadata(ctx, tx)
}
