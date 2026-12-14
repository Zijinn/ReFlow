package storage

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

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
	task, err := CreateQuickTask(ctx, db, p, "Check", "", "", "", &paper.ID, nil)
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
	if err != nil || json.Unmarshal(b, &doc) != nil || doc.SchemaVersion != 28 {
		t.Fatal("invalid backup", err)
	}
	for _, table := range doc.Tables {
		if table.Name == "research_trash" {
			t.Fatal("exported local bin")
		}
	}
}
