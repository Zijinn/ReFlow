package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/Zijinn/ReFlow/internal/secretbox"
	"github.com/Zijinn/ReFlow/internal/storage"
	"github.com/Zijinn/ReFlow/internal/syncadapter"
)

func TestResearchPreviewIsReadOnly(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	db, err := storage.Open(ctx, filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	box, err := secretbox.LoadOrCreate(filepath.Join(dir, "master.key"))
	if err != nil {
		t.Fatal(err)
	}
	add := func(title string) storage.ResearchRecord {
		r, err := storage.AddResearchRecord(ctx, db, domain.DefaultProfileID, storage.ResearchRecord{Kind: "idea", Title: title})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	remove := add("Remote")
	change := add("Both")
	remote, err := storage.ExportLibrarySnapshot(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	if err = storage.DeleteResearchRecord(ctx, db, domain.DefaultProfileID, remove.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("UPDATE research_records SET title='Modified' WHERE id=?", change.ID); err != nil {
		t.Fatal(err)
	}
	add("Local")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Errorf("unexpected write %v", r.Method)
		}
		if err := json.NewEncoder(w).Encode(remote); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	svc := newSyncService(db, NewFeedService(db, nil), box, func(bool) *http.Client { return server.Client() })
	account, err := svc.CreateAccount(ctx, SyncAccountInput{Provider: "webdav", Name: "Preview", Endpoint: server.URL + "/test.json", Credentials: syncadapter.Credentials{Username: "test", Password: "fixture"}, AllowPrivateNetwork: true})
	if err != nil {
		t.Fatal(err)
	}
	diff, err := svc.LibraryDifferences(ctx, account.ID)
	if err != nil || len(diff) != 1 || diff[0] != (LibraryDifference{"research_records", 1, 1, 1}) {
		t.Fatal(diff, err)
	}
	got, err := storage.ListResearchRecords(ctx, db, domain.DefaultProfileID)
	if err != nil || len(got) != 2 {
		t.Fatal(got, err)
	}
	if err = storage.RestoreLibrarySnapshot(ctx, db, remote); err != nil {
		t.Fatal(err)
	}
	bin, err := storage.ListTrash(ctx, db, domain.DefaultProfileID)
	if err != nil || len(bin) != 0 {
		t.Fatal(bin, err)
	}
	diff, err = svc.LibraryDifferences(ctx, account.ID)
	if err != nil || len(diff) != 0 {
		t.Fatal(diff, err)
	}
}
