package storage

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func taskImportFixture() TaskImportInput {
	return TaskImportInput{ImportID: "test-import", MapMarkdown: "# 原始主线\r\n## 阶段一\n- [x] 原文  \n",
		Outline: TaskImportOutline{Thread: " 主线 ", Layers: []TaskImportLayer{
			{Title: " 阶段一 ", Tasks: []TaskImportTask{
				{Title: " 完成任务 ", Steps: []TaskImportStep{{Name: " 完成步骤 ", Done: true}}},
			}},
			{Title: "阶段二", Tasks: []TaskImportTask{
				{Title: "混合任务", Steps: []TaskImportStep{{Name: "完成", Done: true}, {Name: "未完成", Done: false}}},
				{Title: "无步骤任务", Steps: []TaskImportStep{}},
			}},
			{Title: "阶段三", Tasks: []TaskImportTask{{Title: "后续任务", Steps: []TaskImportStep{{Name: "后续", Done: false}}}}},
		}}}
}

func assertTaskImportCounts(t *testing.T, db *sql.DB, expected ...int) {
	t.Helper()
	for index, table := range []string{"task_threads", "task_layers", "task_items", "task_assignments", "task_steps", "task_imports"} {
		var count int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != expected[index] {
			t.Fatalf("%s: got %d rows, want %d", table, count, expected[index])
		}
	}
}

func TestTaskImportAtomicTreeAndDerivedState(t *testing.T) {
	ctx := context.Background()
	db := newTaskTestDB(t)
	input := taskImportFixture()
	thread, created, err := ImportTasks(ctx, db, domain.DefaultProfileID, input)
	if err != nil || !created {
		t.Fatalf("first import: created=%v, err=%v", created, err)
	}
	assertTaskImportCounts(t, db, 1, 3, 4, 4, 4, 1)
	if thread.Name != "主线" || thread.MapMarkdown != input.MapMarkdown {
		t.Fatalf("name normalization or source preservation failed: %+v", thread)
	}
	if !reflect.DeepEqual(thread, taskThread(t, ctx, db, thread.ID)) {
		t.Fatal("import response differs from the authoritative stored board")
	}
	if thread.Stats.Total != 4 || thread.Stats.Closed != 1 || thread.Stats.Active != 1 || thread.Stats.Unstarted != 1 || thread.Stats.Locked != 1 || thread.Stats.SlotsClosed != 1 {
		t.Fatalf("wrong derived stats: %+v", thread.Stats)
	}
	if !thread.Layers[0].Unlocked || !thread.Layers[1].Unlocked || thread.Layers[2].Unlocked {
		t.Fatalf("wrong unlock chain: %+v", thread.Layers)
	}
	for index, item := range thread.Items {
		assignment := item.Assignments[0]
		if item.Position != index || item.LayerCount != 1 || assignment.Position != []int{0, 0, 1, 0}[index] {
			t.Fatalf("wrong ordering/assignment: %+v", item)
		}
		if item.Closed != (index == 0) || (item.ClosedAt != "") != (index == 0) || (assignment.ClosedAt != "") != (index == 0) {
			t.Fatalf("wrong closed stamps: %+v", item)
		}
		for stepIndex, step := range assignment.Steps {
			if (step.DoneAt != "") != step.Done || step.Position != stepIndex {
				t.Fatalf("wrong step stamps/order: %+v", step)
			}
		}
	}
	if thread.Items[1].Progress != 50 || thread.Items[2].Closed || thread.Items[2].Assignments[0].Steps == nil {
		t.Fatal("mixed/empty checklists are incorrectly derived")
	}
	replayed, created, err := ImportTasks(ctx, db, domain.DefaultProfileID, input)
	if err != nil || created || !reflect.DeepEqual(thread, replayed) {
		t.Fatalf("replay differs: created=%v err=%v", created, err)
	}
	assertTaskImportCounts(t, db, 1, 3, 4, 4, 4, 1)
	for _, mutate := range []func(*TaskImportInput){
		func(value *TaskImportInput) { value.MapMarkdown += "\n" },
		func(value *TaskImportInput) { value.Outline.Thread += " changed" },
		func(value *TaskImportInput) { value.Outline.Layers[0].Tasks[0].Steps[0].Done = false },
	} {
		changed := taskImportFixture()
		mutate(&changed)
		if _, _, err := ImportTasks(ctx, db, domain.DefaultProfileID, changed); !errors.Is(err, ErrTaskImportConflict) {
			t.Fatalf("changed payload should conflict: %v", err)
		}
	}
	assertTaskImportCounts(t, db, 1, 3, 4, 4, 4, 1)
}

