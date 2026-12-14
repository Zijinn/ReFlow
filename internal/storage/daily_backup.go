package storage

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Keep independent, directly importable copies next to this database. Never
// rotate files that don't match the exact date-only writer format.
func RunDailyBackups(ctx context.Context, db *sql.DB, dbPath string, logger *slog.Logger) {
	if dbPath == "" || dbPath == ":memory:" {
		return
	}
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		if err := dailyBackup(ctx, db, dbPath+".backups", time.Now()); err != nil && ctx.Err() == nil {
			logger.Warn("automatic library backup failed", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func dailyBackup(ctx context.Context, db *sql.DB, dir string, now time.Time) error {
	const layout = "reflow-2006-01-02.json"
	target := filepath.Join(dir, now.Format(layout))
	if _, err := os.Stat(target); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	writer := &boundedBackup{file: f, remaining: 500 << 20}
	if err := WriteBackup(ctx, db, writer); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(f.Name(), target); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var names []string
	for _, e := range entries {
		if _, err := time.Parse(layout, e.Name()); err == nil && e.Type().IsRegular() {
			names = append(names, e.Name())
		}
	}
	slices.Sort(names)
	for len(names) > 7 {
		if err := os.Remove(filepath.Join(dir, names[0])); err != nil {
			return err
		}
		names = names[1:]
	}
	return nil
}

type boundedBackup struct {
	file      *os.File
	remaining int
}

func (w *boundedBackup) Write(p []byte) (int, error) {
	if len(p) > w.remaining {
		return 0, errors.New("backup exceeds import limit")
	}
	n, err := w.file.Write(p)
	w.remaining -= n
	return n, err
}
