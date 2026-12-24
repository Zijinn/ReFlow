package storage

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func TestUnsubscribePreservesReadingHistory(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	folder, err := EnsureFolder(ctx, db, domain.DefaultProfileID, nil, "Research")
	if err != nil {
		t.Fatal(err)
	}
	folderFilter := domain.EntryFilter{FolderID: folder.ID}
	guid := "fts-entry"
	entryURL := "https://example.com/fts-entry"
	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/feed", "https://example.com/feed", domain.ParsedFeed{
		Title: "FTS feed", Format: "rss", Entries: []domain.ParsedEntry{{
			GUID: &guid, CanonicalURL: &entryURL, Title: "Searchable article",
			PublishedAt: time.Now().UTC(), ContentHash: "fts-hash",
			SanitizedHTML: "<p>searchable body</p>", PlainText: "searchable body",
		}},
	}, nil, nil, &folder.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID, FeedID: created.ID, Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("list entries: %+v, %v", page, err)
	}
	entryID := page.Items[0].ID
	starred := true
	if _, err := UpdateEntryState(ctx, db, domain.DefaultProfileID, entryID, domain.EntryStatePatch{MutationID: "save", IsStarred: &starred}); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateEntryAnnotation(ctx, db, domain.DefaultProfileID, entryID, domain.EntryAnnotation{Style: "highlight", Quote: "searchable", Note: "keep this note"}); err != nil {
		t.Fatal(err)
	}
	if err := DeleteSubscription(ctx, db, domain.DefaultProfileID, created.ID); err != nil {
		t.Fatal(err)
	}
	if list, err := ListSubscriptions(ctx, db, domain.DefaultProfileID); err != nil || len(list) != 0 {
		t.Fatalf("active subscriptions: %v %v", list, err)
	}
	if page, err := ListEntries(ctx, db, folderFilter); err != nil || len(page.Items) != 0 {
		t.Errorf("folder after unsubscribe: %+v %v", page, err)
	}
	if n, err := MarkEntriesRead(ctx, db, folderFilter); err != nil || n != 0 {
		t.Errorf("folder marked %d archived entries read: %v", n, err)
	}
	page, err = ListEntries(ctx, db, domain.EntryFilter{})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != entryID || page.Items[0].State.IsRead {
		t.Fatalf("expected unread article in library after unsubscribe: %+v %v", page, err)
	}
	if _, err := db.Exec("UPDATE feeds SET next_check_at=NULL"); err != nil {
		t.Fatal(err)
	}
	if due, err := ListDueFeeds(ctx, db, 10); err != nil || len(due) != 0 {
		t.Fatalf("archived feed scheduled: %v %v", due, err)
	}
	page, err = ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID, Query: "searchable", State: "starred"})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != entryID {
		t.Fatalf("saved article missing: %+v %v", page, err)
	}
	article, err := GetEntry(ctx, db, domain.DefaultProfileID, entryID)
	if err != nil || article.SanitizedHTML != "<p>searchable body</p>" {
		t.Fatalf("article unavailable: %+v %v", article, err)
	}
	notes, err := ListEntryAnnotations(ctx, db, domain.DefaultProfileID, entryID)
	if err != nil || len(notes) != 1 || notes[0].Note != "keep this note" {
		t.Fatalf("notes: %+v %v", notes, err)
	}
	if _, err := SaveFeedSubscription(ctx, db, "https://example.com/feed", "https://example.com/feed", domain.ParsedFeed{Title: "Remote", Format: "rss"}, nil, nil, SubscriptionInput{ProfileID: domain.DefaultProfileID, PreserveArchive: true}); !errors.Is(err, ErrSubscriptionArchived) {
		t.Fatalf("sync revived an archived feed: %v", err)
	}
	if _, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/feed", "https://example.com/feed", domain.ParsedFeed{Title: "Resubscribed", Format: "rss"}, nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if list, err := ListSubscriptions(ctx, db, domain.DefaultProfileID); err != nil || len(list) != 1 || list[0].FeedID != created.ID {
		t.Fatalf("reactivation: %+v %v", list, err)
	}
	page, err = ListEntries(ctx, db, folderFilter)
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != entryID || page.Items[0].State.IsRead {
		t.Fatalf("expected unread article back in folder: %+v %v", page, err)
	}
	if n, err := MarkEntriesRead(ctx, db, folderFilter); err != nil || n != 1 {
		t.Fatalf("folder marked %d entries read after resubscription: %v", n, err)
	}
}

