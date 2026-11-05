package storage

import (
	"context"
	"testing"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func TestLibraryRestoreEpochUpdateFailureRollsBack(t *testing.T) {
	for _, kind := range []string{"backup", "snapshot"} {
		for _, failure := range []string{"abort", "ignore", "missing"} {
			t.Run(kind+"/"+failure, func(t *testing.T) {
				ctx := context.Background()
				db := newTaskTestDB(t)
				export, restore := ExportBackup, RestoreBackup
				if kind == "snapshot" {
					export, restore = ExportLibrarySnapshot, RestoreLibrarySnapshot
				}
				document, err := export(ctx, db)
				if err != nil {
					t.Fatal(err)
				}
				original, _, err := ImportTasks(ctx, db, domain.DefaultProfileID, taskImportFixture())
				if err != nil {
					t.Fatal(err)
				}
				before, err := LibraryEpoch(ctx, db)
				if err != nil {
					t.Fatal(err)
				}
				statement := `CREATE TRIGGER fail_epoch BEFORE UPDATE ON library_runtime BEGIN SELECT RAISE(ABORT, 'epoch failure'); END`
				if failure == "ignore" {
					statement = `CREATE TRIGGER fail_epoch BEFORE UPDATE ON library_runtime BEGIN SELECT RAISE(IGNORE); END`
				}
				if failure == "missing" {
					statement = "DELETE FROM library_runtime"
				}
				if _, err := db.Exec(statement); err != nil {
					t.Fatal(err)
				}
				if err := restore(ctx, db, document); err == nil {
					t.Fatal("restore succeeded without updating epoch")
				}
				if failure != "missing" {
					after, err := LibraryEpoch(ctx, db)
					if err != nil || after != before {
						t.Fatalf("failed restore epoch=%q want=%q err=%v", after, before, err)
					}
				} else if _, err := LibraryEpoch(ctx, db); err == nil {
					t.Fatal("failed restore created epoch metadata")
				}
				assertTaskImportCounts(t, db, 1, 3, 4, 4, 4, 1)
				replayed, created, err := ImportTasks(ctx, db, domain.DefaultProfileID, taskImportFixture())
				if err != nil || created || replayed.ID != original.ID {
					t.Fatalf("rollback lost receipt: created=%v err=%v", created, err)
				}
				var enabled int
				if err := db.QueryRow("PRAGMA foreign_keys").Scan(&enabled); err != nil || enabled != 1 {
					t.Fatalf("foreign_keys=%d err=%v", enabled, err)
				}
			})
		}
	}
}
