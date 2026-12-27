package service

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/Zijinn/ReFlow/internal/feed"
	"github.com/Zijinn/ReFlow/internal/storage"
)

const testJournalFeed = "https://link.springer.com/search.rss?facet-content-type=Article&facet-journal-id=10887"

func TestRefreshSupplementConsentRepeatAndRecovery(t *testing.T) {
	ctx := context.Background()
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "case.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const profile = domain.DefaultProfileID
	tag := "primary-validator"
	f, err := storage.SaveNewFeed(ctx, db, profile, testJournalFeed, testJournalFeed, domain.ParsedFeed{Format: "rss", Title: "Journal"}, &tag, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	s := NewFeedService(db, nil)
	calls := 0
	status := 503
	ready := false
	fixture := func(_ context.Context, raw string, v feed.Validators) (feed.FetchResult, error) {
		if raw == testJournalFeed {
			if ready {
				const primary = `<rss version="2.0"><channel><title>Journal</title><link>https://link.springer.com</link><description>Test</description>
     <item><title>Primary article</title><guid>official-1</guid><link>https://link.springer.com/article/10.1007/s10887-025-0001</link><description>Rich text</description></item>
     </channel></rss>`
				return feed.FetchResult{URL: raw, Body: []byte(primary)}, nil
			}
			return feed.FetchResult{}, &feed.FetchError{Code: "http_error", StatusCode: status, Temporary: status >= 500, Err: errors.New("test upstream")}
		}
		if !strings.HasPrefix(raw, "https://api.crossref.org/journals/1381-4338/works?") || v.ETag != nil {
			t.Fatal("wrong supplement or leaked validators", raw)
		}
		calls++
		const body = `{"status":"ok","message":{"items":[{"title":["Supplement article"],"ISSN":["1381-4338"],"type":"journal-article","published-online":{"date-parts":[[2025,3,20]]},"DOI":"10.1007/s10887-025-0001"}]}}`
		return feed.FetchResult{URL: raw, Body: []byte(body)}, nil
	}
	if _, err = s.refreshFeed(ctx, f.ID, fixture); err == nil || calls != 0 {
		t.Fatal("default must stay off", err, calls)
	}
	yes := true
	if _, err = storage.UpdateSubscription(ctx, db, profile, f.ID, domain.SubscriptionPatch{SupplementEnabled: &yes}); err != nil {
		t.Fatal(err)
	}
	status = 403
	if _, err = s.refreshFeed(ctx, f.ID, fixture); err == nil || calls != 0 {
		t.Fatal("authorization error must not fetch another host", err, calls)
	}
	status = 503
	if n, err := s.refreshFeed(ctx, f.ID, fixture); err != nil || n != 1 || calls != 1 {
		t.Fatal("substitute", n, err, calls)
	}
	if n, err := s.refreshFeed(ctx, f.ID, fixture); err != nil || n != 0 || calls != 1 {
		t.Fatal("cooldown", n, err, calls)
	}
	current, err := storage.GetFeed(ctx, db, f.ID)
	if err != nil || current.FailureCount == 0 || current.URL != testJournalFeed || current.ETag == nil || *current.ETag != tag {
		t.Fatalf("primary status lost: %+v, %v", current, err)
	}
	page, err := storage.ListEntries(ctx, db, domain.EntryFilter{FeedID: f.ID})
	if err != nil || len(page.Items) != 1 {
		t.Fatal(err, len(page.Items))
	}
	id := page.Items[0].ID
	if _, err = storage.UpdateEntryState(ctx, db, profile, id, domain.EntryStatePatch{MutationID: "test-status", IsRead: &yes, IsStarred: &yes, IsReadLater: &yes}); err != nil {
		t.Fatal(err)
	}
	if _, err = storage.CreateEntryAnnotation(ctx, db, profile, id, domain.EntryAnnotation{Style: "highlight", Quote: "article", Note: "preserve"}); err != nil {
		t.Fatal(err)
	}
	ready = true
	if n, err := s.refreshFeed(ctx, f.ID, fixture); err != nil || n != 0 {
		t.Fatal("enrich existing", err, n)
	}
	page, err = storage.ListEntries(ctx, db, domain.EntryFilter{FeedID: f.ID})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != id || page.Items[0].Title != "Primary article" || !page.Items[0].State.IsRead || !page.Items[0].State.IsStarred || !page.Items[0].State.IsReadLater {
		t.Fatalf("history changed: %+v, %v", page, err)
	}
	notes, err := storage.ListEntryAnnotations(ctx, db, profile, id)
	if err != nil || len(notes) != 1 || notes[0].Note != "preserve" {
		t.Fatal("lost note", err)
	}
	subs, err := storage.ListSubscriptions(ctx, db, profile)
	if err != nil || subs[0].FailureCount != 0 || subs[0].Supplement.Active || !subs[0].Supplement.Enabled {
		t.Fatal("did not return to primary", err, subs)
	}
}

func TestStalePrimaryWindow(t *testing.T) {
	now := time.Now()
	old := domain.ParsedEntry{PublishedAt: now.Add(-181 * 24 * time.Hour)}
	if !stalePrimary([]domain.ParsedEntry{old}, now) || stalePrimary([]domain.ParsedEntry{old, {PublishedAt: now}}, now) {
		t.Fatal("uses newest timestamp")
	}
}
