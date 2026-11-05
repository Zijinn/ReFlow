package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/Zijinn/ReFlow/internal/storage"
)

func TestLibraryStatusAndStateRestoreConflict(t *testing.T) {
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	guid := "epoch-http"
	_, err = storage.SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/feed", "https://example.com/feed", domain.ParsedFeed{
		Title: "Epoch feed", Format: "rss", Entries: []domain.ParsedEntry{{
			GUID: &guid, Title: "Epoch article", PublishedAt: time.Now().UTC(), ContentHash: "epoch-http",
			SanitizedHTML: "<p>Epoch</p>", PlainText: "Epoch",
		}},
	}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := New(db, slog.New(slog.NewTextHandler(io.Discard, nil)), "")
	status := httptest.NewRecorder()
	app.Handler().ServeHTTP(status, httptest.NewRequest(http.MethodGet, "/api/v1/status", nil))
	var body struct {
		LibraryEpoch string `json:"library_epoch"`
	}
	if err := json.Unmarshal(status.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if status.Code != http.StatusOK || body.LibraryEpoch == "" {
		t.Fatalf("status=%d %s", status.Code, status.Body)
	}
	page, err := storage.ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("entries=%+v err=%v", page, err)
	}
	document, err := storage.ExportLibrarySnapshot(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	if err := storage.RestoreLibrarySnapshot(ctx, db, document); err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(map[string]any{"mutation_id": "old-http", "library_epoch": body.LibraryEpoch, "is_read": true})
	response := httptest.NewRecorder()
	app.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodPatch, "/api/v1/entries/"+page.Items[0].ID+"/state", strings.NewReader(string(payload))))
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "library_changed") {
		t.Fatalf("old request=%d %s", response.Code, response.Body)
	}
}