func TestArchivedProfileCannotAcquireNewSharedFeedEntries(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "shared.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const url = "https://example.com/shared"
	initial := domain.ParsedFeed{Title: "Shared", Format: "rss", Entries: []domain.ParsedEntry{{Title: "Visible before unsubscribe", ContentHash: "old", PublishedAt: time.Now().UTC()}}}
	feed, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, url, url, initial, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO profiles(id,display_name) VALUES('other','Other');INSERT INTO subscriptions(id,profile_id,feed_id) VALUES('second','other',?)`, feed.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateRule(ctx, db, domain.DefaultProfileID, "Save papers", true, 0, []byte(`{}`), []byte(`{"star":true}`)); err != nil {
		t.Fatal(err)
	}
	if err := DeleteSubscription(ctx, db, domain.DefaultProfileID, feed.ID); err != nil {
		t.Fatal(err)
	}
	update := domain.ParsedFeed{Title: "Shared", Format: "rss", Entries: []domain.ParsedEntry{{Title: "New paper", ContentHash: "new", PublishedAt: time.Now().UTC()}}}
	ids, err := SaveFeedRefresh(ctx, db, domain.DefaultProfileID, feed.ID, update, nil, nil)
	if err != nil || len(ids) != 1 {
		t.Fatalf("refresh: %v %v", ids, err)
	}
	if err := ApplyRulesToFeed(ctx, db, domain.DefaultProfileID, feed.ID, ids); err != nil {
		t.Fatal(err)
	}
	if _, err := GetEntry(ctx, db, domain.DefaultProfileID, ids[0]); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unsubscribed profile received new content: %v", err)
	}
	if _, err := GetEntry(ctx, db, "other", ids[0]); err != nil {
		t.Fatal(err)
	}
}

func TestDeleteSubscriptionClearsSyncMappings(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	guid := "sync-entry"
	entryURL := "https://example.com/sync-entry"
	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/sync-feed", "https://example.com/sync-feed", domain.ParsedFeed{
		Title: "Sync feed", Format: "rss", Entries: []domain.ParsedEntry{{
			GUID: &guid, CanonicalURL: &entryURL, Title: "Sync article",
			PublishedAt: time.Now().UTC(), ContentHash: "sync-hash",
			SanitizedHTML: "<p>sync body</p>", PlainText: "sync body",
		}},
	}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID, FeedID: created.ID, Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("list entries: %+v, %v", page, err)
	}
	account, err := CreateSyncAccount(ctx, db, CreateSyncAccountParams{
		Provider: "miniflux", Name: "Miniflux", Endpoint: "https://example.com",
		EncryptedCredentials: []byte("secret"), Enabled: true, SyncIntervalMinutes: 30,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := UpsertSyncMapping(ctx, db, account.ID, "feed", created.ID, "remote-feed"); err != nil {
		t.Fatal(err)
	}
	if err := UpsertSyncMapping(ctx, db, account.ID, "entry", page.Items[0].ID, "remote-entry"); err != nil {
		t.Fatal(err)
	}
	if err := DeleteSubscription(ctx, db, domain.DefaultProfileID, created.ID); err != nil {
		t.Fatal(err)
	}
	var mappings int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM sync_mappings WHERE account_id = ?", account.ID).Scan(&mappings); err != nil {
		t.Fatal(err)
	}
	if mappings != 0 {
		t.Fatalf("unsubscribing left %d stale sync mappings", mappings)
	}
	// A second machine may have active remote mappings when it pulls the archive.
	archived, err := ExportLibrarySnapshot(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	restoreMappings := func() {
		t.Helper()
		if err := UpsertSyncMapping(ctx, db, account.ID, "feed", created.ID, "remote-feed"); err != nil {
			t.Fatal(err)
		}
		if err := UpsertSyncMapping(ctx, db, account.ID, "entry", page.Items[0].ID, "remote-entry"); err != nil {
			t.Fatal(err)
		}
	}
	restoreMappings()
	if err := RestoreLibrarySnapshot(ctx, db, archived); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM sync_mappings WHERE account_id=?", account.ID).Scan(&mappings); err != nil || mappings != 0 {
		t.Fatalf("archive retained external mappings: %d %v", mappings, err)
	}
	restoreMappings()
	if changes, err := ListSyncStateChanges(ctx, db, account.ID, time.Time{}); err != nil || len(changes) != 0 {
		t.Fatalf("archived outbound states: %+v %v", changes, err)
	}
	if _, err := FindEntryForSync(ctx, db, account.ID, "remote-entry", "remote-feed", guid, ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived GUID resolved: %v", err)
	}

}

func TestFeedEntryDedupSearchAndMutationIdempotency(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	guid := "entry-guid"
	entryURL := "https://example.com/entry"
	initial := domain.ParsedFeed{
		Title: "Example", Format: "rss",
		Entries: []domain.ParsedEntry{{
			GUID: &guid, CanonicalURL: &entryURL, Title: "Initial title",
			PublishedAt: time.Now().UTC(), ContentHash: "hash-one",
			SanitizedHTML: "<p>Initial body</p>", PlainText: "Initial body",
		}},
	}
	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/feed", "https://example.com/feed", initial, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	subscriptions, err := ListSubscriptions(ctx, db, domain.DefaultProfileID)
	if err != nil || len(subscriptions) != 1 || subscriptions[0].UnreadCount != 1 {
		t.Fatalf("unexpected subscriptions: %+v, %v", subscriptions, err)
	}

	updated := initial
	updated.Entries = []domain.ParsedEntry{{
		GUID: &guid, CanonicalURL: &entryURL, Title: "Updated searchable title",
		PublishedAt: initial.Entries[0].PublishedAt, ContentHash: "hash-two",
		SanitizedHTML: "<p>Updated body</p>", PlainText: "needle content",
	}}
	inserted, err := SaveFeedRefresh(ctx, db, domain.DefaultProfileID, created.ID, updated, nil, nil)
	if err != nil || len(inserted) != 0 {
		t.Fatalf("expected deduplicated update, inserted=%v err=%v", inserted, err)
	}
	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM entries WHERE feed_id = ?", created.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expected one entry, count=%d err=%v", count, err)
	}
	page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID, Query: "needle", Limit: 10})
	if err != nil || len(page.Items) != 1 || page.Items[0].Title != "Updated searchable title" {
		t.Fatalf("unexpected FTS result: %+v, %v", page, err)
	}

	entryID := page.Items[0].ID
	truth := true
	falsehood := false
	state, err := UpdateEntryState(ctx, db, domain.DefaultProfileID, entryID, domain.EntryStatePatch{MutationID: "mutation-1", IsRead: &truth})
	if err != nil || !state.IsRead {
		t.Fatalf("mark read: %+v, %v", state, err)
	}
	state, err = UpdateEntryState(ctx, db, domain.DefaultProfileID, entryID, domain.EntryStatePatch{MutationID: "mutation-1", IsRead: &falsehood})
	if err != nil || !state.IsRead {
		t.Fatalf("duplicate mutation should be ignored: %+v, %v", state, err)
	}
	state, err = UpdateEntryState(ctx, db, domain.DefaultProfileID, entryID, domain.EntryStatePatch{MutationID: "mutation-2", IsRead: &falsehood})
	if err != nil || state.IsRead {
		t.Fatalf("new mutation should apply: %+v, %v", state, err)
	}
	future := time.Now().UTC().Add(100 * 365 * 24 * time.Hour)
	state, err = UpdateEntryState(ctx, db, domain.DefaultProfileID, entryID, domain.EntryStatePatch{
		MutationID: "mutation-device-time", IsStarred: &truth, DeviceTime: &future,
	})
	if err != nil || !state.IsStarred {
		t.Fatalf("device time mutation failed: %+v, %v", state, err)
	}
	if state.UpdatedAt.After(time.Now().UTC().Add(time.Minute)) {
		t.Fatalf("device_time must not determine LWW time: updated_at=%s device_time=%s", state.UpdatedAt, future)
	}
}

func TestFeedEntryIdentityHashDeduplicatesEntriesWithoutStableGUIDOrURL(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	publishedAt := time.Date(2026, time.July, 18, 2, 0, 0, 0, time.UTC)
	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/feed", "https://example.com/feed", domain.ParsedFeed{
		Title: "Example", Format: "rss", Entries: []domain.ParsedEntry{{
			Title: "An article without a GUID", PublishedAt: publishedAt,
			ContentHash: "body-before", IdentityHash: "stable-identity",
			SanitizedHTML: "<p>Before</p>", PlainText: "Before",
		}},
	}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}

	inserted, err := SaveFeedRefresh(ctx, db, domain.DefaultProfileID, created.ID, domain.ParsedFeed{
		Title: "Example", Format: "rss", Entries: []domain.ParsedEntry{{
			Title: "An article without a GUID", PublishedAt: publishedAt,
			ContentHash: "body-after", IdentityHash: "stable-identity",
			SanitizedHTML: "<p>After</p>", PlainText: "After",
		}},
	}, nil, nil)
	if err != nil || len(inserted) != 0 {
		t.Fatalf("expected identity-hash deduplication, inserted=%v err=%v", inserted, err)
	}
	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM entries WHERE feed_id = ?", created.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expected one entry after refresh, count=%d err=%v", count, err)
	}
}

func TestSubscriptionRefreshPolicyReschedulesFeed(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/feed", "https://example.com/feed", domain.ParsedFeed{Title: "Example", Format: "rss"}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}

	fixed := "fixed"
	interval := 90
	if _, err := UpdateSubscription(ctx, db, domain.DefaultProfileID, created.ID, domain.SubscriptionPatch{RefreshPolicy: &fixed, RefreshIntervalMinutes: &interval}); err != nil {
		t.Fatal(err)
	}
	feed, err := GetFeed(ctx, db, created.ID)
	if err != nil || feed.NextCheckAt == nil {
		t.Fatalf("read fixed refresh schedule: %+v, %v", feed, err)
	}
	if remaining := time.Until(*feed.NextCheckAt); remaining < 89*time.Minute || remaining > 91*time.Minute {
		t.Fatalf("expected 90 minute schedule, got %s", remaining)
	}

	never := "never"
	if _, err := UpdateSubscription(ctx, db, domain.DefaultProfileID, created.ID, domain.SubscriptionPatch{RefreshPolicy: &never}); err != nil {
		t.Fatal(err)
	}
	feed, err = GetFeed(ctx, db, created.ID)
	if err != nil || feed.NextCheckAt == nil || time.Until(*feed.NextCheckAt) < 364*24*time.Hour {
		t.Fatalf("expected never policy to defer scheduler, feed=%+v err=%v", feed, err)
	}
	if err := MarkFeedFailure(ctx, db, created.ID, "network", "offline"); err != nil {
		t.Fatal(err)
	}
	feed, err = GetFeed(ctx, db, created.ID)
	if err != nil || feed.NextCheckAt == nil || time.Until(*feed.NextCheckAt) < 364*24*time.Hour {
		t.Errorf("failure overrode manual policy: %+v, %v", feed, err)
	}
	if _, err := db.Exec("UPDATE feeds SET next_check_at = NULL WHERE id = ?", created.ID); err != nil {
		t.Fatal(err)
	}
	if due, err := ListDueFeeds(ctx, db, 10); err != nil || len(due) != 0 {
		t.Errorf("manual feed was scheduled: %+v, %v", due, err)
	}
	if _, err := db.Exec("INSERT INTO profiles (id, display_name) VALUES ('second', 'Second')"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO subscriptions (id, profile_id, feed_id) VALUES ('auto', 'second', ?)", created.ID); err != nil {
		t.Fatal(err)
	}
	if due, err := ListDueFeeds(ctx, db, 10); err != nil || len(due) != 1 {
		t.Fatalf("shared automatic feed should be due: %+v, %v", due, err)
	}
	if err := MarkFeedFailure(ctx, db, created.ID, "network", "offline"); err != nil {
		t.Fatal(err)
	}
	feed, err = GetFeed(ctx, db, created.ID)
	if err != nil || feed.NextCheckAt == nil || time.Until(*feed.NextCheckAt) > 21*time.Minute || time.Until(*feed.NextCheckAt) < 19*time.Minute {
		t.Fatalf("expected second retry in 20 minutes: %+v, %v", feed, err)
	}
}

func TestUpdateSubscriptionRollsBackWhenFeedRescheduleFails(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/rollback", "https://example.com/rollback", domain.ParsedFeed{Title: "Original", Format: "rss"}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
		CREATE TRIGGER fail_feed_reschedule BEFORE UPDATE ON feeds
		BEGIN
			SELECT RAISE(FAIL, 'feed update blocked');
		END`); err != nil {
		t.Fatal(err)
	}

	title := "Changed"
	interval := 45
	if _, err := UpdateSubscription(ctx, db, domain.DefaultProfileID, created.ID, domain.SubscriptionPatch{
		SetTitleOverride:       true,
		TitleOverride:          &title,
		RefreshIntervalMinutes: &interval,
	}); err == nil {
		t.Fatal("expected feed reschedule failure")
	}
	var storedTitle sql.NullString
	var storedInterval int
	if err := db.QueryRowContext(ctx, `
		SELECT title_override, refresh_interval_minutes FROM subscriptions
		WHERE profile_id = ? AND feed_id = ?`, domain.DefaultProfileID, created.ID).Scan(&storedTitle, &storedInterval); err != nil {
		t.Fatal(err)
	}
	if storedTitle.Valid || storedInterval != 0 {
		t.Fatalf("subscription update was not rolled back: title=%v interval=%d", storedTitle, storedInterval)
	}
}

