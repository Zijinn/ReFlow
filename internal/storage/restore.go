package storage

import (
	"context"
	"database/sql"
	"fmt"
)

// Portable backups and cloud snapshots intentionally restore different tables.
// Both must rebuild derived data, check references and advance the epoch inside
// the same transaction. Never return a connection with foreign keys disabled.
func restoreLibrary(ctx context.Context, db *sql.DB, kind string, replace func(*sql.Tx) error) error {
	connection, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire restore connection: %w", err)
	}
	defer connection.Close()
	if _, err := connection.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return fmt.Errorf("disable foreign keys for restore: %w", err)
	}
	defer reenableRestoreForeignKeys(connection)
	tx, err := connection.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin %s restore: %w", kind, err)
	}
	defer tx.Rollback()

	if err := replace(tx); err != nil {
		return err
	}
	if err := resetJournalSupplements(ctx, tx); err != nil {
		return err
	}
	if err := sanitizeRestoredPreferences(ctx, tx); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM entries_fts"); err != nil {
		return fmt.Errorf("clear search index: %w", err)
	}
	if _, err := tx.ExecContext(ctx, insertSearchRows); err != nil {
		return fmt.Errorf("rebuild search index: %w", err)
	}
	if err := clearTaskImportReceipts(ctx, tx); err != nil {
		return err
	}
	violations, err := countForeignKeyViolations(ctx, tx)
	if err != nil {
		return err
	}
	if violations > 0 {
		return fmt.Errorf("%s restore would leave %d foreign key violations", kind, violations)
	}
	if err := advanceLibraryEpoch(ctx, tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit %s restore: %w", kind, err)
	}
	return nil
}
