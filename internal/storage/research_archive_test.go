package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func trashIDForKind(t *testing.T, db *sql.DB, kind string) string {
	t.Helper()
	items, err := ListTrash(context.Background(), db, domain.DefaultProfileID)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.Kind == kind {
			return item.ID
		}
	}
	t.Fatalf("missing %s in trash: %+v", kind, items)
	return ""
}

func TestResearchRecovery(t *testing.T) {
	ctx, db, p := context.Background(), newResearchTestDB(t), domain.DefaultProfileID
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	paper, err := CreateResearchPaper(ctx, db, p, domain.ResearchPaper{Kind: domain.ResearchKindResearch, Title: "Paper"})
	check(err)
	task, err := CreateQuickTask(ctx, db, p, "Check", "Read appendix", "", "2026-09-01", &paper.ID, []string{"review"})
	check(err)
	rec, err := AddResearchRecord(ctx, db, p, ResearchRecord{Kind: "source", PaperID: paper.ID, Title: "Source", Body: "quote"})
	check(err)
	_, err = AddResearchRecord(ctx, db, p, ResearchRecord{Kind: "source", Title: "No owner"})
	if !errors.Is(err, ErrInvalidRecord) {
		t.Fatal(err)
	}
	check(DeleteResearchPaper(ctx, db, p, paper.ID))
	items, err := ListTrash(ctx, db, p)
	check(err)
	if len(items) != 1 || items[0].Title != "Paper" {
		t.Fatal(items)
	}
	if !errors.Is(ResolveTrash(ctx, db, "other", items[0].ID, true), ErrNotFound) {
		t.Fatal("restored across profiles")
	}
	check(ResolveTrash(ctx, db, p, items[0].ID, true))
	got, err := GetQuickTask(ctx, db, p, task.ID)
	check(err)
	if got.PaperID == nil || *got.PaperID != paper.ID {
		t.Fatal("lost link")
	}
	records, err := ListResearchRecords(ctx, db, p)
	check(err)
	if len(records) != 1 || records[0] != rec {
		t.Fatal(records)
	}
	check(DeleteResearchRecord(ctx, db, p, rec.ID))
	check(DeleteResearchPaper(ctx, db, p, paper.ID))
	items, err = ListTrash(ctx, db, p)
	check(err)
	for _, item := range items {
		if item.Kind == "research_records" {
			if ResolveTrash(ctx, db, p, item.ID, true) == nil {
				t.Fatal("missing parent should block restore")
			}
			check(ResolveTrash(ctx, db, p, item.ID, false))
		}
	}
	check(DeleteQuickTask(ctx, db, p, task.ID))
	items, err = ListTrash(ctx, db, p)
	check(err)
	if len(items) != 2 {
		t.Fatal(items)
	}
	for _, item := range items {
		if item.Kind == "quick_tasks" {
			check(ResolveTrash(ctx, db, p, item.ID, true))
		}
	}
	_, err = GetQuickTask(ctx, db, p, task.ID)
	check(err)

	// Delete the task first so its snapshot still contains the paper ID.
	check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, "research_papers"), true))
	for _, restorePaper := range []bool{true, false} {
		check(DeleteQuickTask(ctx, db, p, task.ID))
		check(DeleteResearchPaper(ctx, db, p, paper.ID))
		taskTrash := trashIDForKind(t, db, "quick_tasks")
		if ResolveTrash(ctx, db, p, taskTrash, true) == nil {
			t.Fatal("restoring before the paper would lose a recoverable link")
		}
		check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, "research_papers"), restorePaper))
		check(ResolveTrash(ctx, db, p, taskTrash, true))
		got, err := GetQuickTask(ctx, db, p, task.ID)
		check(err)
		want := task
		if !restorePaper {
			want.PaperID = nil
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("restorePaper=%t: got %+v, want %+v", restorePaper, got, want)
		}
	}
}

