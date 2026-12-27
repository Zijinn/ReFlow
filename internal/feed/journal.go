package feed

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/PuerkitoBio/goquery"
	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/mmcdole/gofeed"
)

const (
	qiushiIndex = "https://www.qstheory.cn/qs/mulu.htm"
	wileyTE     = domain.WileyTheoreticalEconomics
)

var errJournalData = errors.New("no matching journal articles with valid dates")

// JournalEntries accepts only fixed destinations and uses the caller's normal
// feed transport, including the URL policy, redirect checks and size ceiling.
func (p *Parser) JournalEntries(src domain.JournalSource, get func(string) ([]byte, error), now time.Time) ([]domain.ParsedEntry, error) {
	items, err := p.loadJournal(src, get, now)
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, errJournalData
	}
	return items, nil
}

func (p *Parser) loadJournal(src domain.JournalSource, get func(string) ([]byte, error), now time.Time) ([]domain.ParsedEntry, error) {
	switch src.Provider {
	case "crossref":
		raw := "https://api.crossref.org/journals/" + url.PathEscape(src.ISSN) + "/works?filter=type:journal-article&sort=published&order=desc&rows=30&select=DOI,title,author,published,published-online,container-title,ISSN,type"
		b, err := get(raw)
		if err != nil {
			return nil, err
		}
		return p.crossrefEntries(b, src, now)
	case "wiley":
		b, err := get(wileyTE)
		if err != nil {
			return nil, err
		}
		return p.wileyEntries(b, now)
	case "qiushi":
		index, err := get(qiushiIndex)
		if err != nil {
			return nil, err
		}
		issue, err := qiushiIssue(index)
		if err != nil {
			return nil, err
		}
		body, err := get(issue)
		if err != nil {
			return nil, err
		}
		return p.qiushiEntries(body, issue, now)
	default:
		return nil, errJournalData
	}
}

func (p *Parser) wileyEntries(b []byte, now time.Time) ([]domain.ParsedEntry, error) {
	var items []domain.ParsedEntry
	f, err := gofeed.NewParser().Parse(bytes.NewReader(b))
	if err != nil {
		return nil, errJournalData
	}
	if !strings.Contains(strings.ToLower(f.Title), "theoretical economics") {
		return nil, errJournalData
	}
	for _, v := range f.Items {
		if v.PublishedParsed == nil && v.UpdatedParsed == nil {
			continue
		}
		e := normalizeItem(p, v, wileyTE, now)
		link, err := url.Parse(valuePointer(e.CanonicalURL))
		if err != nil || link.Scheme != "https" || link.Hostname() != "onlinelibrary.wiley.com" ||
			!strings.HasPrefix(strings.ToLower(link.Path), "/doi/10.3982/te") {
			continue
		}
		if e.DOI == nil {
			e.DOI = stringValuePointer(normalizeFeedDOI(strings.TrimPrefix(link.Path, "/doi/")))
		}
		if !strings.HasPrefix(valuePointer(e.DOI), "10.3982/te") || e.PublishedAt.After(now.Add(24*time.Hour)) {
			continue
		}
		e.GUID = stringValuePointer("reflow-supplement:wiley:" + *e.DOI)
		items = append(items, e)
	}
	return items, nil
}

type crossrefDate struct {
	Parts [][]int `json:"date-parts"`
}

func (d crossrefDate) time() time.Time {
	if len(d.Parts) == 0 || len(d.Parts[0]) != 3 {
		return time.Time{}
	}
	v := d.Parts[0]
	if v[0] < 1500 || v[0] > 9999 || v[1] < 1 || v[1] > 12 || v[2] < 1 || v[2] > 31 {
		return time.Time{}
	}
	t := time.Date(v[0], time.Month(v[1]), v[2], 0, 0, 0, 0, time.UTC)
	if t.Day() != v[2] {
		return time.Time{}
	}
	return t
}

