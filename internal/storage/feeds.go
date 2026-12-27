package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/google/uuid"
)

var ErrNotFound = errors.New("not found")

const feedColumns = `
	id, url, canonical_url, site_url, title, description, icon_url, format,
	content_kind, etag, last_modified, last_checked_at, last_success_at, next_check_at,
	failure_count, last_error_code, last_error_message, created_at, updated_at`

func GetFeed(ctx context.Context, db *sql.DB, feedID string) (domain.Feed, error) {
	row := db.QueryRowContext(ctx, "SELECT "+feedColumns+" FROM feeds WHERE id = ?", feedID)
	feed, err := scanFeed(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Feed{}, ErrNotFound
	}
	return feed, err
}

func GetSubscribedFeed(ctx context.Context, db *sql.DB, profileID, feedID string) (domain.Feed, error) {
	row := db.QueryRowContext(ctx, `SELECT `+qualifiedFeedColumns("f")+` FROM feeds f
    JOIN active_subscriptions s ON s.feed_id = f.id WHERE s.profile_id = ? AND f.id = ?`, profileID, feedID)
	feed, err := scanFeed(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Feed{}, ErrNotFound
	}
	return feed, err
}

func GetFeedByCanonicalURL(ctx context.Context, db *sql.DB, canonicalURL string) (domain.Feed, error) {
	row := db.QueryRowContext(ctx, "SELECT "+feedColumns+" FROM feeds WHERE canonical_url = ?", canonicalURL)
	feed, err := scanFeed(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Feed{}, ErrNotFound
	}
	return feed, err
}

func ListFeeds(ctx context.Context, db *sql.DB, profileID string) ([]domain.Feed, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT `+qualifiedFeedColumns("f")+`
		FROM feeds f
		JOIN active_subscriptions s ON s.feed_id = f.id
		WHERE s.profile_id = ?
		ORDER BY COALESCE(s.title_override, f.title) COLLATE NOCASE, f.id`, profileID)
	if err != nil {
		return nil, fmt.Errorf("list feeds: %w", err)
	}
	defer rows.Close()

	feeds := make([]domain.Feed, 0)
	for rows.Next() {
		feed, err := scanFeed(rows)
		if err != nil {
			return nil, err
		}
		feeds = append(feeds, feed)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate feeds: %w", err)
	}
	return feeds, nil
}

func SaveNewFeed(
	ctx context.Context,
	db *sql.DB,
	profileID string,
	sourceURL string,
	canonicalURL string,
	parsed domain.ParsedFeed,
	etag *string,
	lastModified *string,
	folderID *string,
	titleOverride *string,
) (domain.Feed, error) {
	return SaveFeedSubscription(ctx, db, sourceURL, canonicalURL, parsed, etag, lastModified, SubscriptionInput{
		ProfileID: profileID, FolderID: folderID, TitleOverride: titleOverride,
	})
}

type SubscriptionInput struct {
	ProfileID               string
	FolderID, TitleOverride *string
	PreserveArchive         bool
}

var ErrSubscriptionArchived = errors.New("subscription was archived")

func SaveFeedSubscription(ctx context.Context, db *sql.DB, sourceURL, canonicalURL string, parsed domain.ParsedFeed, etag, lastModified *string, input SubscriptionInput) (domain.Feed, error) {
	profileID := input.ProfileID
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.Feed{}, fmt.Errorf("begin save feed transaction: %w", err)
	}
	defer tx.Rollback()

	feedID := uuid.NewString()
	now := time.Now().UTC()
	nextCheck := now.Add(30 * time.Minute)
	contentKind := domain.DetectContentKind(canonicalURL, parsed.SiteURL, parsed.Entries)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO feeds (
			id, url, canonical_url, site_url, title, description, icon_url, format,
			content_kind, etag, last_modified, last_checked_at, last_success_at, next_check_at,
			failure_count, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
		ON CONFLICT(canonical_url) DO UPDATE SET
			url = excluded.url,
			site_url = excluded.site_url,
			title = excluded.title,
			description = excluded.description,
			icon_url = excluded.icon_url,
			format = excluded.format,
			content_kind = CASE WHEN excluded.content_kind != 'general' THEN excluded.content_kind ELSE feeds.content_kind END,
			etag = excluded.etag,
			last_modified = excluded.last_modified,
			last_checked_at = excluded.last_checked_at,
			last_success_at = excluded.last_success_at,
			next_check_at = excluded.next_check_at,
			failure_count = 0,
			last_error_code = NULL,
			last_error_message = NULL,
			updated_at = excluded.updated_at`,
		feedID, sourceURL, canonicalURL, nullable(parsed.SiteURL), parsed.Title,
		nullable(parsed.Description), nullable(parsed.IconURL), parsed.Format,
		contentKind, nullable(etag), nullable(lastModified), formatTime(now), formatTime(now), formatTime(nextCheck),
		formatTime(now), formatTime(now),
	)
	if err != nil {
		return domain.Feed{}, fmt.Errorf("upsert feed: %w", err)
	}

	if err := tx.QueryRowContext(ctx, "SELECT id FROM feeds WHERE canonical_url = ?", canonicalURL).Scan(&feedID); err != nil {
		return domain.Feed{}, fmt.Errorf("resolve feed ID: %w", err)
	}

	subscription, err := tx.ExecContext(ctx, `
		INSERT INTO subscriptions (
			id, profile_id, feed_id, folder_id, title_override, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(profile_id, feed_id) DO UPDATE SET
            is_archived = 0,
			folder_id = COALESCE(excluded.folder_id, subscriptions.folder_id),
			title_override = COALESCE(excluded.title_override, subscriptions.title_override),
			updated_at = excluded.updated_at
            WHERE subscriptions.is_archived = 0 OR ?`,
		uuid.NewString(), profileID, feedID, nullable(input.FolderID), nullable(input.TitleOverride), formatTime(now), formatTime(now), !input.PreserveArchive,
	)
	if err != nil {
		return domain.Feed{}, fmt.Errorf("upsert subscription: %w", err)
	}
	if n, err := subscription.RowsAffected(); err != nil {
		return domain.Feed{}, err
	} else if n == 0 {
		return domain.Feed{}, ErrSubscriptionArchived
	}
	if err := rescheduleFeed(ctx, tx, feedID, now); err != nil {
		return domain.Feed{}, err
	}

	if _, err := saveEntries(ctx, tx, profileID, feedID, parsed.Entries, now, fromPrimary); err != nil {
		return domain.Feed{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Feed{}, fmt.Errorf("commit feed: %w", err)
	}
	return GetFeed(ctx, db, feedID)
}

