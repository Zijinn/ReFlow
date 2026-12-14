package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/Zijinn/ReFlow/internal/domain"
)

const taskImportRequestFixture = `{"import_id":"http-import","outline":{"thread":"主线","layers":[{"title":"第一层","tasks":[{"title":"完成任务","steps":[{"name":"已完成","done":true}]}]},{"title":"第二层","tasks":[{"title":"无步骤","steps":[]}]}]},"map_markdown":"# 原文\r\n  "}`

func TestTaskImportRoutesCreateReplayConflictAndEvents(t *testing.T) {
	server := newTestServer(t)
	handler := server.Handler()
	events, unsubscribe := server.events.Subscribe()
	defer unsubscribe()
	call := func(body string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/v1/tasks/import", strings.NewReader(body)))
		return recorder
	}
	first := call(taskImportRequestFixture)
	if first.Code != http.StatusCreated {
		t.Fatalf("first import: %d %s", first.Code, first.Body.String())
	}
	var thread domain.TaskThread
	if err := json.Unmarshal(first.Body.Bytes(), &thread); err != nil {
		t.Fatal(err)
	}
	if thread.Name != "主线" || thread.MapMarkdown != "# 原文\r\n  " || thread.Stats.Total != 2 || thread.Stats.Closed != 1 || !thread.Layers[1].Unlocked || !thread.Items[0].Closed || thread.Items[1].Closed {
		t.Fatalf("wrong import tree: %+v", thread)
	}
	select {
	case event := <-events:
		var payload map[string]string
		if err := json.Unmarshal(event.Data, &payload); err != nil {
			t.Fatal(err)
		}
		if event.Type != "tasks.updated" || payload["thread_id"] != thread.ID {
			t.Fatalf("wrong event: %+v", event)
		}
	default:
		t.Fatal("committed import did not publish tasks.updated")
	}
	// JSON formatting/key order is not payload identity; typed canonical fields are.
	reordered := `{"map_markdown":"# 原文\r\n  ", "outline":{"layers":[{"tasks":[{"steps":[{"done":true,"name":"已完成"}],"title":"完成任务"}],"title":"第一层"},{"tasks":[{"steps":[],"title":"无步骤"}],"title":"第二层"}],"thread":"主线"},"import_id":"http-import"}`
	replay := call(reordered)
	if replay.Code != http.StatusOK || replay.Body.String() != first.Body.String() {
		t.Fatalf("replay: %d %s", replay.Code, replay.Body.String())
	}
	for _, body := range []string{
		strings.Replace(taskImportRequestFixture, "主线", "changed", 1),
		strings.Replace(taskImportRequestFixture, `"done":true`, `"done":false`, 1),
		strings.Replace(taskImportRequestFixture, `# 原文`, `# changed`, 1),
	} {
		conflict := call(body)
		if conflict.Code != http.StatusConflict || problemCode(t, conflict) != "import_id_conflict" {
			t.Fatalf("conflict: %d %s", conflict.Code, conflict.Body.String())
		}
	}
	select {
	case event := <-events:
		t.Fatalf("replay/conflict emitted mutation event: %+v", event)
	default:
	}
	var count int
	if err := server.db.QueryRowContext(context.Background(), "SELECT COUNT(*) FROM task_threads").Scan(&count); err != nil || count != 1 {
		t.Fatalf("duplicate threads=%d err=%v", count, err)
	}
	board := httptest.NewRecorder()
	handler.ServeHTTP(board, httptest.NewRequest(http.MethodGet, "/api/v1/tasks/threads", nil))
	var listed struct {
		Items []domain.TaskThread `json:"items"`
	}
	if board.Code != http.StatusOK {
		t.Fatal(board.Body.String())
	}
	if err := json.Unmarshal(board.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Items) != 1 || !reflect.DeepEqual(listed.Items[0], thread) {
		t.Fatal("import tree differs from authoritative GET")
	}
}

