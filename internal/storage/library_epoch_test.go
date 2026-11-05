package storage

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func TestLibraryEpochIsLocalStableAndChangesOnlyAfterSuccessfulRestore(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	before, err := LibraryEpoch(ctx, db)
	if err != nil || before == "" {
		t.Fatalf("initial epoch=%q err=%v", before, err)
	}
	backup, err := ExportBackup(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := ExportLibrarySnapshot(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	for _, doc := range []BackupDocument{backup, snapshot} {
		for _, table := range doc.Tables {
			if table.Name == "library_runtime" || table.Name == "task_imports" {
				t.Fatalf("portable document includes local runtime table %q", table.Name)
			}
		}
	}
	backup.SchemaVersion++
	if err := RestoreBackup(ctx, db, backup); err == nil {
		t.Fatal("invalid backup restored")
	}
	afterFailed, _ := LibraryEpoch(ctx, db)
	if afterFailed != before {
		t.Fatal("failed restore changed epoch")
	}
	if err := RestoreLibrarySnapshot(ctx, db, snapshot); err != nil {
		t.Fatal(err)
	}
	afterSnapshot, _ := LibraryEpoch(ctx, db)
	if afterSnapshot == before {
		t.Fatal("snapshot restore did not advance epoch")
	}
	backup.SchemaVersion--
	if err := RestoreBackup(ctx, db, backup); err != nil {
		t.Fatal(err)
	}
	afterBackup, _ := LibraryEpoch(ctx, db)
	if afterBackup == afterSnapshot {
		t.Fatal("backup restore did not advance epoch")
	}
}

func TestEntryStateEpochGuardRejectsOldMutationBeforeWriting(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	guid := "epoch-entry"
	_, err = SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/feed", "https://example.com/feed", domain.ParsedFeed{
		Title: "Epoch feed", Format: "rss", Entries: []domain.ParsedEntry{{
			GUID: &guid, Title: "Epoch article", PublishedAt: time.Now().UTC(),
			ContentHash: "epoch-hash", SanitizedHTML: "<p>Epoch</p>", PlainText: "Epoch",
		}},
	}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("entries=%+v err=%v", page, err)
	}
	id := page.Items[0].ID
	epoch, _ := LibraryEpoch(ctx, db)
	document, err := ExportLibrarySnapshot(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	if err := RestoreLibrarySnapshot(ctx, db, document); err != nil {
		t.Fatal(err)
	}
	read := true
	_, err = UpdateEntryState(ctx, db, domain.DefaultProfileID, id, domain.EntryStatePatch{MutationID: "old-epoch", LibraryEpoch: epoch, IsRead: &read})
	if !errors.Is(err, ErrLibraryChanged) {
		t.Fatalf("old epoch error=%v", err)
	}
	var processed int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM processed_mutations WHERE mutation_id = 'old-epoch'").Scan(&processed); err != nil {
		t.Fatal(err)
	}
	if processed != 0 {
		t.Fatal("rejected old mutation was recorded as processed")
	}
	current, _ := LibraryEpoch(ctx, db)
	state, err := UpdateEntryState(ctx, db, domain.DefaultProfileID, id, domain.EntryStatePatch{MutationID: "current-epoch", LibraryEpoch: current, IsRead: &read})
	if err != nil || !state.IsRead {
		t.Fatalf("current epoch state=%+v err=%v", state, err)
	}
	starred := true
	state, err = UpdateEntryState(ctx, db, domain.DefaultProfileID, id, domain.EntryStatePatch{MutationID: "legacy-no-epoch", IsStarred: &starred})
	if err != nil || !state.IsStarred {
		t.Fatalf("legacy state=%+v err=%v", state, err)
	}
}
