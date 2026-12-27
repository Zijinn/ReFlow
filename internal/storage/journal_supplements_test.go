package storage

import (
	"context"
	"database/sql"
	"errors"
	"github.com/Zijinn/ReFlow/internal/domain"
	"path/filepath"
	"testing"
	"time"
)

const journalIDURL = "https://rsshub.rssforever.com/openalex/S62957338"

func newJournalDB(t *testing.T) (*sql.DB, domain.Feed) {
	t.Helper()
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "journal.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	article := "https://doi.org/10.3368/JHR.1234-01?src=home"
	f, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, journalIDURL, journalIDURL, domain.ParsedFeed{Title: "Journal", Format: "rss", Entries: []domain.ParsedEntry{{CanonicalURL: &article, ContentHash: "original", Title: "One", PublishedAt: time.Now().UTC(), PlainText: "original body"}}}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	return db, f
}

func TestJournalUpgradeAndRestore(t *testing.T) {
	ctx := context.Background()
	db, f := newJournalDB(t)
	const profile = domain.DefaultProfileID
	if _, err := db.Exec("UPDATE feeds SET content_kind='general';DELETE FROM data_backfills WHERE name='journal_metadata_v1'"); err != nil {
		t.Fatal(err)
	}
	doc, err := ExportBackup(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	doc.SchemaVersion = 29
	check := func() {
		t.Helper()
		page, err := ListEntries(ctx, db, domain.EntryFilter{ContentKind: "literature"})
		if err != nil || len(page.Items) != 1 || page.Items[0].DOI == nil || *page.Items[0].DOI != "10.3368/jhr.1234-01" {
			t.Fatal("metadata", err, page)
		}
		if c, err := GetJournalConsent(ctx, db, f); err != nil || c != nil {
			t.Fatal("local consent restored", err, c)
		}
	}
	for range 2 {
		if err = Migrate(ctx, db); err != nil {
			t.Fatal(err)
		}
		check()
	}
	yes := true
	if _, err = UpdateSubscription(ctx, db, profile, f.ID, domain.SubscriptionPatch{SupplementEnabled: &yes}); err != nil {
		t.Fatal(err)
	}
	if err = RestoreBackup(ctx, db, doc); err != nil {
		t.Fatal(err)
	}
	check()
	snapshot, err := ExportLibrarySnapshot(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	snapshot.SchemaVersion = 29
	if _, err = UpdateSubscription(ctx, db, profile, f.ID, domain.SubscriptionPatch{SupplementEnabled: &yes}); err != nil {
		t.Fatal(err)
	}
	if err = RestoreLibrarySnapshot(ctx, db, snapshot); err != nil {
		t.Fatal(err)
	}
	check()
}

func TestJournalConsentSameClockTick(t *testing.T) {
	ctx := context.Background()
	db, f := newJournalDB(t)
	now := time.Now().UTC()
	set := func(enabled bool) {
		t.Helper()
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if err := setJournalConsent(ctx, tx, f.ID, enabled, now); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	set(true)
	first, err := GetJournalConsent(ctx, db, f)
	if err != nil || first == nil {
		t.Fatal("missing consent", err)
	}
	set(true)
	if _, err := SaveJournalSupplement(ctx, db, *first, nil, "HTTP 503"); err != nil {
		t.Fatal("repeated enable invalidated active request", err)
	}
	set(false)
	set(true)
	if _, err := SaveJournalSupplement(ctx, db, *first, nil, "HTTP 503"); !errors.Is(err, ErrNotFound) {
		t.Fatal("re-enabled grant unexpectedly matched", err)
	}
}

func TestJournalSupplementStaleResponseCannotWrite(t *testing.T) {
	ctx := context.Background()
	db, f := newJournalDB(t)
	const profile = domain.DefaultProfileID
	set := func(enabled bool) {
		t.Helper()
		if _, err := UpdateSubscription(ctx, db, profile, f.ID, domain.SubscriptionPatch{SupplementEnabled: &enabled}); err != nil {
			t.Fatal(err)
		}
	}
	set(true)
	c, err := GetJournalConsent(ctx, db, f)
	if err != nil || c == nil {
		t.Fatal(err)
	}
	set(false)
	item := domain.ParsedEntry{Title: "Two", ContentHash: "second", PublishedAt: time.Now().UTC()}
	if _, err = SaveJournalSupplement(ctx, db, *c, []domain.ParsedEntry{item}, ""); !errors.Is(err, ErrNotFound) {
		t.Fatal("old grant wrote", err)
	}
	set(true)
	if _, err = SaveJournalSupplement(ctx, db, *c, []domain.ParsedEntry{item}, ""); !errors.Is(err, ErrNotFound) {
		t.Fatal("re-enabled grant unexpectedly matched", err)
	}
	c, err = GetJournalConsent(ctx, db, f)
	if err != nil || c == nil {
		t.Fatal(err)
	}
	if _, err = SaveJournalSupplement(ctx, db, *c, nil, "HTTP 503"); err != nil {
		t.Fatal(err)
	}
	state, err := ListSubscriptions(ctx, db, profile)
	if err != nil || state[0].Supplement.LastError == nil || state[0].Supplement.LastSuccessAt != nil {
		t.Fatal("bad failure", err)
	}
	if err = DeleteSubscription(ctx, db, profile, f.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = SaveJournalSupplement(ctx, db, *c, []domain.ParsedEntry{item}, ""); !errors.Is(err, ErrNotFound) {
		t.Fatal("archived feed wrote", err)
	}
}

func TestWileyExistingFeedIsPreferred(t *testing.T) {
	ctx := context.Background()
	db, _ := newJournalDB(t)
	const profile = domain.DefaultProfileID
	var saved []domain.Feed
	for _, u := range []string{"https://econtheory.org/ojs/rss/article.rss", domain.WileyTheoreticalEconomics} {
		f, err := SaveNewFeed(ctx, db, profile, u, u, domain.ParsedFeed{Title: u, Format: "rss"}, nil, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		saved = append(saved, f)
	}
	subs, err := ListSubscriptions(ctx, db, profile)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, s := range subs {
		if s.FeedID == saved[0].ID && s.Supplement.ExistingFeedID == saved[1].ID {
			found = true
		}
	}
	if !found {
		t.Fatal("no link to the active Wiley feed")
	}
	enabled := true
	if _, err = UpdateSubscription(ctx, db, profile, saved[0].ID, domain.SubscriptionPatch{SupplementEnabled: &enabled}); !errors.Is(err, ErrSupplementUnavailable) {
		t.Fatal("duplicate enabled", err)
	}
}

func TestJournalRefreshDoesNotOccupyAllWorkers(t *testing.T) {
	ctx := context.Background()
	db, _ := newJournalDB(t)
	due := time.Now().UTC().Add(-time.Minute)
	for _, id := range []string{"10887", "10479", "148"} {
		raw := "https://link.springer.com/search.rss?facet-content-type=Article&facet-journal-id=" + id
		f, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, raw, raw, domain.ParsedFeed{Title: id, Format: "rss"}, nil, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		yes := true
		if _, err = UpdateSubscription(ctx, db, domain.DefaultProfileID, f.ID, domain.SubscriptionPatch{SupplementEnabled: &yes}); err != nil {
			t.Fatal(err)
		}
		if _, err = EnqueueFeedRefresh(ctx, db, f.ID, due); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := CreateJob(ctx, db, "ai.chat", map[string]string{}, due.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"feed.refresh", "feed.refresh", "ai.chat"} {
		job, err := ClaimNextJob(ctx, db)
		if err != nil || job == nil || job.Kind != want {
			t.Fatalf("claim %d got %+v err=%v", i, job, err)
		}
	}
}

// A successful supplement must not make a dormant primary look current,
// even if the user turns supplementation off again.
func TestPrimaryPublicationDateSurvivesOptOut(t *testing.T) {
	ctx := context.Background()
	db, f := newJournalDB(t)
	const profile = domain.DefaultProfileID
	old := "2015-10-31T16:00:00Z"
	if _, err := db.Exec("UPDATE entries SET published_at=?", old); err != nil {
		t.Fatal(err)
	}
	enabled := true
	if _, err := UpdateSubscription(ctx, db, profile, f.ID, domain.SubscriptionPatch{SupplementEnabled: &enabled}); err != nil {
		t.Fatal(err)
	}
	c, err := GetJournalConsent(ctx, db, f)
	if err != nil || c == nil {
		t.Fatal(err)
	}
	guid := "reflow-supplement:crossref:https://doi.org/10.3368/jhr.test"
	newer := domain.ParsedEntry{Title: "Supplement", GUID: &guid, ContentHash: "newer", IdentityHash: "supplement-id", PublishedAt: time.Now().UTC()}
	if _, err = SaveJournalSupplement(ctx, db, *c, []domain.ParsedEntry{newer}, ""); err != nil {
		t.Fatal(err)
	}
	enabled = false
	sub, err := UpdateSubscription(ctx, db, profile, f.ID, domain.SubscriptionPatch{SupplementEnabled: &enabled})
	if err != nil || sub.PrimaryPublishedAt == nil || *sub.PrimaryPublishedAt != old || sub.LatestPublishedAt == nil || *sub.LatestPublishedAt == old || sub.Supplement.Enabled {
		t.Fatal(err, sub)
	}
}