func TestUpdateSubscriptionNonRefreshPatchKeepsNextCheck(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/no-reschedule", "https://example.com/no-reschedule", domain.ParsedFeed{Title: "Example", Format: "rss"}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	const nextCheck = "2040-01-02T03:04:05Z"
	if _, err := db.ExecContext(ctx, "UPDATE feeds SET next_check_at = ? WHERE id = ?", nextCheck, created.ID); err != nil {
		t.Fatal(err)
	}
	viewMode := "compact"
	updated, err := UpdateSubscription(ctx, db, domain.DefaultProfileID, created.ID, domain.SubscriptionPatch{ViewMode: &viewMode})
	if err != nil || updated.ViewMode != viewMode {
		t.Fatalf("update non-refresh field: subscription=%+v err=%v", updated, err)
	}
	var storedNextCheck string
	if err := db.QueryRowContext(ctx, "SELECT next_check_at FROM feeds WHERE id = ?", created.ID).Scan(&storedNextCheck); err != nil {
		t.Fatal(err)
	}
	if storedNextCheck != nextCheck {
		t.Fatalf("non-refresh patch changed next_check_at: got %q want %q", storedNextCheck, nextCheck)
	}
}

func TestEmptySubscriptionHasZeroUnreadAndFailureBackoffUsesRFC3339(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	created, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/empty", "https://example.com/empty", domain.ParsedFeed{Title: "Empty", Format: "rss"}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	subscriptions, err := ListSubscriptions(ctx, db, domain.DefaultProfileID)
	if err != nil || subscriptions[0].UnreadCount != 0 {
		t.Fatalf("empty subscription should have zero unread: %+v, %v", subscriptions, err)
	}
	if err := MarkFeedFailure(ctx, db, created.ID, "network", "offline"); err != nil {
		t.Fatal(err)
	}
	failed, err := GetFeed(ctx, db, created.ID)
	if err != nil || failed.FailureCount != 1 || failed.NextCheckAt == nil {
		t.Fatalf("unexpected failed feed: %+v, %v", failed, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, formatTime(*failed.NextCheckAt)); err != nil {
		t.Fatalf("next check is not RFC3339: %v", err)
	}
	remaining := time.Until(*failed.NextCheckAt)
	if remaining < 4*time.Minute || remaining > 6*time.Minute {
		t.Fatalf("unexpected first backoff %s", remaining)
	}
}

func TestMalformedTimestampsAreNotServedAsYearOne(t *testing.T) {
	if parsed := parseTime("not-a-timestamp"); !parsed.IsZero() {
		t.Fatalf("expected a zero sentinel for malformed input, got %v", parsed)
	}
	if parsed := timePointer(sql.NullString{Valid: true, String: "not-a-timestamp"}); parsed != nil {
		t.Fatalf("expected a nil nullable timestamp for malformed input, got %v", parsed)
	}
	if parsed := timePointer(sql.NullString{Valid: true, String: "2026-10-25T08:00:00Z"}); parsed == nil || parsed.IsZero() {
		t.Fatalf("expected a valid timestamp to survive, got %v", parsed)
	}
}
