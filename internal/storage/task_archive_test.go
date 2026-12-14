package storage

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func checkArchiveCount(t *testing.T, db *sql.DB, now time.Time, want int64) {
	t.Helper()
	got, err := ArchiveCompletedTasks(context.Background(), db, domain.DefaultProfileID, now)
	if err != nil || got != want {
		t.Fatalf("archive at %v: got %d, want %d: %v", now, got, want, err)
	}
}

func TestTaskArchiveCycle(t *testing.T) {
	ctx, db, profile := context.Background(), newTaskTestDB(t), domain.DefaultProfileID
	q, err := CreateQuickTask(ctx, db, profile, "quick", "", "", "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	thread := mustThread(t, ctx, db, "long")
	layer := mustLayer(t, ctx, db, thread, nil)
	item := mustItem(t, ctx, db, thread, "card", layer.ID)
	step := mustStep(t, ctx, db, item.Assignments[0].ID, "step")
	if _, err := CompleteTaskAssignment(ctx, db, profile, item.Assignments[0].ID); err != nil {
		t.Fatal(err)
	}
	const period = 15 * 24 * time.Hour
	now := time.Now().UTC().Truncate(time.Second)
	stamp := formatTime(now.Add(-period))
	for _, query := range []string{"UPDATE quick_tasks SET completed_at = ?", "UPDATE task_items SET closed_at = ?", "UPDATE task_assignments SET closed_at = ?", "UPDATE task_steps SET done_at = ?"} {
		if _, err := db.Exec(query, stamp); err != nil {
			t.Fatal(err)
		}
	}
	checkArchiveCount(t, db, now.Add(-time.Nanosecond), 0)
	if _, err := db.Exec(`CREATE TRIGGER fail_archive BEFORE UPDATE ON task_threads BEGIN SELECT RAISE(ABORT, 'rollback'); END`); err != nil {
		t.Fatal(err)
	}
	if n, err := ArchiveCompletedTasks(ctx, db, profile, now); err == nil || n != 0 {
		t.Fatal(n, err)
	}
	if _, err := db.Exec(`DROP TRIGGER fail_archive`); err != nil {
		t.Fatal(err)
	}
	checkArchiveCount(t, db, now, 2)
	checkArchiveCount(t, db, now, 0)
	backup, err := ExportBackup(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	if err := RestoreBackup(ctx, db, backup); err != nil {
		t.Fatal(err)
	}
	if tasks, err := ListQuickTasks(ctx, db, profile); err != nil || len(tasks) != 0 {
		t.Fatal(tasks, err)
	}
	if tasks, err := ListArchivedQuickTasks(ctx, db, profile); err != nil || len(tasks) != 1 || !tasks[0].Archived || !tasks[0].Completed {
		t.Fatal(tasks, err)
	}
	if !taskThread(t, ctx, db, thread).Archived {
		t.Fatal("thread not archived")
	}
	restored, err := UpdateQuickTask(ctx, db, profile, q.ID, domain.QuickTaskPatch{Archived: doneValue(false)})
	if err != nil || restored.Archived || !restored.Completed || restored.CompletedAt != stamp {
		t.Fatal(restored, err)
	}
	if tr, err := UpdateTaskThread(ctx, db, profile, thread, domain.TaskThreadPatch{Archived: doneValue(false)}); err != nil || tr.Archived {
		t.Fatal(tr, err)
	}
	checkArchiveCount(t, db, now.Add(period-time.Nanosecond), 0)
	checkArchiveCount(t, db, time.Now().Add(period), 2)
	open, err := UpdateQuickTask(ctx, db, profile, q.ID, domain.QuickTaskPatch{Completed: doneValue(false)})
	if err != nil || open.Archived || open.Completed {
		t.Fatal(open, err)
	}
	if _, err := UpdateTaskStep(ctx, db, profile, step.ID, domain.TaskStepPatch{Done: doneValue(false)}); err != nil {
		t.Fatal(err)
	}
	if taskThread(t, ctx, db, thread).Archived {
		t.Fatal("reopened thread stayed archived")
	}
	checkArchiveCount(t, db, time.Now().Add(2*period), 0)
}

func TestTaskArchiveRequiresEveryPlacementClosed(t *testing.T) {
	ctx, db := context.Background(), newTaskTestDB(t)
	mustThread(t, ctx, db, "empty")
	for _, kind := range []string{"unplaced", "no steps", "unfinished"} {
		thread := mustThread(t, ctx, db, kind)
		layer := mustLayer(t, ctx, db, thread, nil)
		item := mustItem(t, ctx, db, thread, "done", layer.ID)
		mustStep(t, ctx, db, item.Assignments[0].ID, "done")
		if _, err := CompleteTaskAssignment(ctx, db, domain.DefaultProfileID, item.Assignments[0].ID); err != nil {
			t.Fatal(err)
		}
		switch kind {
		case "unplaced":
			mustItem(t, ctx, db, thread, "unplaced", "")
		case "no steps":
			mustItem(t, ctx, db, thread, "empty", layer.ID)
		case "unfinished":
			mustStep(t, ctx, db, item.Assignments[0].ID, "still open")
		}
	}
	if _, err := db.Exec(`UPDATE task_items SET closed_at = '2020-01-01T00:00:00Z'; UPDATE task_assignments SET closed_at = '2020-01-01T00:00:00Z'`); err != nil {
		t.Fatal(err)
	}
	checkArchiveCount(t, db, time.Now().Add(90*24*time.Hour), 0)
}

func TestTaskArchivePreferenceAndProfile(t *testing.T) {
	ctx, db, profile := context.Background(), newTaskTestDB(t), domain.DefaultProfileID
	if !IsPreferenceKey(PreferenceTaskArchiveDays) {
		t.Fatal("missing archive preference")
	}
	if _, err := db.Exec(`INSERT INTO profiles(id,display_name) VALUES ('other','Other')`); err != nil {
		t.Fatal(err)
	}
	for _, owner := range []string{profile, "other"} {
		q, err := CreateQuickTask(ctx, db, owner, "task", "", "", "", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := UpdateQuickTask(ctx, db, owner, q.ID, domain.QuickTaskPatch{Completed: doneValue(true)}); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	for _, tc := range []struct {
		raw  string
		days int
		want int64
	}{
		{"0", 100, 0}, {"90", 89, 0}, {"60", 59, 0}, {"30", 29, 0}, {"15", 14, 0}, {"1", 14, 0}, {"7", 7, 1},
	} {
		if err := SetPreference(ctx, db, profile, PreferenceTaskArchiveDays, []byte(tc.raw)); err != nil {
			t.Fatal(err)
		}
		checkArchiveCount(t, db, now.Add(time.Duration(tc.days)*24*time.Hour), tc.want)
	}
	if tasks, err := ListQuickTasks(ctx, db, "other"); err != nil || len(tasks) != 1 {
		t.Fatal(tasks, err)
	}
}
