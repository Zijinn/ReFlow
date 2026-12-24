package storage

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func TestTrigramFTSMatchesCJKSubstrings(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	feed := domain.ParsedFeed{
		Title: "经济研究", Format: "rss",
		Entries: []domain.ParsedEntry{{
			Title:       "数据要素市场化配置与福利效应研究",
			PublishedAt: time.Now().UTC(), ContentHash: "cjk-hash",
			SanitizedHTML: "<p>正文讨论跨区域流动的均衡模型</p>", PlainText: "正文讨论跨区域流动的均衡模型",
		}},
	}
	if _, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/cjk", "https://example.com/cjk", feed, nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}

	queries := map[string]int{
		"要素市场":   1, // substring inside a longer CJK run
		"福利效应":   1,
		"均衡模型":   1, // body text
		"不存在的词汇": 0,
	}
	for query, want := range queries {
		page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID, Query: query, Limit: 10})
		if err != nil {
			t.Fatalf("query %q: %v", query, err)
		}
		if len(page.Items) != want {
			t.Fatalf("query %q: got %d items, want %d", query, len(page.Items), want)
		}
	}
}

func TestSearchFallsBackToLIKEForShortTokens(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "reflow.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	feed := domain.ParsedFeed{
		Title: "Example", Format: "rss",
		Entries: []domain.ParsedEntry{{
			Title: "AI 时代的经济", PublishedAt: time.Now().UTC(),
			ContentHash: "short-hash", SanitizedHTML: "<p>body</p>", PlainText: "body",
		}},
	}
	if _, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/short", "https://example.com/short", feed, nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}

	for _, query := range []string{"AI", "经济", "时"} {
		page, err := ListEntries(ctx, db, domain.EntryFilter{ProfileID: domain.DefaultProfileID, Query: query, Limit: 10})
		if err != nil {
			t.Fatalf("short query %q should not error: %v", query, err)
		}
		if len(page.Items) != 1 {
			t.Fatalf("short query %q: got %d items, want 1", query, len(page.Items))
		}
	}
}

func TestTodaySummaryMatchesFilteredBulkRead(t *testing.T) {
	ctx := context.Background()
	db := newResearchTestDB(t)
	now := time.Now().UTC()
	since := now.Add(-time.Hour)
	feed := domain.ParsedFeed{Title: "Journal", Format: "rss"}
	for i, title := range []string{"Markets today", "Markets analysis", "Other news", "Markets yesterday"} {
		published := now.Add(-time.Duration(i) * time.Minute)
		if i == 3 {
			published = now.Add(-24 * time.Hour)
		}
		feed.Entries = append(feed.Entries, domain.ParsedEntry{Title: title, PublishedAt: published, ContentHash: title, PlainText: title})
	}
	if _, err := SaveNewFeed(ctx, db, domain.DefaultProfileID, "https://example.com/markets", "https://example.com/markets", feed, nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	filter := domain.EntryFilter{Since: &since, Query: "Markets", Limit: 1}
	page, err := ListEntries(ctx, db, filter)
	if err != nil || len(page.Items) != 1 || len(page.SourceCounts) != 1 || page.SourceCounts[0].Total != 2 || page.SourceCounts[0].Unread != 2 {
		t.Fatalf("unexpected filtered summary: %+v, %v", page, err)
	}
	if n, err := MarkEntriesRead(ctx, db, filter); err != nil || n != 2 {
		t.Fatalf("updated %d: %v", n, err)
	}
	page, err = ListEntries(ctx, db, filter)
	if err != nil || len(page.SourceCounts) != 1 || page.SourceCounts[0].Unread != 0 {
		t.Fatalf("incorrect unread summary: %+v, %v", page, err)
	}
	remaining, err := ListEntries(ctx, db, domain.EntryFilter{State: "unread"})
	if err != nil || len(remaining.Items) != 2 {
		t.Fatalf("unexpected remaining unread: %+v, %v", remaining, err)
	}
}
