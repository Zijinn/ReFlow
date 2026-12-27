package storage

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

// Use the public persistence boundary, including BEGIN, COMMIT and the search
// index. Feed parsing and fixture setup/cleanup are outside the timed section.
func BenchmarkFeedRefreshBatch(b *testing.B) {
	for _, scenario := range []struct {
		name                     string
		feeds, perFeed, newCount int
	}{
		{"unchanged-40", 189, 40, 0},
		{"unchanged-40-long-history", 1, 7560, 0},
		{"new-40-with-doi", 189, 40, 40},
	} {
		b.Run(scenario.name, func(b *testing.B) {
			ctx := context.Background()
			db, err := Open(ctx, filepath.Join(b.TempDir(), "refresh.db"))
			if err != nil {
				b.Fatal(err)
			}
			defer db.Close()
			const profile = domain.DefaultProfileID
			published := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
			exec := func(query string, args ...any) {
				b.Helper()
				if _, err := db.ExecContext(ctx, query, args...); err != nil {
					b.Fatal(err)
				}
			}
			exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<?)
                INSERT INTO feeds(id,url,canonical_url,title)
                SELECT 'f'||i,'https://example.org/'||i,'https://example.org/'||i,'Feed '||i FROM ids`, scenario.feeds)
			exec(`INSERT INTO subscriptions(id,profile_id,feed_id) SELECT 's'||id,?,id FROM feeds`, profile)
			exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<?)
                INSERT INTO entries(id,feed_id,title,guid,published_at,content_hash,doi)
                SELECT f.id||'-'||i,f.id,'Paper '||i,'guid'||i,?,'h'||i,'10.1234/'||f.id||'-'||i
                FROM feeds f CROSS JOIN ids`, scenario.perFeed, formatTime(published))
			exec(`INSERT INTO entries_fts(entry_id,title,plain_text) SELECT id,title,'article body' FROM entries`)
			feed := domain.ParsedFeed{Title: "Feed 1", Format: "rss"}
			for i := scenario.perFeed + scenario.newCount - 39; i <= scenario.perFeed+scenario.newCount; i++ {
				guid := fmt.Sprintf("guid%d", i)
				doi := fmt.Sprintf("10.1234/f1-%d", i)
				feed.Entries = append(feed.Entries, domain.ParsedEntry{
					GUID: &guid, DOI: &doi, Title: fmt.Sprintf("Paper %d", i), ContentHash: fmt.Sprintf("h%d", i),
					PublishedAt: published, PlainText: "article body",
				})
			}
			size := scenario.feeds * scenario.perFeed
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				ids, err := SaveFeedRefresh(ctx, db, profile, "f1", feed, nil, nil)
				if err != nil || len(ids) != scenario.newCount {
					b.Fatalf("inserted %d: %v", len(ids), err)
				}
				if scenario.newCount > 0 {
					b.StopTimer()
					exec("DELETE FROM entries_fts WHERE rowid>?", size)
					exec("DELETE FROM entries WHERE rowid>?", size)
					b.StartTimer()
				}
			}
		})
	}
}
