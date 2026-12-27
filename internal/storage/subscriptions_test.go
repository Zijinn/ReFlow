package storage

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

// The single-row response must carry the same derived fields as the list,
// including a Wiley alternative in a different subscription.
func TestSubscriptionPatchReturnsMatchingListRow(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "subscriptions.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const profile = domain.DefaultProfileID
	const oldURL = "https://econtheory.org/ojs/rss/article.rss"
	create := func(raw string) domain.Feed {
		t.Helper()
		parsed := domain.ParsedFeed{Title: raw, Format: "rss", Entries: []domain.ParsedEntry{{Title: "paper", ContentHash: "hash", PublishedAt: time.Now().UTC()}}}
		f, err := SaveNewFeed(ctx, db, profile, raw, raw, parsed, nil, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	legacy, alternate := create(oldURL), create(domain.WileyTheoreticalEconomics)
	check := func(f domain.Feed, patch domain.SubscriptionPatch) domain.Subscription {
		t.Helper()
		got, err := UpdateSubscription(ctx, db, profile, f.ID, patch)
		if err != nil {
			t.Fatal(err)
		}
		all, err := ListSubscriptions(ctx, db, profile)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range all {
			if row.FeedID == f.ID {
				if !reflect.DeepEqual(got, row) {
					t.Fatalf("inconsistent patch response: got %+v want %+v", got, row)
				}
				return got
			}
		}
		t.Fatal("missing updated subscription")
		return domain.Subscription{}
	}
	name := "Journal"
	pos := 5
	got := check(legacy, domain.SubscriptionPatch{Position: &pos, SetTitleOverride: true, TitleOverride: &name})
	if got.Title != name || got.Position != pos || got.UnreadCount != 1 || got.Supplement == nil || got.Supplement.ExistingFeedID != alternate.ID {
		t.Fatal(got)
	}
	hide := true
	check(alternate, domain.SubscriptionPatch{HideFromTimeline: &hide})
	got = check(legacy, domain.SubscriptionPatch{SetTitleOverride: true})
	if got.Title != oldURL || got.Supplement.ExistingFeedID != "" {
		t.Fatal("hidden counterpart must not intercept the fallback", got)
	}
}

func BenchmarkUpdateSingleSubscription(b *testing.B) {
	for _, feeds := range []int{1, 189} {
		b.Run(fmt.Sprintf("feeds-%d", feeds), func(b *testing.B) {
			ctx := context.Background()
			db, err := Open(ctx, filepath.Join(b.TempDir(), "subscriptions.db"))
			if err != nil {
				b.Fatal(err)
			}
			defer db.Close()
			const profile = domain.DefaultProfileID
			// Fixed 40 entries per feed. Each library has the same selected feed.
			_, err = db.Exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<?)
    INSERT INTO feeds(id,url,canonical_url,title) SELECT 'f'||i,'https://example.org/'||i,'https://example.org/'||i,'Feed '||i FROM ids`, feeds)
			if err != nil {
				b.Fatal(err)
			}
			_, err = db.Exec(`INSERT INTO subscriptions(id,profile_id,feed_id) SELECT 's'||id,?,id FROM feeds`, profile)
			if err != nil {
				b.Fatal(err)
			}
			_, err = db.Exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<40)
    INSERT INTO entries(id,feed_id,title,published_at,discovered_at,content_hash)
    SELECT f.id||'-'||i,f.id,'article','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','hash'||i FROM feeds f CROSS JOIN ids`)
			if err != nil {
				b.Fatal(err)
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				v := i % 2
				row, err := UpdateSubscription(ctx, db, profile, "f1", domain.SubscriptionPatch{Position: &v})
				if err != nil || row.Position != v || row.UnreadCount != 40 {
					b.Fatal(err, row)
				}
			}
		})
	}
}