func SaveFeedRefresh(
	ctx context.Context,
	db *sql.DB,
	profileID string,
	feedID string,
	parsed domain.ParsedFeed,
	etag *string,
	lastModified *string,
) ([]string, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin refresh transaction: %w", err)
	}
	defer tx.Rollback()

	now := time.Now().UTC()
	nextCheck, err := nextFeedCheck(ctx, tx, feedID, now)
	if err != nil {
		return nil, err
	}
	var originalURL string
	if err := tx.QueryRowContext(ctx, "SELECT url FROM feeds WHERE id=?", feedID).Scan(&originalURL); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	contentKind := domain.DetectContentKind(originalURL, parsed.SiteURL, parsed.Entries)
	result, err := tx.ExecContext(ctx, `
		UPDATE feeds SET
			site_url = ?, title = ?, description = ?, icon_url = ?, format = ?,
			content_kind = CASE WHEN ? != 'general' THEN ? ELSE content_kind END,
			etag = ?, last_modified = ?, last_checked_at = ?, last_success_at = ?,
			next_check_at = ?, failure_count = 0, last_error_code = NULL,
			last_error_message = NULL, updated_at = ?
		WHERE id = ? AND EXISTS (SELECT 1 FROM active_subscriptions s WHERE s.feed_id = feeds.id)`,
		nullable(parsed.SiteURL), parsed.Title, nullable(parsed.Description), nullable(parsed.IconURL), parsed.Format,
		contentKind, contentKind,
		nullable(etag), nullable(lastModified), formatTime(now), formatTime(now), formatTime(nextCheck), formatTime(now), feedID,
	)
	if err != nil {
		return nil, fmt.Errorf("update feed refresh: %w", err)
	}
	affected, _ := result.RowsAffected()
	if affected == 0 {
		return nil, ErrNotFound
	}

	inserted, err := saveEntries(ctx, tx, profileID, feedID, parsed.Entries, now, fromPrimary)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit feed refresh: %w", err)
	}
	return inserted, nil
}

