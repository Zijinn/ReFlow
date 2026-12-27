package service

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
	feedcore "github.com/Zijinn/ReFlow/internal/feed"
	"github.com/Zijinn/ReFlow/internal/storage"
)

type fetchJournalURL func(context.Context, string, feedcore.Validators) (feedcore.FetchResult, error)

func (s *FeedService) refreshFeed(ctx context.Context, feedID string, fetch fetchJournalURL) (int, error) {
	stored, err := storage.GetSubscribedFeed(ctx, s.db, domain.DefaultProfileID, feedID)
	if err != nil {
		return 0, err
	}
	c, err := storage.GetJournalConsent(ctx, s.db, stored)
	if err != nil {
		return 0, err
	}
	checkDates := c != nil && c.Source.CheckPublicationDate()
	validators := feedcore.Validators{ETag: stored.ETag, LastModified: stored.LastModified}
	// Age is determined from the primary response alone.
	if checkDates {
		validators = feedcore.Validators{}
	}
	fetched, err := fetch(ctx, stored.URL, validators)
	if err != nil {
		return s.handlePrimaryFailure(ctx, stored.ID, c, fetch, err)
	}
	if fetched.NotModified {
		if err := storage.MarkFeedNotModified(ctx, s.db, feedID); err != nil {
			return 0, err
		}
		return 0, storage.StandbyJournalSupplement(ctx, s.db, c)
	}
	parsed, err := s.parser.Parse(fetched.Body, fetched.URL)
	if err != nil {
		if saveErr := storage.MarkFeedFailure(ctx, s.db, feedID, "parse_error", err.Error()); saveErr != nil {
			return 0, saveErr
		}
		return 0, err
	}
	parsed = limitParsedEntries(parsed)
	inserted, err := storage.SaveFeedRefresh(ctx, s.db, domain.DefaultProfileID, feedID, parsed, fetched.ETag, fetched.LastModified)
	if err != nil {
		return 0, err
	}
	if err = storage.ApplyRulesToFeed(ctx, s.db, domain.DefaultProfileID, feedID, inserted); err != nil {
		return len(inserted), err
	}
	if checkDates && stalePrimary(parsed.Entries, time.Now()) {
		extra, err := s.refreshJournalSupplement(ctx, *c, fetch)
		return len(inserted) + extra, err
	}
	return len(inserted), storage.StandbyJournalSupplement(ctx, s.db, c)
}

// Only transport failures and server errors may trigger a second provider.
// Invalid URLs, policy denials and authentication prompts remain local.
func (s *FeedService) handlePrimaryFailure(ctx context.Context, id string, c *storage.JournalConsent, fetch fetchJournalURL, cause error) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	code := "refresh_error"
	var fe *feedcore.FetchError
	if errors.As(cause, &fe) {
		code = fe.Code
	}
	if err := storage.MarkFeedFailure(ctx, s.db, id, code, cause.Error()); err != nil {
		return 0, err
	}
	if c != nil && maySupplement(fe) {
		return s.refreshJournalSupplement(ctx, *c, fetch)
	}
	return 0, cause
}

func maySupplement(fe *feedcore.FetchError) bool {
	return fe != nil && fe.Temporary && (fe.StatusCode >= 500 || fe.Code == "network_error" || fe.Code == "timeout")
}

func stalePrimary(entries []domain.ParsedEntry, now time.Time) bool {
	cutoff := now.Add(-180 * 24 * time.Hour)
	for _, item := range entries {
		if !item.PublishedAt.Before(cutoff) {
			return false
		}
	}
	return true
}

func (s *FeedService) refreshJournalSupplement(ctx context.Context, c storage.JournalConsent, fetch fetchJournalURL) (int, error) {
	// Limit checks even if a subscription polls every few minutes.
	if c.Active && time.Since(c.LastCheck) < 6*time.Hour {
		if c.Failed {
			return 0, errors.New("journal supplement waiting for retry")
		}
		return 0, nil
	}
	entries, err := s.fetchSupplement(ctx, c.Source, fetch)
	if err != nil {
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		if errors.Is(err, errJournalRateLimited) {
			return 0, err
		}
		code := supplementErrorCode(err)
		if _, saveErr := storage.SaveJournalSupplement(ctx, s.db, c, nil, code); saveErr != nil {
			return 0, saveErr
		}
		return 0, fmt.Errorf("%s journal supplement: %s", c.Source.Provider, code)
	}
	ids, err := storage.SaveJournalSupplement(ctx, s.db, c, entries, "")
	if err != nil {
		return 0, err
	}
	return len(ids), storage.ApplyRulesToFeed(ctx, s.db, domain.DefaultProfileID, c.FeedID, ids)
}

var errJournalRateLimited = errors.New("journal metadata service rate limited")

// Only the network step needs serialization. Release the gate before database
// writes so unrelated rules and queries cannot delay the next journal request.
func (s *FeedService) fetchSupplement(ctx context.Context, source domain.JournalSource, fetch fetchJournalURL) ([]domain.ParsedEntry, error) {
	if source.Provider == "crossref" {
		select {
		case s.journalGate <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		defer func() { <-s.journalGate }()
		if err := s.waitForCrossref(ctx); err != nil {
			return nil, err
		}
	}
	fetchCtx, cancel := context.WithTimeout(ctx, 50*time.Second)
	defer cancel()
	entries, err := s.parser.JournalEntries(source, func(raw string) ([]byte, error) {
		got, err := fetch(fetchCtx, raw, feedcore.Validators{})
		if err != nil {
			return nil, err
		}
		expected, err := url.Parse(raw)
		if err != nil {
			return nil, err
		}
		actual, err := url.Parse(got.URL)
		if err != nil || actual.Scheme != "https" || actual.Host != expected.Host {
			return nil, errors.New("unexpected journal redirect")
		}
		return got.Body, nil
	}, time.Now())
	var fe *feedcore.FetchError
	if source.Provider == "crossref" && errors.As(err, &fe) && fe.StatusCode == 429 {
		s.journalNext = time.Now().Add(time.Minute)
	}
	return entries, err
}

// The caller holds journalGate while checking and updating journalNext.
func (s *FeedService) waitForCrossref(ctx context.Context) error {
	wait := time.Until(s.journalNext)
	if wait > time.Second {
		return errJournalRateLimited
	}
	if wait > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	s.journalNext = time.Now().Add(time.Second)
	return nil
}

func supplementErrorCode(err error) string {
	var fe *feedcore.FetchError
	if !errors.As(err, &fe) {
		return "invalid_journal_data"
	}
	if fe.StatusCode != 0 {
		return fmt.Sprintf("HTTP %d", fe.StatusCode)
	}
	return fe.Code
}
