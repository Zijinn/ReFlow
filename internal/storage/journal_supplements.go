package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

var ErrSupplementUnavailable = errors.New("no verified supplement for this source")

// Consent is bound to the original address and is rechecked on commit. A
// concurrent unsubscribe, opt-out, restore or URL change invalidates a fetch.
type JournalConsent struct {
	FeedID    string
	URL       string
	GrantID   string
	Source    domain.JournalSource
	LastCheck time.Time
	Active    bool
	Failed    bool
}

func visibleWileyFeed(ctx context.Context, q rowQueryer, profileID string) (string, error) {
	var id string
	err := q.QueryRowContext(ctx, `SELECT s.feed_id FROM active_subscriptions s JOIN feeds f ON s.feed_id=f.id
		WHERE s.profile_id=? AND f.url=? AND s.hide_from_timeline=0
		ORDER BY COALESCE(s.folder_id, ''), s.position, COALESCE(s.title_override, f.title) COLLATE NOCASE, s.id LIMIT 1`,
		profileID, domain.WileyTheoreticalEconomics).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func setJournalConsent(ctx context.Context, tx *sql.Tx, id string, enabled bool, now time.Time) error {
	if !enabled {
		_, err := tx.ExecContext(ctx, "DELETE FROM journal_supplements WHERE feed_id=?", id)
		return err
	}
	var raw string
	if err := tx.QueryRowContext(ctx, "SELECT url FROM feeds WHERE id=?", id).Scan(&raw); err != nil {
		return err
	}
	source := domain.JournalSourceFor(raw)
	if source.Provider == "" {
		return ErrSupplementUnavailable
	}
	if source.Provider == "wiley" {
		existing, err := visibleWileyFeed(ctx, tx, domain.DefaultProfileID)
		if err != nil {
			return err
		}
		if existing != "" {
			return ErrSupplementUnavailable
		}
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO journal_supplements(feed_id,source_url,provider,enabled_at,grant_id)
  VALUES(?,?,?,?,lower(hex(randomblob(16))))
  ON CONFLICT(feed_id) DO UPDATE SET source_url=excluded.source_url,provider=excluded.provider,
  enabled_at=excluded.enabled_at,grant_id=excluded.grant_id,last_checked_at=NULL,last_success_at=NULL,last_error=NULL,active=0
  WHERE source_url<>excluded.source_url OR provider<>excluded.provider`, id, raw, source.Provider, formatTime(now))
	return err
}

func GetJournalConsent(ctx context.Context, db *sql.DB, f domain.Feed) (*JournalConsent, error) {
	source := domain.JournalSourceFor(f.URL)
	if source.Provider == "" {
		return nil, nil
	}
	c := &JournalConsent{FeedID: f.ID, URL: f.URL, Source: source}
	var last sql.NullString
	err := db.QueryRowContext(ctx, `SELECT grant_id,last_checked_at,active,last_error IS NOT NULL
  FROM journal_supplements WHERE feed_id=? AND source_url=? AND provider=?`, f.ID, f.URL, source.Provider).
		Scan(&c.GrantID, &last, &c.Active, &c.Failed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if source.Provider == "wiley" {
		existing, err := visibleWileyFeed(ctx, db, domain.DefaultProfileID)
		if err != nil {
			return nil, err
		}
		if existing != "" {
			return nil, nil
		}
	}
	if last.Valid {
		c.LastCheck = parseTime(last.String)
	}
	return c, nil
}

func StandbyJournalSupplement(ctx context.Context, db *sql.DB, c *JournalConsent) error {
	if c == nil || !c.Active {
		return nil
	}
	_, err := db.ExecContext(ctx, `UPDATE journal_supplements SET active=0,last_error=NULL
 WHERE feed_id=? AND grant_id=? AND source_url=?`, c.FeedID, c.GrantID, c.URL)
	return err
}

// A supplement only fills missing items. It cannot replace the primary URL,
// validators, refresh schedule, success, failure count, or existing article body.
func SaveJournalSupplement(ctx context.Context, db *sql.DB, c JournalConsent, items []domain.ParsedEntry, failure string) ([]string, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if failure == "" && len(items) == 0 {
		return nil, errors.New("empty supplement")
	}
	now := time.Now().UTC()
	result, err := tx.ExecContext(ctx, `UPDATE journal_supplements SET active=1,last_checked_at=?,
  last_success_at=CASE WHEN ?='' THEN ? ELSE last_success_at END,last_error=NULLIF(?,'')
  WHERE feed_id=? AND grant_id=? AND source_url=? AND provider=?
  AND EXISTS (SELECT 1 FROM active_subscriptions s JOIN feeds f ON f.id=s.feed_id
      WHERE s.feed_id=? AND f.url=? AND s.profile_id=?)`,
		formatTime(now), failure, formatTime(now), failure, c.FeedID, c.GrantID, c.URL, c.Source.Provider, c.FeedID, c.URL, domain.DefaultProfileID)
	if err != nil {
		return nil, fmt.Errorf("update journal supplement: %w", err)
	}
	if n, err := result.RowsAffected(); err != nil {
		return nil, err
	} else if n == 0 {
		return nil, ErrNotFound
	}
	var ids []string
	if failure == "" {
		// Crossref includes older issues. Allow a one-week overlap for delayed
		// deposits without flooding the timeline on the first use.
		var newest sql.NullString
		if err := tx.QueryRowContext(ctx, "SELECT MAX(published_at) FROM entries WHERE feed_id=? AND published_at<=?", c.FeedID, formatTime(now)).Scan(&newest); err != nil {
			return nil, err
		}
		fresh := make([]domain.ParsedEntry, 0, len(items))
		for _, entry := range items {
			if newest.Valid && entry.PublishedAt.Before(parseTime(newest.String).Add(-7*24*time.Hour)) {
				continue
			}
			fresh = append(fresh, entry)
		}
		ids, err = saveEntries(ctx, tx, domain.DefaultProfileID, c.FeedID, fresh, now, fromSupplement)
		if err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return ids, nil
}
