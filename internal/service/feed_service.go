package service

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"

	readability "codeberg.org/readeck/go-readability/v2"
	"github.com/Zijinn/ReFlow/internal/domain"
	feedcore "github.com/Zijinn/ReFlow/internal/feed"
	"github.com/Zijinn/ReFlow/internal/opml"
	"github.com/Zijinn/ReFlow/internal/storage"
)

type AddFeedInput struct {
	preserveArchive bool
	URL             string
	FolderID        *string
	TitleOverride   *string
}

// SanitizeSnapshot re-runs the feed allow-list over HTML that arrived inside a
// portable snapshot. Snapshots are user/remote input and are inserted without
// going through the parser otherwise.
func (s *FeedService) SanitizeSnapshot(document storage.BackupDocument) storage.BackupDocument {
	for _, table := range document.Tables {
		if sanitize := s.BackupRowSanitizer(table); sanitize != nil {
			for _, row := range table.Rows {
				sanitize(row)
			}
		}
	}
	return document
}

// BackupRowSanitizer shares the same content policy for cloud snapshots and
// on-disk portable backups. Resolve the columns once per table.
func (s *FeedService) BackupRowSanitizer(table storage.BackupTable) func([]storage.BackupValue) {
	var urlColumns []string
	switch table.Name {
	case "feeds":
		urlColumns = []string{"url", "canonical_url", "site_url", "icon_url"}
	case "entries":
		urlColumns = []string{"canonical_url", "lead_image_url", "audio_url", "video_url"}
	case "entry_contents":
	default:
		return nil
	}
	indexOf := make(map[string]int, len(table.Columns))
	for i, col := range table.Columns {
		indexOf[col] = i
	}
	if len(urlColumns) > 0 {
		return func(row []storage.BackupValue) { sanitizeSnapshotURLs(row, indexOf, urlColumns...) }
	}
	sanitizeColumn := func(row []storage.BackupValue, htmlColumn, textColumn string) {
		htmlIndex, ok := indexOf[htmlColumn]
		if !ok || htmlIndex >= len(row) || row[htmlIndex].Kind != "text" {
			return
		}
		if strings.TrimSpace(row[htmlIndex].Text) == "" {
			return
		}
		sanitized, plainText := s.parser.SanitizeHTML(row[htmlIndex].Text, "")
		row[htmlIndex].Text = sanitized
		if textIndex, ok := indexOf[textColumn]; ok && textIndex < len(row) {
			row[textIndex] = storage.BackupValue{Kind: "text", Text: plainText}
		}
	}
	return func(row []storage.BackupValue) {
		sanitizeColumn(row, "sanitized_html", "plain_text")
		sanitizeColumn(row, "readability_html", "readability_text")
	}
}

func sanitizeSnapshotURLs(row []storage.BackupValue, indexOf map[string]int, columns ...string) {
	for _, column := range columns {
		index, ok := indexOf[column]
		if !ok {
			continue
		}
		if index >= len(row) || row[index].Kind != "text" {
			continue
		}
		value := strings.TrimSpace(row[index].Text)
		parsed, err := url.Parse(value)
		if value == "" || (err == nil && parsed.Host != "" && (parsed.Scheme == "http" || parsed.Scheme == "https")) {
			row[index].Text = value
			continue
		}
		row[index].Text = ""
	}
}

func (s *FeedService) FetchReadability(ctx context.Context, entryID string) error {
	entry, err := storage.GetEntry(ctx, s.db, domain.DefaultProfileID, entryID)
	if err != nil {
		return err
	}
	if entry.CanonicalURL == nil {
		return errors.New("entry does not have a canonical URL")
	}
	fetched, err := s.fetcher.Fetch(ctx, *entry.CanonicalURL, feedcore.Validators{})
	if err != nil {
		return err
	}
	pageURL, err := url.Parse(fetched.URL)
	if err != nil {
		return fmt.Errorf("parse article URL: %w", err)
	}
	article, err := readability.FromReader(bytes.NewReader(fetched.Body), pageURL)
	if err != nil {
		return fmt.Errorf("extract readable article: %w", err)
	}
	var rendered bytes.Buffer
	if err := article.RenderHTML(&rendered); err != nil {
		return fmt.Errorf("render readable article: %w", err)
	}
	sanitized, plainText := s.parser.SanitizeHTML(rendered.String(), fetched.URL)
	if strings.TrimSpace(plainText) == "" {
		return errors.New("readability extraction returned no content")
	}
	return storage.SaveReadabilityContent(ctx, s.db, entryID, sanitized, plainText)
}

