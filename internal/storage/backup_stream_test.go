package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"github.com/Zijinn/ReFlow/internal/domain"
	"os"
	"path/filepath"
	"testing"
)

func TestPreviousReleaseBackupsRestoreThroughStaging(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "资料库 #100%.db")
	current, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer current.Close()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("database is not at the requested path: %v", err)
	}
	// Build an actual schema-24 database, prior to the local-only migrations
	// and archive flag. The legacy tables carry real subscription and user data.
	old, err := sql.Open("sqlite", filepath.Join(dir, "legacy.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	if _, err = old.Exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT)"); err != nil {
		t.Fatal(err)
	}
	files, err := migrationFiles.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		version, err := migrationVersion(f.Name())
		if err != nil {
			t.Fatal(err)
		}
		if version > 24 {
			continue
		}
		body, err := migrationFiles.ReadFile("migrations/" + f.Name())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := applyMigration(ctx, old, version, f.Name(), string(body)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := old.Exec(`INSERT INTO feeds(id,url,canonical_url,title,format) VALUES('f','https://old.example/rss','https://old.example/rss','Legacy','rss');
   INSERT INTO subscriptions(id,profile_id,feed_id) VALUES('s',?,'f')`, domain.DefaultProfileID); err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(`INSERT INTO quick_tasks(id,profile_id,title) VALUES('legacy',?,'legacy');
		INSERT INTO task_threads(id,profile_id,name,archived) VALUES('legacy',?,'legacy',1)`, domain.DefaultProfileID, domain.DefaultProfileID); err != nil {
		t.Fatal(err)
	}
	snap, err := ExportLibrarySnapshot(ctx, old)
	if err != nil {
		t.Fatal(err)
	}
	if err = RestoreLibrarySnapshot(ctx, current, snap); err != nil {
		t.Fatal(err)
	}
	if err = DeleteSubscription(ctx, current, domain.DefaultProfileID, "f"); err != nil {
		t.Fatal(err)
	}
	file, err := os.CreateTemp(dir, "old-*.json")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if err = WriteBackup(ctx, old, file); err != nil {
		t.Fatal(err)
	}
	staged, err := ReadBackupFile(ctx, file)
	if err != nil || staged.SchemaVersion != 24 {
		t.Fatalf("read v24: %v %v", staged.SchemaVersion, err)
	}
	if err = RestoreBackup(ctx, current, staged); err != nil {
		t.Fatal(err)
	}
	if q, err := GetQuickTask(ctx, current, domain.DefaultProfileID, "legacy"); err != nil || q.Archived {
		t.Fatal(q, err)
	}
	if !taskThread(t, ctx, current, "legacy").Archived {
		t.Fatal("legacy thread lost archive state")
	}
	feeds, err := ListSubscriptions(ctx, current, domain.DefaultProfileID)
	if err != nil || len(feeds) != 1 || feeds[0].Title != "Legacy" {
		t.Fatalf("legacy feed: %+v %v", feeds, err)
	}
	// Malformed staged rows must roll back all table replacements.
	doc, err := ExportBackup(ctx, current)
	if err != nil {
		t.Fatal(err)
	}
	for i := range doc.Tables {
		if doc.Tables[i].Name == "subscriptions" {
			doc.Tables[i].Rows[0] = doc.Tables[i].Rows[0][:1]
		}
	}
	broken, err := os.CreateTemp(dir, "bad-*.json")
	if err != nil {
		t.Fatal(err)
	}
	defer broken.Close()
	if err = json.NewEncoder(broken).Encode(doc); err != nil {
		t.Fatal(err)
	}
	staged, err = ReadBackupFile(ctx, broken)
	if err != nil {
		t.Fatal(err)
	}
	if err = RestoreBackup(ctx, current, staged); err == nil {
		t.Fatal("accepted malformed row")
	}
	feeds, err = ListSubscriptions(ctx, current, domain.DefaultProfileID)
	if err != nil || len(feeds) != 1 || feeds[0].Title != "Legacy" {
		t.Fatalf("rollback lost feed: %+v %v", feeds, err)
	}
}