func (p *Parser) crossrefEntries(b []byte, src domain.JournalSource, now time.Time) ([]domain.ParsedEntry, error) {
	var data struct {
		Status  string
		Message struct {
			Items []struct {
				DOI       string
				ISSN      []string
				Type      string
				Title     []string
				Author    []struct{ Given, Family, Name string }
				Published crossrefDate
				Online    crossrefDate `json:"published-online"`
			}
		}
	}
	if err := json.Unmarshal(b, &data); err != nil || data.Status != "ok" || len(data.Message.Items) > 30 {
		return nil, errJournalData
	}
	var items []domain.ParsedEntry
	for _, row := range data.Message.Items {
		if row.Type != "journal-article" || !slices.Contains(row.ISSN, src.ISSN) || len(row.Title) == 0 {
			continue
		}
		doi := strings.ToLower(strings.TrimSpace(row.DOI))
		link := "https://doi.org/" + doi
		if !strings.HasPrefix(doi, src.DOIStem) || domain.ArticleDOI(link) != doi {
			continue
		}
		date := row.Online.time()
		if date.IsZero() {
			date = row.Published.time()
		}
		if date.IsZero() || date.After(now.Add(24*time.Hour)) {
			continue
		}
		var authors []string
		for _, author := range row.Author {
			name := strings.TrimSpace(author.Given + " " + author.Family)
			if name == "" {
				name = strings.TrimSpace(author.Name)
			}
			if name != "" {
				authors = append(authors, name)
			}
		}
		title := strings.TrimSpace(html.UnescapeString(row.Title[0]))
		if title == "" {
			continue
		}
		entry := p.journalEntry("crossref", title, strings.Join(authors, "; "), link, date)
		entry.DOI = &doi
		items = append(items, entry)
	}
	return items, nil
}

func (p *Parser) journalEntry(provider, title, author, link string, date time.Time) domain.ParsedEntry {
	return normalizeItem(p, &gofeed.Item{GUID: "reflow-supplement:" + provider + ":" + link,
		Title: title, Link: link, Author: &gofeed.Person{Name: author}, PublishedParsed: &date}, link, date)
}

var (
	issuePattern = regexp.MustCompile(`^[0-9]{4}年第[0-9]{1,2}期$`)
	qiushiPage   = regexp.MustCompile(`^/[0-9]{8}/[a-fA-F0-9]{32}/c\.html$`)
)

// Accept only same-site issue and article pages. Navigation, advertising,
// archives, and malformed or foreign links are not fetch instructions.
func qiushiLink(base, href string) string {
	root, _ := url.Parse(base)
	u, err := root.Parse(strings.TrimSpace(href))
	if err != nil || u.User != nil || u.Scheme != "https" || u.Host != "www.qstheory.cn" || !qiushiPage.MatchString(u.Path) {
		return ""
	}
	return "https://www.qstheory.cn" + u.Path
}

func qiushiIssue(b []byte) (string, error) {
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(b))
	if err != nil {
		return "", errJournalData
	}
	var issue string
	doc.Find("a[href] img[alt]").EachWithBreak(func(_ int, img *goquery.Selection) bool {
		if !issuePattern.MatchString(strings.TrimSpace(img.AttrOr("alt", ""))) {
			return true
		}
		issue = qiushiLink(qiushiIndex, img.Closest("a").AttrOr("href", ""))
		return issue == ""
	})
	if issue == "" {
		return "", fmt.Errorf("issue index: %w", errJournalData)
	}
	return issue, nil
}

func (p *Parser) qiushiEntries(b []byte, issue string, now time.Time) ([]domain.ParsedEntry, error) {
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(b))
	if err != nil || !strings.Contains(doc.Find("title").Text(), "《求是》目录") {
		return nil, errJournalData
	}
	date, err := time.ParseInLocation("2006-01-02", doc.Find(`meta[name="publishdate"]`).AttrOr("content", ""), time.FixedZone("CST", 8*3600))
	if err != nil || date.After(now.Add(24*time.Hour)) {
		return nil, errJournalData
	}
	var items []domain.ParsedEntry
	seen := map[string]bool{}
	doc.Find("#detailContent p").Each(func(_ int, row *goquery.Selection) {
		a := row.Find("a[href]").First()
		if a.Length() == 0 {
			return
		}
		link := qiushiLink(issue, a.AttrOr("href", ""))
		if link == "" || seen[link] || link == issue {
			return
		}
		text := strings.TrimSpace(row.Text())
		title, byline, hasAuthor := strings.Cut(text, "/")
		title = collapseWhitespace(title)
		if !hasAuthor || title == "" || title == "本期导读" || strings.TrimSpace(a.Text()) == "" {
			return
		}
		seen[link] = true
		items = append(items, p.journalEntry("qiushi", title, collapseWhitespace(byline), link, date))
	})
	return items, nil
}