type ImportProgress func(current, total int)

type FeedService struct {
	db         *sql.DB
	fetcher    *feedcore.Fetcher
	parser     *feedcore.Parser
	discoverer *feedcore.Discoverer
	rssHubBase string
}

func NewFeedService(db *sql.DB, fetcher *feedcore.Fetcher) *FeedService {
	if fetcher == nil {
		fetcher = feedcore.NewFetcher()
	}
	parser := feedcore.NewParser()
	return &FeedService{
		db:         db,
		fetcher:    fetcher,
		parser:     parser,
		discoverer: feedcore.NewDiscoverer(fetcher, parser),
		rssHubBase: feedcore.DefaultRSSHubBase,
	}
}

const maxEntriesPerRefresh = 1000

// limitParsedEntries caps one refresh at the newest items. A 10 MiB feed can
// hold tens of thousands of tiny items; writing all of them in one transaction
// holds the SQLite writer lock for minutes and can exceed rule-query parameter
// limits. The cap keeps refresh latency bounded for hostile or archival feeds.
func limitParsedEntries(parsed domain.ParsedFeed) domain.ParsedFeed {
	if len(parsed.Entries) <= maxEntriesPerRefresh {
		return parsed
	}
	sort.SliceStable(parsed.Entries, func(i, j int) bool {
		return parsed.Entries[i].PublishedAt.After(parsed.Entries[j].PublishedAt)
	})
	parsed.Entries = parsed.Entries[:maxEntriesPerRefresh]
	return parsed
}

func (s *FeedService) SetRSSHubBase(base string) {
	if strings.TrimSpace(base) != "" {
		s.rssHubBase = strings.TrimRight(strings.TrimSpace(base), "/")
	}
}

func (s *FeedService) AddFeed(ctx context.Context, input AddFeedInput) (domain.Feed, error) {
	target, err := feedcore.TransformRSSHubURL(input.URL, s.rssHubBase)
	if err != nil {
		return domain.Feed{}, err
	}
	fetched, err := s.fetcher.Fetch(ctx, target, feedcore.Validators{})
	if err != nil {
		return domain.Feed{}, err
	}
	parsed, err := s.parser.Parse(fetched.Body, fetched.URL)
	if err != nil {
		return domain.Feed{}, err
	}
	parsed = limitParsedEntries(parsed)
	canonicalURL, err := feedcore.NormalizeURL(fetched.URL)
	if err != nil {
		return domain.Feed{}, err
	}
	stored, err := storage.SaveFeedSubscription(
		ctx, s.db, target, canonicalURL, parsed, fetched.ETag, fetched.LastModified,
		storage.SubscriptionInput{ProfileID: domain.DefaultProfileID, FolderID: input.FolderID, TitleOverride: input.TitleOverride, PreserveArchive: input.preserveArchive},
	)
	if err != nil {
		return domain.Feed{}, err
	}
	if err := storage.ApplyRulesToFeed(ctx, s.db, domain.DefaultProfileID, stored.ID, nil); err != nil {
		return domain.Feed{}, err
	}
	return stored, nil
}

func (s *FeedService) Discover(ctx context.Context, rawURL string) ([]domain.FeedCandidate, error) {
	target, err := feedcore.TransformRSSHubURL(rawURL, s.rssHubBase)
	if err != nil {
		return nil, err
	}
	return s.discoverer.Discover(ctx, target)
}

