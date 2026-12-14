package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Only an actual restore starts a fresh period. Echoing archived=false on an
// ordinary edit must not postpone archiving, or change the completion history.
func appendTaskArchivePatch(sets []string, args []any, archived bool) ([]string, []any) {
	if !archived {
		sets = append(sets, "restored_at = CASE WHEN archived = 1 THEN ? ELSE restored_at END")
		args = append(args, formatTime(time.Now()))
	}
	return append(sets, "archived = ?"), append(args, boolToInt(archived))
}

func taskArchiveDays(ctx context.Context, tx *sql.Tx, profileID string) (int, error) {
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT value_json FROM preferences WHERE profile_id = ? AND key = ?`, profileID, PreferenceTaskArchiveDays).Scan(&raw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	var days *int
	if json.Unmarshal([]byte(raw), &days) == nil && days != nil {
		switch *days {
		case 0, 7, 15, 30, 60, 90:
			return *days, nil
		}
	}
	return 15, nil
}

// ArchiveCompletedTasks counts quick tasks and whole threads, never individual cards.
func ArchiveCompletedTasks(ctx context.Context, db *sql.DB, profileID string, now time.Time) (int64, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	days, err := taskArchiveDays(ctx, tx, profileID)
	if err != nil || days == 0 {
		return 0, err
	}
	cutoff := now.Add(-time.Duration(days) * 24 * time.Hour)
	// An inner join excludes empty threads. Keep every card in the result:
	// a single unplaced or open card vetoes the whole thread, even with a stale stamp.
	queries := []struct{ table, query string }{
		{"quick_tasks", `SELECT id, restored_at, completed_at FROM quick_tasks
			WHERE profile_id = ? AND archived = 0 AND completed_at <> ''`},
		{"task_threads", `SELECT t.id, t.restored_at,
			CASE WHEN task_items.profile_id = t.profile_id AND ` + taskItemClosedSQL() + `
			THEN task_items.closed_at ELSE '' END
			FROM task_threads t JOIN task_items ON task_items.thread_id = t.id
			WHERE t.profile_id = ? AND t.archived = 0`},
	}
	var count int64
	for _, q := range queries {
		rows, err := tx.QueryContext(ctx, q.query, profileID)
		if err != nil {
			return 0, err
		}
		eligible := make(map[string]bool)
		for rows.Next() {
			var id, restored, completed string
			if err := rows.Scan(&id, &restored, &completed); err != nil {
				rows.Close()
				return 0, err
			}
			if ok, seen := eligible[id]; !seen || ok {
				eligible[id] = archiveDue(completed, cutoff) && (restored == "" || archiveDue(restored, cutoff))
			}
		}
		if err := rows.Err(); err != nil {
			return 0, err
		}
		for id, due := range eligible {
			if !due {
				continue
			}
			result, err := tx.ExecContext(ctx, `UPDATE `+q.table+` SET archived = 1, updated_at = ?
				WHERE profile_id = ? AND id = ? AND archived = 0`, formatTime(now), profileID, id)
			if err != nil {
				return 0, fmt.Errorf("archive %s: %w", q.table, err)
			}
			n, err := result.RowsAffected()
			if err != nil {
				return 0, err
			}
			count += n
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return count, nil
}

// RFC3339Nano's variable fractional precision makes lexical comparisons unsafe.
func archiveDue(stamp string, cutoff time.Time) bool {
	at, err := time.Parse(time.RFC3339Nano, stamp)
	return err == nil && !at.IsZero() && !at.After(cutoff)
}