func TestTaskImportValidatesEntireOutlineBeforeWrites(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*TaskImportInput)
	}{
		{"blank ID", func(v *TaskImportInput) { v.ImportID = " \t" }},
		{"long ID", func(v *TaskImportInput) { v.ImportID = strings.Repeat("i", taskImportIDLimit+1) }},
		{"blank thread", func(v *TaskImportInput) { v.Outline.Thread = " " }},
		{"long title", func(v *TaskImportInput) { v.Outline.Thread = strings.Repeat("界", taskTextLimit+1) }},
		{"long source", func(v *TaskImportInput) { v.MapMarkdown = strings.Repeat("界", taskMapLimit+1) }},
		{"invalid UTF8", func(v *TaskImportInput) { v.MapMarkdown = string([]byte{0xff}) }},
		{"no layers", func(v *TaskImportInput) { v.Outline.Layers = []TaskImportLayer{} }},
		{"too many layers", func(v *TaskImportInput) { v.Outline.Layers = make([]TaskImportLayer, taskReorderLimit+1) }},
		{"blank late layer", func(v *TaskImportInput) { v.Outline.Layers[2].Title = " " }},
		{"blank late task", func(v *TaskImportInput) { v.Outline.Layers[2].Tasks[0].Title = " " }},
		{"blank late step", func(v *TaskImportInput) { v.Outline.Layers[2].Tasks[0].Steps[0].Name = " " }},
		{"missing tasks", func(v *TaskImportInput) { v.Outline.Layers[1].Tasks = nil }},
		{"missing steps", func(v *TaskImportInput) { v.Outline.Layers[2].Tasks[0].Steps = nil }},
		{"too many tasks", func(v *TaskImportInput) { v.Outline.Layers[2].Tasks = make([]TaskImportTask, taskReorderLimit+1) }},
		{"too many steps", func(v *TaskImportInput) {
			v.Outline.Layers[2].Tasks[0].Steps = make([]TaskImportStep, taskReorderLimit+1)
		}},
		{"no tasks", func(v *TaskImportInput) {
			v.Outline.Layers = []TaskImportLayer{{Title: "empty", Tasks: []TaskImportTask{}}}
		}},
		{"node budget", func(v *TaskImportInput) {
			step := TaskImportStep{Name: "step"}
			many := make([]TaskImportStep, taskReorderLimit)
			for i := range many {
				many[i] = step
			}
			tasks := make([]TaskImportTask, 20)
			for i := range tasks {
				tasks[i] = TaskImportTask{Title: "task", Steps: many}
			}
			v.Outline.Layers = []TaskImportLayer{{Title: "layer", Tasks: tasks}}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := newTaskTestDB(t)
			input := taskImportFixture()
			tc.mutate(&input)
			_, _, err := ImportTasks(context.Background(), db, domain.DefaultProfileID, input)
			var validation *TaskValidationError
			if !errors.As(err, &validation) || validation.Code() != "invalid_task_import" {
				t.Fatalf("expected import validation, got %v", err)
			}
			assertTaskImportCounts(t, db, 0, 0, 0, 0, 0, 0)
		})
	}
	// A valid edge-case uses rune counts, allows empty layers and no-step tasks,
	// preserves source, and never equates an empty checklist with completion.
	db := newTaskTestDB(t)
	input := TaskImportInput{ImportID: strings.Repeat("界", taskImportIDLimit), MapMarkdown: strings.Repeat("界", taskMapLimit),
		Outline: TaskImportOutline{Thread: strings.Repeat("界", taskTextLimit), Layers: []TaskImportLayer{
			{Title: "empty", Tasks: []TaskImportTask{}},
			{Title: "work", Tasks: []TaskImportTask{{Title: "no steps", Steps: []TaskImportStep{}}}},
		}}}
	thread, _, err := ImportTasks(context.Background(), db, domain.DefaultProfileID, input)
	if err != nil || len(thread.Items) != 1 || thread.Items[0].Closed {
		t.Fatalf("valid boundary rejected/closed: %+v %v", thread, err)
	}
}