func (s *FeedService) RefreshFeed(ctx context.Context, feedID string) (int, error) {
	stored, err := storage.GetSubscribedFeed(ctx, s.db, domain.DefaultProfileID, feedID)
	if err != nil {
		return 0, err
	}
	fetched, err := s.fetcher.Fetch(ctx, stored.URL, feedcore.Validators{
		ETag:         stored.ETag,
		LastModified: stored.LastModified,
	})
	if err != nil {
		code := "refresh_error"
		var fetchError *feedcore.FetchError
		if errors.As(err, &fetchError) {
			code = fetchError.Code
		}
		_ = storage.MarkFeedFailure(ctx, s.db, feedID, code, err.Error())
		return 0, err
	}
	if fetched.NotModified {
		return 0, storage.MarkFeedNotModified(ctx, s.db, feedID)
	}
	parsed, err := s.parser.Parse(fetched.Body, fetched.URL)
	if err != nil {
		_ = storage.MarkFeedFailure(ctx, s.db, feedID, "parse_error", err.Error())
		return 0, err
	}
	parsed = limitParsedEntries(parsed)
	inserted, err := storage.SaveFeedRefresh(ctx, s.db, domain.DefaultProfileID, feedID, parsed, fetched.ETag, fetched.LastModified)
	if err != nil {
		return 0, err
	}
	if err := storage.ApplyRulesToFeed(ctx, s.db, domain.DefaultProfileID, feedID, inserted); err != nil {
		return len(inserted), err
	}
	return len(inserted), nil
}

func (s *FeedService) ImportOPML(ctx context.Context, data []byte, progress ImportProgress) (int, error) {
	sources, err := opml.Parse(data)
	if err != nil {
		return 0, err
	}
	imported := 0
	var failures []error
	for index, source := range sources {
		var parentID *string
		for _, folderName := range source.FolderPath {
			folder, folderErr := storage.EnsureFolder(ctx, s.db, domain.DefaultProfileID, parentID, folderName)
			if folderErr != nil {
				failures = append(failures, fmt.Errorf("folder %q: %w", folderName, folderErr))
				parentID = nil
				break
			}
			folderID := folder.ID
			parentID = &folderID
		}
		if _, addErr := s.AddFeed(ctx, AddFeedInput{
			URL:           source.XMLURL,
			FolderID:      parentID,
			TitleOverride: stringPointer(source.Title),
		}); addErr != nil {
			failures = append(failures, fmt.Errorf("import %s: %w", source.XMLURL, addErr))
		} else {
			imported++
		}
		if progress != nil {
			progress(index+1, len(sources))
		}
	}
	return imported, errors.Join(failures...)
}

func (s *FeedService) ExportOPML(ctx context.Context) ([]byte, error) {
	feeds, err := storage.ListFeeds(ctx, s.db, domain.DefaultProfileID)
	if err != nil {
		return nil, err
	}
	subscriptions, err := storage.ListSubscriptions(ctx, s.db, domain.DefaultProfileID)
	if err != nil {
		return nil, err
	}
	folders, err := storage.ListFolders(ctx, s.db, domain.DefaultProfileID)
	if err != nil {
		return nil, err
	}
	feedByID := make(map[string]domain.Feed, len(feeds))
	for _, item := range feeds {
		feedByID[item.ID] = item
	}
	folderByID := make(map[string]domain.Folder, len(folders))
	for _, item := range folders {
		folderByID[item.ID] = item
	}
	sources := make([]opml.Source, 0, len(subscriptions))
	for _, subscription := range subscriptions {
		stored, exists := feedByID[subscription.FeedID]
		if !exists {
			continue
		}
		sources = append(sources, opml.Source{
			Title:      subscription.Title,
			XMLURL:     stored.URL,
			HTMLURL:    valuePointer(stored.SiteURL),
			FolderPath: buildFolderPath(subscription.FolderID, folderByID),
		})
	}
	return opml.Export("ReFlow subscriptions", sources)
}

func buildFolderPath(folderID *string, folders map[string]domain.Folder) []string {
	if folderID == nil {
		return nil
	}
	path := make([]string, 0)
	seen := make(map[string]struct{})
	current := folderID
	for current != nil {
		if _, exists := seen[*current]; exists {
			break
		}
		seen[*current] = struct{}{}
		folder, exists := folders[*current]
		if !exists {
			break
		}
		path = append([]string{folder.Name}, path...)
		current = folder.ParentID
	}
	return path
}

func stringPointer(value string) *string {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	return &value
}

func valuePointer(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