func TestTaskImportRoutesRejectMalformedAndMissingFields(t *testing.T) {
	client := newTaskClient(t)
	for _, body := range []string{
		"", "null", "[]", "{}", "{", taskImportRequestFixture + " {}",
		strings.Replace(taskImportRequestFixture, `"import_id":"http-import",`, "", 1),
		strings.Replace(taskImportRequestFixture, `"import_id":"http-import"`, `"import_id":null`, 1),
		strings.Replace(taskImportRequestFixture, `"import_id":"http-import"`, `"import_id":3`, 1),
		strings.Replace(taskImportRequestFixture, `"map_markdown":"# 原文\r\n  "`, `"map_markdown":null`, 1),
		strings.Replace(taskImportRequestFixture, `,"map_markdown":"# 原文\r\n  "`, "", 1),
		`{"import_id":"a","outline":null,"map_markdown":""}`,
		`{"import_id":"a","outline":{"thread":"a","layers":null},"map_markdown":""}`,
		`{"import_id":"a","outline":{"thread":"a","layers":[]},"map_markdown":""}`,
		strings.Replace(taskImportRequestFixture, `"thread":"主线",`, "", 1),
		strings.Replace(taskImportRequestFixture, `"thread":"主线"`, `"thread":null`, 1),
		strings.Replace(taskImportRequestFixture, `"title":"第一层",`, "", 1),
		strings.Replace(taskImportRequestFixture, `"title":"第一层"`, `"title":" "`, 1),
		strings.Replace(taskImportRequestFixture, `"title":"无步骤",`, "", 1),
		strings.Replace(taskImportRequestFixture, `"steps":[]`, `"steps":null`, 1),
		strings.Replace(taskImportRequestFixture, `,"steps":[]`, "", 1),
		strings.Replace(taskImportRequestFixture, `"name":"已完成",`, "", 1),
		strings.Replace(taskImportRequestFixture, `,"done":true`, "", 1),
		strings.Replace(taskImportRequestFixture, `"done":true`, `"done":null`, 1),
		strings.Replace(taskImportRequestFixture, `"done":true`, `"done":"true"`, 1),
		strings.Replace(taskImportRequestFixture, `"done":true`, `"done":1`, 1),
		strings.Replace(taskImportRequestFixture, `"done":true`, `"done":true,"extra":1`, 1),
		strings.Replace(taskImportRequestFixture, `"title":"无步骤"`, `"title":"`+strings.Repeat("界", 501)+`"`, 1),
		strings.Replace(taskImportRequestFixture, `# 原文\r\n  `, strings.Repeat("界", 20001), 1),
	} {
		recorder := client.do(http.MethodPost, "/api/v1/tasks/import", body)
		if recorder.Code != http.StatusBadRequest || problemCode(t, recorder) != "invalid_task_import" {
			t.Fatalf("invalid body %q: %d %s", body, recorder.Code, recorder.Body.String())
		}
	}
	if len(client.threads()) != 0 {
		t.Fatal("invalid request left a partial tree")
	}
	// A required boolean with value false must be accepted, not mistaken for absent.
	var thread domain.TaskThread
	client.call(http.StatusCreated, http.MethodPost, "/api/v1/tasks/import", strings.Replace(taskImportRequestFixture, `"done":true`, `"done":false`, 1), &thread)
	if thread.Items[0].Closed || thread.Items[0].Assignments[0].Steps[0].DoneAt != "" {
		t.Fatal("done:false incorrectly completed the step")
	}
}

func TestTaskImportRoutesBoundBodySize(t *testing.T) {
	client := newTaskClient(t)
	recorder := client.do(http.MethodPost, "/api/v1/tasks/import", `{"map_markdown":"`+strings.Repeat("x", maxJSONBodyBytes)+`"}`)
	if recorder.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body: %d %s", recorder.Code, recorder.Body.String())
	}
	if len(client.threads()) != 0 {
		t.Fatal("oversized request left a tree")
	}
}

func TestTaskImportRoutesRollbackDoesNotPublish(t *testing.T) {
	server := newTestServer(t)
	if _, err := server.db.Exec(`CREATE TRIGGER fail_import BEFORE INSERT ON task_imports BEGIN SELECT RAISE(ABORT, 'injected failure'); END`); err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := server.events.Subscribe()
	defer unsubscribe()
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/v1/tasks/import", strings.NewReader(taskImportRequestFixture)))
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("expected rollback error, got %d %s", recorder.Code, recorder.Body.String())
	}
	select {
	case event := <-events:
		t.Fatalf("failed import published event: %+v", event)
	default:
	}
	var count int
	if err := server.db.QueryRow("SELECT COUNT(*) FROM task_threads").Scan(&count); err != nil || count != 0 {
		t.Fatalf("failed import left %d threads: %v", count, err)
	}
}