func TestPaperFirstTaskRecovery(t *testing.T) {
	for _, order := range []string{"paper first", "tasks first", "purge paper"} {
		t.Run(order, func(t *testing.T) {
			ctx, db, p := context.Background(), newResearchTestDB(t), domain.DefaultProfileID
			check := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			paper, err := CreateResearchPaper(ctx, db, p, domain.ResearchPaper{Kind: domain.ResearchKindResearch, Title: "Original"})
			check(err)
			other, err := CreateResearchPaper(ctx, db, p, domain.ResearchPaper{Kind: domain.ResearchKindResearch, Title: "Other"})
			check(err)
			quick, err := CreateQuickTask(ctx, db, p, "Check", "", "", "2026-09-01", &paper.ID, nil)
			check(err)
			thread, err := CreateTaskThread(ctx, db, p, "Study")
			check(err)
			layer, err := CreateTaskLayer(ctx, db, p, thread.ID, nil)
			check(err)
			createItem := func(title string, linked bool) domain.TaskItem {
				item, err := CreateTaskItem(ctx, db, p, thread.ID, title, layer.ID)
				check(err)
				if linked {
					item, err = UpdateTaskItem(ctx, db, p, item.ID, domain.TaskItemPatch{SetPaperID: true, PaperID: &paper.ID})
					check(err)
				}
				return item
			}
			standalone := createItem("Standalone", true)
			first := createItem("First", true)
			second := createItem("Second", true)
			moved := createItem("Reassigned", true)
			unlinked := createItem("Unlinked", false)
			check(DeleteResearchPaper(ctx, db, p, paper.ID))
			moved, err = UpdateTaskItem(ctx, db, p, moved.ID, domain.TaskItemPatch{SetPaperID: true, PaperID: &other.ID})
			check(err)
			check(DeleteQuickTask(ctx, db, p, quick.ID))
			check(DeleteTaskItem(ctx, db, p, standalone.ID))
			check(DeleteTaskThread(ctx, db, p, thread.ID))
			paperTrash := trashIDForKind(t, db, "research_papers")
			if order != "tasks first" {
				check(ResolveTrash(ctx, db, p, paperTrash, order != "purge paper"))
			}
			for _, kind := range []string{"quick_tasks", "task_threads", "task_items"} {
				check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, kind), true))
			}
			if order == "tasks first" {
				check(ResolveTrash(ctx, db, p, paperTrash, true))
			}
			if order == "purge paper" {
				quick.PaperID, standalone.PaperID, first.PaperID, second.PaperID = nil, nil, nil, nil
			}
			got, err := GetQuickTask(ctx, db, p, quick.ID)
			check(err)
			if !reflect.DeepEqual(got.PaperID, quick.PaperID) {
				t.Error("wrong paper link on quick task")
			}
			for _, want := range []domain.TaskItem{standalone, first, second, moved, unlinked} {
				got, err := GetTaskItem(ctx, db, p, want.ID)
				check(err)
				if !reflect.DeepEqual(got.PaperID, want.PaperID) {
					t.Errorf("wrong paper link on %s", want.Title)
				}
			}
		})
	}
}

func TestPaperRecoverySnapshotScope(t *testing.T) {
	ctx, db, p := context.Background(), newResearchTestDB(t), domain.DefaultProfileID
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	paper, err := CreateResearchPaper(ctx, db, p, domain.ResearchPaper{Kind: domain.ResearchKindResearch, Title: "Original"})
	check(err)
	other, err := CreateResearchPaper(ctx, db, p, domain.ResearchPaper{Kind: domain.ResearchKindResearch, Title: "Other"})
	check(err)
	quick, err := CreateQuickTask(ctx, db, p, "Check", "", "", "2026-09-01", &paper.ID, nil)
	check(err)
	live, err := CreateQuickTask(ctx, db, p, "Moved", "", "", "2026-09-01", &paper.ID, nil)
	check(err)
	check(DeleteResearchPaper(ctx, db, p, paper.ID))
	check(DeleteQuickTask(ctx, db, p, quick.ID))
	_, err = UpdateQuickTask(ctx, db, p, live.ID, domain.QuickTaskPatch{SetPaperID: true, PaperID: &other.ID})
	check(err)

	// Duplicate matching IDs outside the recovery scope and add a broken neighbor.
	taskTrash := trashIDForKind(t, db, "quick_tasks")
	_, err = db.ExecContext(ctx, `INSERT INTO research_trash(id,profile_id,epoch,kind,title,deleted_at,payload)
		SELECT 'foreign','other',epoch,kind,title,deleted_at,payload FROM research_trash WHERE id=?
		UNION ALL SELECT 'old',profile_id,'old',kind,title,deleted_at,payload FROM research_trash WHERE id=?
		UNION ALL SELECT 'broken',profile_id,epoch,kind,title,deleted_at,x'7B' FROM research_trash WHERE id=?`, taskTrash, taskTrash, taskTrash)
	check(err)
	var original []byte
	check(db.QueryRowContext(ctx, `SELECT payload FROM research_trash WHERE id=?`, taskTrash).Scan(&original))
	check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, "research_papers"), true))
	var unchanged int
	check(db.QueryRowContext(ctx, `SELECT count(*) FROM research_trash WHERE id IN ('foreign','old') AND payload=?`, original).Scan(&unchanged))
	if unchanged != 2 {
		t.Fatal("modified a task snapshot from another profile or epoch")
	}
	check(ResolveTrash(ctx, db, p, taskTrash, true))
	for id, want := range map[string]string{quick.ID: paper.ID, live.ID: other.ID} {
		got, err := GetQuickTask(ctx, db, p, id)
		check(err)
		if got.PaperID == nil || *got.PaperID != want {
			t.Errorf("wrong paper link on %s", got.Title)
		}
	}
}