func TestTaskImportRollsBackLateWriteAndReceiptFailures(t *testing.T) {
	for _, table := range []string{"task_steps", "task_imports"} {
		t.Run(table, func(t *testing.T) {
			db := newTaskTestDB(t)
			if _, err := db.Exec("CREATE TRIGGER fail_import BEFORE INSERT ON " + table + " BEGIN SELECT RAISE(ABORT, 'injected failure'); END"); err != nil {
				t.Fatal(err)
			}
			if _, _, err := ImportTasks(context.Background(), db, domain.DefaultProfileID, taskImportFixture()); err == nil {
				t.Fatal("injected failure did not fail import")
			}
			assertTaskImportCounts(t, db, 0, 0, 0, 0, 0, 0)
			if _, err := db.Exec("DROP TRIGGER fail_import"); err != nil {
				t.Fatal(err)
			}
			if _, created, err := ImportTasks(context.Background(), db, domain.DefaultProfileID, taskImportFixture()); err != nil || !created {
				t.Fatalf("retry after rollback failed: %v", err)
			}
		})
	}
}

func TestTaskImportReceiptSurvivesReopenAndCascadesOnDelete(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "imports.db")
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	first, _, err := ImportTasks(ctx, db, domain.DefaultProfileID, taskImportFixture())
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	second, created, err := ImportTasks(ctx, db, domain.DefaultProfileID, taskImportFixture())
	if err != nil || created || !reflect.DeepEqual(first, second) {
		t.Fatalf("persistent replay failed: created=%v err=%v", created, err)
	}
	if err := DeleteTaskThread(ctx, db, domain.DefaultProfileID, first.ID); err != nil {
		t.Fatal(err)
	}
	assertTaskImportCounts(t, db, 0, 0, 0, 0, 0, 0)
	third, created, err := ImportTasks(ctx, db, domain.DefaultProfileID, taskImportFixture())
	if err != nil || !created || third.ID == first.ID {
		t.Fatalf("receipt not cleared by cascade: %v", err)
	}
}

func TestTaskImportConcurrentRetriesCreateOneThread(t *testing.T) {
	db := newTaskTestDB(t)
	const callers = 8
	start := make(chan struct{})
	results := make(chan struct {
		thread  domain.TaskThread
		created bool
		err     error
	}, callers)
	var group sync.WaitGroup
	for i := 0; i < callers; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			<-start
			thread, created, err := ImportTasks(context.Background(), db, domain.DefaultProfileID, taskImportFixture())
			results <- struct {
				thread  domain.TaskThread
				created bool
				err     error
			}{thread, created, err}
		}()
	}
	close(start)
	group.Wait()
	close(results)
	createdCount := 0
	var first domain.TaskThread
	for result := range results {
		if result.err != nil {
			t.Fatal(result.err)
		}
		if result.created {
			createdCount++
		}
		if first.ID == "" {
			first = result.thread
		} else if !reflect.DeepEqual(first, result.thread) {
			t.Fatal("concurrent retries returned different threads")
		}
	}
	if createdCount != 1 {
		t.Fatalf("created %d threads, expected 1", createdCount)
	}
	assertTaskImportCounts(t, db, 1, 3, 4, 4, 4, 1)
}
