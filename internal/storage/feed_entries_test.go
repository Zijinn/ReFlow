package storage

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func TestEntryLookupPriority(t *testing.T) {
	ctx := context.Background()
	db, feed := newJournalDB(t)
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for i := 1; i <= 4; i++ {
		_, err = tx.ExecContext(ctx, `INSERT INTO entries(id, feed_id, guid, canonical_url, identity_hash, content_hash, published_at)
        VALUES ('entry'||?1,?2,'guid'||?1,'url'||?1,'identity'||?1,'hash'||?1,'2026-01-02T01:00:00Z')`, i, feed.ID)
		if err != nil {
			t.Fatal(err)
		}
	}
	lookup, err := tx.PrepareContext(ctx, entryMatchSQL)
	if err != nil {
		t.Fatal(err)
	}
	defer lookup.Close()
	guid, url, blank := "guid1", "url2", ""
	entry := domain.ParsedEntry{GUID: &guid, CanonicalURL: &url, IdentityHash: "identity3", ContentHash: "hash4"}
	check := func(feedID, want string) {
		t.Helper()
		row, err := matchEntry(ctx, lookup, feedID, entry)
		if err != nil || row.id != want {
			t.Fatalf("want %q, got %q, err=%v", want, row.id, err)
		}
	}
	check("other", "")
	check(feed.ID, "entry1")
	entry.GUID = &blank
	check(feed.ID, "entry2")
	entry.CanonicalURL = nil
	check(feed.ID, "entry3")
	entry.IdentityHash = ""
	check(feed.ID, "entry4")
	entry.ContentHash = "changed"
	check(feed.ID, "")
}

func TestSearchBatchIndexesFinalVersionAndRetainsFullText(t *testing.T) {
	ctx := context.Background()
	db, f := newJournalDB(t)
	const profile = domain.DefaultProfileID
	parsed := domain.ParsedFeed{Title: "Journal", Format: "rss"}
	for i := range 503 {
		guid := fmt.Sprintf("item-%03d", i)
		parsed.Entries = append(parsed.Entries, domain.ParsedEntry{
			GUID: &guid, Title: "Before " + guid, ContentHash: "original-" + guid,
			PublishedAt: time.Now().UTC(), PlainText: "Body " + guid,
		})
	}
	ids, err := SaveFeedRefresh(ctx, db, profile, f.ID, parsed, nil, nil)
	if err != nil || len(ids) != 503 {
		t.Fatalf("initial batch: %d, %v", len(ids), err)
	}
	if err = SaveReadabilityContent(ctx, db, ids[0], "<p>Preserved evidence</p>", "Preserved evidence"); err != nil {
		t.Fatal(err)
	}
	for i := range parsed.Entries {
		row := &parsed.Entries[i]
		row.Title = "After " + *row.GUID
		row.ContentHash = "changed-" + *row.GUID
	}
	// The same article appears again after the 500-row batch boundary.
	last := parsed.Entries[0]
	last.Title = "Final version"
	last.ContentHash = "final"
	parsed.Entries = append(parsed.Entries, last)
	if added, err := SaveFeedRefresh(ctx, db, profile, f.ID, parsed, nil, nil); err != nil || len(added) != 0 {
		t.Fatalf("updated batch inserted %d, err=%v", len(added), err)
	}
	var rows, distinct int
	if err = db.QueryRowContext(ctx, "SELECT count(*),count(DISTINCT entry_id) FROM entries_fts").Scan(&rows, &distinct); err != nil || rows != 504 || distinct != rows {
		t.Fatalf("index rows=%d, distinct ids=%d, err=%v", rows, distinct, err)
	}
	for _, term := range []string{"Preserved", "Final version", "After item-502"} {
		page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: profile, Query: term})
		if err != nil || len(page.Items) != 1 {
			t.Fatalf("search %q got %d, err=%v", term, len(page.Items), err)
		}
		if term == "Preserved" && (page.Items[0].ID != ids[0] || page.Items[0].Title != last.Title) {
			t.Fatalf("full text did not track the edited entry: %+v", page.Items[0])
		}
	}
	var outdated int
	if err = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM entries_fts WHERE entries_fts MATCH 'Before'`).Scan(&outdated); err != nil || outdated != 0 {
		t.Fatalf("stale matches=%d, err=%v", outdated, err)
	}
}

func TestPrimaryEnrichesSupplementWithoutChangingIdentity(t *testing.T) {
	ctx := context.Background()
	db, f := newJournalDB(t)
	const profile = domain.DefaultProfileID
	yes := true
	if _, err := UpdateSubscription(ctx, db, profile, f.ID, domain.SubscriptionPatch{SupplementEnabled: &yes}); err != nil {
		t.Fatal(err)
	}
	consent, err := GetJournalConsent(ctx, db, f)
	if err != nil || consent == nil {
		t.Fatal("get consent", err)
	}
	doi, guid, landing := "10.3368/jhr.test", "reflow-supplement:crossref:10.3368/jhr.test", "https://doi.org/10.3368/jhr.test"
	entry := domain.ParsedEntry{GUID: &guid, CanonicalURL: &landing, DOI: &doi, Title: "Metadata", ContentHash: "metadata", PublishedAt: time.Now().UTC()}
	ids, err := SaveJournalSupplement(ctx, db, *consent, []domain.ParsedEntry{entry}, "")
	if err != nil || len(ids) != 1 {
		t.Fatalf("supplement %v: %v", ids, err)
	}
	if _, err := UpdateEntryState(ctx, db, profile, ids[0], domain.EntryStatePatch{MutationID: "starred", IsStarred: &yes}); err != nil {
		t.Fatal(err)
	}
	primary, link := "publisher-id", "https://example.org/paper"
	entry.GUID = &primary
	entry.CanonicalURL = &link
	entry.ContentHash = "primary"
	entry.Title = "Publisher title"
	entry.PlainText = "Revised findings"
	parsed := domain.ParsedFeed{Title: "Journal", Format: "rss", Entries: []domain.ParsedEntry{entry}}
	for range 2 {
		added, err := SaveFeedRefresh(ctx, db, profile, f.ID, parsed, nil, nil)
		if err != nil || len(added) != 0 {
			t.Fatalf("primary refresh inserted %v: %v", added, err)
		}
	}
	page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: profile, Query: "Revised findings", State: "starred"})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != ids[0] || page.Items[0].Title != entry.Title {
		t.Fatalf("lost original state, title or identity: %+v, %v", page.Items, err)
	}
}

func TestSearchWriteFailureRollsBackArticleChanges(t *testing.T) {
	ctx := context.Background()
	db, f := newJournalDB(t)
	if _, err := db.Exec("DROP TABLE entries_fts"); err != nil {
		t.Fatal(err)
	}
	parsed := domain.ParsedFeed{Title: "Failed edit", Format: "rss", Entries: []domain.ParsedEntry{{Title: "Failed article", ContentHash: "new", PublishedAt: time.Now().UTC()}}}
	if _, err := SaveFeedRefresh(ctx, db, domain.DefaultProfileID, f.ID, parsed, nil, nil); err == nil {
		t.Fatal("expected index failure")
	}
	var rows int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM entries WHERE feed_id=?", f.ID).Scan(&rows); err != nil || rows != 1 {
		t.Fatal(rows, err)
	}
	after, err := GetFeed(ctx, db, f.ID)
	if err != nil || after.Title != f.Title {
		t.Fatal(after.Title, err)
	}
}