func TestLongTaskRecovery(t *testing.T) {
	ctx, db, p := context.Background(), newResearchTestDB(t), domain.DefaultProfileID
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	thread, err := CreateTaskThread(ctx, db, p, "Study")
	check(err)
	layer, err := CreateTaskLayer(ctx, db, p, thread.ID, nil)
	check(err)
	item, err := CreateTaskItem(ctx, db, p, thread.ID, "Analyse", layer.ID)
	check(err)
	step, err := CreateTaskStep(ctx, db, p, item.Assignments[0].ID, "OLS")
	check(err)
	for _, del := range []func() error{
		func() error { return DeleteTaskStep(ctx, db, p, step.ID) },
		func() error { return DeleteTaskAssignment(ctx, db, p, item.Assignments[0].ID) },
		func() error { return DeleteTaskThread(ctx, db, p, thread.ID) },
		func() error { return DeleteTaskItem(ctx, db, p, item.ID) },
		func() error { return DeleteTaskLayer(ctx, db, p, layer.ID) },
	} {
		check(del())
		items, err := ListTrash(ctx, db, p)
		check(err)
		if len(items) != 1 {
			t.Fatal(items)
		}
		check(ResolveTrash(ctx, db, p, items[0].ID, true))
		_, err = GetTaskStep(ctx, db, p, step.ID)
		check(err)
	}

	kept, err := CreateResearchPaper(ctx, db, p, domain.ResearchPaper{Kind: domain.ResearchKindResearch, Title: "Keep"})
	check(err)
	other, err := CreateTaskItem(ctx, db, p, thread.ID, "Review", layer.ID)
	check(err)
	other, err = UpdateTaskItem(ctx, db, p, other.ID, domain.TaskItemPatch{SetPaperID: true, PaperID: &kept.ID})
	check(err)
	for _, kind := range []string{"task_items", "task_threads"} {
		paper, err := CreateResearchPaper(ctx, db, p, domain.ResearchPaper{Kind: domain.ResearchKindResearch, Title: "Remove"})
		check(err)
		want, err := UpdateTaskItem(ctx, db, p, item.ID, domain.TaskItemPatch{SetPaperID: true, PaperID: &paper.ID})
		check(err)
		if kind == "task_items" {
			check(DeleteTaskItem(ctx, db, p, item.ID))
		} else {
			check(DeleteTaskThread(ctx, db, p, thread.ID))
		}
		check(DeleteResearchPaper(ctx, db, p, paper.ID))
		check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, "research_papers"), false))
		taskTrash := trashIDForKind(t, db, kind)
		if kind == "task_items" {
			check(DeleteTaskThread(ctx, db, p, thread.ID))
			if ResolveTrash(ctx, db, p, taskTrash, true) == nil {
				t.Fatal("missing thread should still block item recovery")
			}
			check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, "task_threads"), true))
		} else {
			check(DeleteResearchPaper(ctx, db, p, kept.ID))
			if ResolveTrash(ctx, db, p, taskTrash, true) == nil {
				t.Fatal("thread recovery should wait for the second paper")
			}
			check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, "research_papers"), true))
		}
		check(ResolveTrash(ctx, db, p, taskTrash, true))
		want.PaperID = nil
		for _, expected := range []domain.TaskItem{want, other} {
			got, err := GetTaskItem(ctx, db, p, expected.ID)
			check(err)
			if !reflect.DeepEqual(got, expected) {
				t.Fatalf("restoring %s: got %+v, want %+v", kind, got, expected)
			}
		}
	}

	// A matching ID owned by another profile must not satisfy the link.
	check(DeleteTaskItem(ctx, db, p, other.ID))
	_, err = db.ExecContext(ctx, `INSERT INTO profiles(id,display_name) VALUES ('other','Other')`)
	check(err)
	_, err = db.ExecContext(ctx, `UPDATE research_papers SET profile_id='other' WHERE id=?`, kept.ID)
	check(err)
	check(ResolveTrash(ctx, db, p, trashIDForKind(t, db, "task_items"), true))
	got, err := GetTaskItem(ctx, db, p, other.ID)
	check(err)
	if got.PaperID != nil {
		t.Fatal("restored a cross-profile paper link")
	}
}

func TestDailyResearchBackup(t *testing.T) {
	ctx, db, dir := context.Background(), newResearchTestDB(t), t.TempDir()
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 9; i++ {
		if err := dailyBackup(ctx, db, dir, start.AddDate(0, 0, i)); err != nil {
			t.Fatal(err)
		}
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 7 || files[0].Name() != "reflow-2026-01-03.json" {
		t.Fatal(err, files)
	}
	b, err := os.ReadFile(filepath.Join(dir, files[0].Name()))
	var doc BackupDocument
	if err != nil || json.Unmarshal(b, &doc) != nil || doc.SchemaVersion != 29 {
		t.Fatal("invalid backup", err)
	}
	for _, table := range doc.Tables {
		if table.Name == "research_trash" {
			t.Fatal("exported local bin")
		}
	}
}
