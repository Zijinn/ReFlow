package feed

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

func TestJournalDOIFromCanonicalLinkAndExplicitPriority(t *testing.T) {
	const body = `<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
 <title>Journal</title><link>https://example.org</link><description>test</description>
 <item><title>Link</title><link>https://doi.org/10.1177/HQ1?src=a</link></item>
 <item><title>Explicit</title><link>https://doi.org/10.1234/second</link><dc:identifier>doi:10.1234/first</dc:identifier></item>
 <item><title>Not a DOI</title><link>https://example.org/doi.org/10.1234/xyz</link></item>
 </channel></rss>`
	parsed, err := NewParser().Parse([]byte(body), "https://example.org/feed")
	if err != nil || len(parsed.Entries) != 3 {
		t.Fatalf("parse %v %v", parsed, err)
	}
	for i, d := range []string{"10.1177/hq1", "10.1234/first", ""} {
		if got := valuePointer(parsed.Entries[i].DOI); got != d {
			t.Errorf("doi #%d: %q", i, got)
		}
	}
}

func TestJournalCrossrefVerifiesIssueAndDate(t *testing.T) {
	src := domain.JournalSourceFor("https://link.springer.com/search.rss?facet-journal-id=10887&facet-content-type=Article")
	const good = `{"type":"journal-article","ISSN":["1381-4338"],"DOI":"10.1007/s10887-026-003","title":["First &amp; last"],"author":[{"given":"M.","family":"Lee"},{"name":"Study group"}],"published":{"date-parts":[[2027,3]]},"published-online":{"date-parts":[[2026,11,22]]}}`
	bad := []string{strings.Replace(good, "1381-4338", "0254-5330", 1), strings.Replace(good, "s10887", "s10479", 1), strings.Replace(good, "2026,11,22", "2026,2,30", 1), strings.Replace(good, "2026,11,22", "2035,1,1", 1), strings.Replace(good, "journal-article", "book-chapter", 1)}
	data := func(items []string) func(string) ([]byte, error) {
		return func(raw string) ([]byte, error) {
			if !strings.HasPrefix(raw, "https://api.crossref.org/journals/1381-4338/works?") {
				t.Fatal("unexpected journal", raw)
			}
			return []byte(`{"status":"ok","message":{"items":[` + strings.Join(items, ",") + `]}}`), nil
		}
	}
	now := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	items, err := NewParser().JournalEntries(src, data(append(bad, good)), now)
	if err != nil || len(items) != 1 {
		t.Fatalf("matched %d: %v", len(items), err)
	}
	item := items[0]
	if item.Title != "First & last" || valuePointer(item.Author) != "M. Lee; Study group" || item.PublishedAt.Day() != 22 || valuePointer(item.DOI) != "10.1007/s10887-026-003" {
		t.Errorf("item %+v", item)
	}
	if _, err := NewParser().JournalEntries(src, data(bad), now); err == nil {
		t.Error("invalid response considered a successful fetch")
	}
}

func TestQiushiUsesOfficialDatedContentsOnly(t *testing.T) {
	src := domain.JournalSourceFor("https://rss.cnki.net/knavi/rss/QUSI")
	const issue = "https://www.qstheory.cn/20261215/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/c.html"
	const article = "https://www.qstheory.cn/20261215/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/c.html"
	get := func(raw string) ([]byte, error) {
		switch raw {
		case qiushiIndex:
			return []byte(`<a href="https://other.org/20261215/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/c.html"><img alt="2026年第24期"></a><a href="` + issue + `"><img alt="2026年第24期"></a>`), nil
		case issue:
			return []byte(`<title>2026年第24期《求是》目录 - 求是网</title><meta name="publishdate" content="2026-12-16">
 <div id="detailContent"><p><a href="` + article + `">示例</a><a href="` + article + `">文章</a> / 甲</p>
 <p><a href="https://other.org/20261215/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/c.html">无关</a> / 乙</p>
 <p><a href="` + article + `">重复</a> / 丙</p></div>`), nil
		default:
			t.Fatalf("unexpected destination %s", raw)
			return nil, nil
		}
	}
	date := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	list, err := NewParser().JournalEntries(src, get, date)
	if err != nil || len(list) != 1 || list[0].Title != "示例文章" || valuePointer(list[0].Author) != "甲" || list[0].PublishedAt.UTC().Format(time.RFC3339) != "2026-12-15T16:00:00Z" {
		t.Fatalf("contents %+v: %v", list, err)
	}
	for _, target := range []string{"https://www.qstheory.cn.fake.org/a", "//other.test/b", "javascript:alert(1)", "/qs/mulu.htm", issue + "?link=abc/../"} {
		got := qiushiLink(qiushiIndex, target)
		if got != "" && got != issue {
			t.Fatalf("unexpected page %q", got)
		}
	}
}

func TestWileySupplementGuardsJournalIdentity(t *testing.T) {
	src := domain.JournalSourceFor("https://econtheory.org/ojs/rss/article.rss")
	for _, tc := range []struct {
		title, doi string
		ok         bool
	}{{"Wiley: Theoretical Economics", "10.3982/TE001", true}, {"Other journal", "10.3982/TE001", false}, {"Theoretical Economics", "10.1257/XYZ", false}} {
		get := func(raw string) ([]byte, error) {
			if raw != domain.WileyTheoreticalEconomics {
				t.Fatal(raw)
			}
			return []byte(fmt.Sprintf(`<rss version="2.0"><channel><title>%s</title><link>https://onlinelibrary.wiley.com</link><description>contents</description>
   <item><title>Example</title><pubDate>Tue, 01 Dec 2026 12:00:00 GMT</pubDate><link>https://onlinelibrary.wiley.com/doi/%s?af=R</link></item></channel></rss>`, tc.title, tc.doi)), nil
		}
		got, err := NewParser().JournalEntries(src, get, time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC))
		if (err == nil) != tc.ok || tc.ok && (len(got) != 1 || valuePointer(got[0].DOI) != "10.3982/te001") {
			t.Errorf("%+v: %+v %v", tc, got, err)
		}
	}
}
