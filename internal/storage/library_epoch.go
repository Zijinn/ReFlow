package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// ErrLibraryChanged prevents an offline mutation created before a restore from
// overwriting the restored entry state. The check runs inside the write lock.
var ErrLibraryChanged = errors.New("the library has been replaced since this mutation was created")

// LibraryEpoch is installation-local runtime state, not portable library content.
func LibraryEpoch(ctx context.Context, db *sql.DB) (string, error) {
	return libraryEpoch(ctx, db)
}

func libraryEpoch(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}) (string, error) {
	var epoch string
	if err := db.QueryRowContext(ctx, "SELECT epoch FROM library_runtime WHERE id = 1").Scan(&epoch); err != nil {
		return "", fmt.Errorf("read library epoch: %w", err)
	}
	return epoch, nil
}

// advanceLibraryEpoch is called within the same transaction as a successful
// restore. A rollback leaves both the content and its epoch unchanged.
func advanceLibraryEpoch(ctx context.Context, tx *sql.Tx) error {
	if exists, err := tableExists(ctx, tx, "research_trash"); err != nil {
		return err
	} else if exists {
		if _, err := tx.ExecContext(ctx, "DELETE FROM research_trash"); err != nil {
			return err
		}
	}
	result, err := tx.ExecContext(ctx, "UPDATE library_runtime SET epoch = lower(hex(randomblob(16))) WHERE id = 1")
	if err != nil {
		return fmt.Errorf("advance library epoch: %w", err)
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("verify library epoch update: %w", err)
	}
	if updated != 1 {
		return errors.New("advance library epoch: local runtime metadata was not updated")
	}
	return nil
}

// Restore disables FK enforcement while replacing tables, so ON DELETE CASCADE
// cannot remove task import receipts. They must not reference restored threads.
func clearTaskImportReceipts(ctx context.Context, tx *sql.Tx) error {
	if exists, err := tableExists(ctx, tx, "task_imports"); err != nil {
		return err
	} else if exists {
		if _, err := tx.ExecContext(ctx, "DELETE FROM task_imports"); err != nil {
			return fmt.Errorf("clear task import receipts: %w", err)
		}
	}
	return nil
}