func MarkFeedNotModified(ctx context.Context, db *sql.DB, feedID string) error {
	now := time.Now().UTC()
	nextCheck, err := nextFeedCheck(ctx, db, feedID, now)
	if err != nil {
		return err
	}
	result, err := db.ExecContext(ctx, `
		UPDATE feeds SET last_checked_at = ?, last_success_at = ?, next_check_at = ?,
			failure_count = 0, last_error_code = NULL, last_error_message = NULL, updated_at = ?
		WHERE id = ?`, formatTime(now), formatTime(now), formatTime(nextCheck), formatTime(now), feedID)
	if err != nil {
		return fmt.Errorf("mark feed not modified: %w", err)
	}
	affected, _ := result.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func MarkFeedFailure(ctx context.Context, db *sql.DB, feedID, code, message string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin feed failure update: %w", err)
	}
	defer tx.Rollback()

	var failureCount int
	var automatic bool
	if err := tx.QueryRowContext(ctx, `
		SELECT failure_count, `+hasAutomaticSubscription+` FROM feeds WHERE id = ?`, feedID).Scan(&failureCount, &automatic); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("read feed failure count: %w", err)
	}

	now := time.Now().UTC()
	failureCount++
	delay := neverFeedRefreshInterval
	if automatic {
		delay = time.Duration(min(360, 5*failureCount*failureCount)) * time.Minute
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE feeds SET last_checked_at = ?, failure_count = failure_count + 1,
			last_error_code = ?, last_error_message = ?,
			next_check_at = ?, updated_at = ? WHERE id = ?`,
		formatTime(now), code, message, formatTime(now.Add(delay)), formatTime(now), feedID)
	if err != nil {
		return fmt.Errorf("mark feed failure: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit feed failure update: %w", err)
	}
	return nil
}

func DeleteSubscription(ctx context.Context, db *sql.DB, profileID, feedID string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin delete subscription: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM journal_supplements WHERE feed_id=? AND EXISTS (
 SELECT 1 FROM active_subscriptions WHERE profile_id=? AND feed_id=?)`, feedID, profileID, feedID); err != nil {
		return err
	}
	// Preserve membership even for previously unseen entries of a shared feed.
	if _, err := tx.ExecContext(ctx, `
    INSERT INTO entry_states(profile_id, entry_id)
    SELECT s.profile_id, e.id FROM active_subscriptions s JOIN entries e ON e.feed_id = s.feed_id
    WHERE s.profile_id = ? AND s.feed_id = ?
    ON CONFLICT(profile_id, entry_id) DO NOTHING`, profileID, feedID); err != nil {
		return fmt.Errorf("archive subscription entries: %w", err)
	}
	result, err := tx.ExecContext(ctx, `
    UPDATE subscriptions SET is_archived = 1, hide_from_timeline = 0, updated_at = ?
    WHERE profile_id = ? AND feed_id = ? AND is_archived = 0`, formatTime(time.Now().UTC()), profileID, feedID)
	if err != nil {
		return fmt.Errorf("archive subscription: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	if _, err := tx.ExecContext(ctx, `
    DELETE FROM sync_mappings WHERE account_id IN (SELECT id FROM sync_accounts WHERE profile_id = ?)
    AND ((local_kind = 'feed' AND local_id = ?) OR
         (local_kind = 'entry' AND local_id IN (SELECT id FROM entries WHERE feed_id = ?)))`,
		profileID, feedID, feedID); err != nil {
		return fmt.Errorf("remove subscription sync mappings: %w", err)
	}
	return tx.Commit()
}

const hasAutomaticSubscription = `EXISTS (
	SELECT 1 FROM active_subscriptions s WHERE s.feed_id = feeds.id AND s.refresh_policy <> 'never'
)`

func ListDueFeeds(ctx context.Context, db *sql.DB, limit int) ([]domain.Feed, error) {
	if limit < 1 || limit > 1000 {
		limit = 100
	}
	rows, err := db.QueryContext(ctx, `
		SELECT `+feedColumns+` FROM feeds
		WHERE (next_check_at IS NULL OR next_check_at <= ?)
			AND `+hasAutomaticSubscription+`
		ORDER BY COALESCE(next_check_at, created_at), id LIMIT ?`, formatTime(time.Now().UTC()), limit)
	if err != nil {
		return nil, fmt.Errorf("list due feeds: %w", err)
	}
	defer rows.Close()
	items := make([]domain.Feed, 0)
	for rows.Next() {
		feed, err := scanFeed(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, feed)
	}
	return items, rows.Err()
}

const (
	defaultFeedRefreshInterval = 30 * time.Minute
	neverFeedRefreshInterval   = 365 * 24 * time.Hour
)

func nextFeedCheck(ctx context.Context, queryer rowQueryer, feedID string, now time.Time) (time.Time, error) {
	var total, neverCount, fixedMinutes sql.NullInt64
	if err := queryer.QueryRowContext(ctx, `
		SELECT COUNT(*),
			COALESCE(SUM(CASE WHEN refresh_policy = 'never' THEN 1 ELSE 0 END), 0),
			COALESCE(MIN(CASE WHEN refresh_policy = 'fixed' AND refresh_interval_minutes > 0
				THEN refresh_interval_minutes END), 0)
		FROM active_subscriptions WHERE feed_id = ?`, feedID).Scan(&total, &neverCount, &fixedMinutes); err != nil {
		return time.Time{}, fmt.Errorf("read feed refresh policy: %w", err)
	}
	if total.Valid && total.Int64 > 0 && neverCount.Valid && neverCount.Int64 == total.Int64 {
		return now.Add(neverFeedRefreshInterval), nil
	}
	if fixedMinutes.Valid && fixedMinutes.Int64 > 0 {
		return now.Add(time.Duration(fixedMinutes.Int64) * time.Minute), nil
	}
	return now.Add(defaultFeedRefreshInterval), nil
}

func rescheduleFeed(ctx context.Context, queryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, feedID string, now time.Time) error {
	nextCheck, err := nextFeedCheck(ctx, queryer, feedID, now)
	if err != nil {
		return err
	}
	if _, err := queryer.ExecContext(ctx,
		"UPDATE feeds SET next_check_at = ?, updated_at = ? WHERE id = ?",
		formatTime(nextCheck), formatTime(now), feedID,
	); err != nil {
		return fmt.Errorf("schedule feed refresh: %w", err)
	}
	return nil
}

type scanner interface {
	Scan(dest ...any) error
}

func scanFeed(row scanner) (domain.Feed, error) {
	var feed domain.Feed
	var siteURL, description, iconURL, format, etag, lastModified sql.NullString
	var lastChecked, lastSuccess, nextCheck sql.NullString
	var lastErrorCode, lastErrorMessage sql.NullString
	var createdAt, updatedAt string
	err := row.Scan(
		&feed.ID, &feed.URL, &feed.CanonicalURL, &siteURL, &feed.Title, &description, &iconURL, &format,
		&feed.ContentKind, &etag, &lastModified, &lastChecked, &lastSuccess, &nextCheck,
		&feed.FailureCount, &lastErrorCode, &lastErrorMessage, &createdAt, &updatedAt,
	)
	if err != nil {
		return domain.Feed{}, err
	}
	feed.SiteURL = stringPointer(siteURL)
	feed.Description = stringPointer(description)
	feed.IconURL = stringPointer(iconURL)
	feed.Format = stringPointer(format)
	feed.ETag = stringPointer(etag)
	feed.LastModified = stringPointer(lastModified)
	feed.LastCheckedAt = timePointer(lastChecked)
	feed.LastSuccessAt = timePointer(lastSuccess)
	feed.NextCheckAt = timePointer(nextCheck)
	feed.LastErrorCode = stringPointer(lastErrorCode)
	feed.LastErrorMessage = stringPointer(lastErrorMessage)
	feed.CreatedAt = parseTime(createdAt)
	feed.UpdatedAt = parseTime(updatedAt)
	return feed, nil
}

func qualifiedFeedColumns(alias string) string {
	return alias + `.id, ` + alias + `.url, ` + alias + `.canonical_url, ` + alias + `.site_url, ` +
		alias + `.title, ` + alias + `.description, ` + alias + `.icon_url, ` + alias + `.format, ` +
		alias + `.content_kind, ` + alias + `.etag, ` + alias + `.last_modified, ` + alias + `.last_checked_at, ` +
		alias + `.last_success_at, ` + alias + `.next_check_at, ` + alias + `.failure_count, ` +
		alias + `.last_error_code, ` + alias + `.last_error_message, ` + alias + `.created_at, ` + alias + `.updated_at`
}

func nullable(value *string) any {
	if value == nil || *value == "" {
		return nil
	}
	return *value
}

func valueOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func nullableInt(value *int) any {
	if value == nil {
		return nil
	}
	return *value
}

func stringPointer(value sql.NullString) *string {
	if !value.Valid {
		return nil
	}
	return &value.String
}

func timePointer(value sql.NullString) *time.Time {
	if !value.Valid || value.String == "" {
		return nil
	}
	parsed := parseTime(value.String)
	if parsed.IsZero() {
		return nil
	}
	return &parsed
}

func formatTime(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func parseTime(value string) time.Time {
	parsed, ok := parseTimeValue(value)
	if !ok {
		// Malformed rows point at corruption or a hand-edited database. Surface
		// them instead of quietly serving year-1 timestamps.
		slog.Warn("storage: malformed timestamp", "value", value)
		return time.Time{}
	}
	return parsed
}

func parseTimeValue(value string) (time.Time, bool) {
	if parsed, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return parsed, true
	}
	if parsed, err := time.Parse("2006-01-02 15:04:05", value); err == nil {
		return parsed.UTC(), true
	}
	return time.Time{}, false
}
