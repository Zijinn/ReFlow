package storage

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

const subscriptionSelect = `
		SELECT s.id, s.profile_id, s.feed_id, s.folder_id, s.position,
			COALESCE(s.title_override, f.title), f.icon_url, f.url, f.site_url,
			(SELECT COUNT(*) FROM entries e
				LEFT JOIN entry_states es ON es.entry_id = e.id AND es.profile_id = s.profile_id
				WHERE e.feed_id = s.feed_id AND COALESCE(es.is_read, 0) = 0),
			s.view_mode, s.refresh_policy, s.refresh_interval_minutes,
			f.failure_count, f.last_error_code, f.last_error_message, f.last_success_at,
			s.hide_from_timeline, s.created_at, s.updated_at,
			(SELECT MAX(published_at) FROM entries WHERE feed_id=s.feed_id),
			(SELECT published_at FROM entries WHERE feed_id=s.feed_id
				AND (guid IS NULL OR guid NOT LIKE 'reflow-supplement:%')
				ORDER BY published_at DESC, id DESC LIMIT 1), f.next_check_at,
			j.provider, j.active, j.last_checked_at, j.last_success_at, j.last_error
		FROM active_subscriptions s
		JOIN feeds f ON f.id = s.feed_id
		LEFT JOIN journal_supplements j ON j.feed_id=f.id AND j.source_url=f.url
		WHERE s.profile_id = ?`

func scanSubscription(row scanner) (domain.Subscription, error) {
	var item domain.Subscription
	var supplemental domain.JournalSupplement
	var provider sql.NullString
	var active sql.NullBool
	var createdAt, updatedAt string
	err := row.Scan(
		&item.ID, &item.ProfileID, &item.FeedID, &item.FolderID, &item.Position,
		&item.Title, &item.IconURL, &item.FeedURL, &item.SiteURL, &item.UnreadCount,
		&item.ViewMode, &item.RefreshPolicy, &item.RefreshIntervalMinutes,
		&item.FailureCount, &item.LastErrorCode, &item.LastErrorMessage, &item.LastSuccessAt,
		&item.HideFromTimeline, &createdAt, &updatedAt, &item.LatestPublishedAt, &item.PrimaryPublishedAt,
		&item.NextCheckAt, &provider, &active, &supplemental.LastCheckedAt, &supplemental.LastSuccessAt, &supplemental.LastError,
	)
	if err != nil {
		return domain.Subscription{}, fmt.Errorf("scan subscription: %w", err)
	}
	if src := domain.JournalSourceFor(item.FeedURL); src.Provider != "" {
		supplemental.Provider = src.Provider
		supplemental.Enabled = provider.String == src.Provider
		supplemental.Active = active.Bool
		item.Supplement = &supplemental
	}
	item.CreatedAt = parseTime(createdAt)
	item.UpdatedAt = parseTime(updatedAt)
	return item, nil
}

func ListSubscriptions(ctx context.Context, db *sql.DB, profileID string) ([]domain.Subscription, error) {
	rows, err := db.QueryContext(ctx, subscriptionSelect+`
		ORDER BY COALESCE(s.folder_id, ''), s.position, COALESCE(s.title_override, f.title) COLLATE NOCASE, s.id`, profileID)
	if err != nil {
		return nil, fmt.Errorf("list subscriptions: %w", err)
	}
	defer rows.Close()
	items := make([]domain.Subscription, 0)
	var wileyID string
	var wileyTargets []*domain.JournalSupplement
	for rows.Next() {
		item, err := scanSubscription(rows)
		if err != nil {
			return nil, err
		}
		if item.FeedURL == domain.WileyTheoreticalEconomics && !item.HideFromTimeline && wileyID == "" {
			wileyID = item.FeedID
		}
		if item.Supplement != nil && item.Supplement.Provider == "wiley" {
			wileyTargets = append(wileyTargets, item.Supplement)
		}
		items = append(items, item)
	}
	for _, target := range wileyTargets {
		target.ExistingFeedID = wileyID
	}
	return items, rows.Err()
}

func UpdateSubscription(ctx context.Context, db *sql.DB, profileID, feedID string, patch domain.SubscriptionPatch) (domain.Subscription, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.Subscription{}, fmt.Errorf("begin subscription update: %w", err)
	}
	defer tx.Rollback()

	now := time.Now().UTC()
	result, err := tx.ExecContext(ctx, `
		UPDATE subscriptions SET
			folder_id = CASE WHEN ? = 1 THEN ? ELSE folder_id END,
			title_override = CASE WHEN ? = 1 THEN ? ELSE title_override END,
			view_mode = COALESCE(?, view_mode),
			refresh_interval_minutes = COALESCE(?, refresh_interval_minutes),
			refresh_policy = CASE WHEN ? = 1 THEN ?
				WHEN ? IS NULL THEN refresh_policy
				WHEN ? > 0 THEN 'fixed' ELSE 'inherit' END,
			hide_from_timeline = COALESCE(?, hide_from_timeline),
			position = COALESCE(?, position),
			updated_at = ?
		WHERE profile_id = ? AND feed_id = ? AND is_archived = 0`,
		patch.SetFolderID, nullable(patch.FolderID), patch.SetTitleOverride, nullable(patch.TitleOverride),
		nullable(patch.ViewMode), nullableInt(patch.RefreshIntervalMinutes), patch.RefreshPolicy != nil, nullable(patch.RefreshPolicy), nullableInt(patch.RefreshIntervalMinutes), nullableInt(patch.RefreshIntervalMinutes),
		nullableBool(patch.HideFromTimeline), nullableInt(patch.Position), formatTime(now), profileID, feedID,
	)
	if err != nil {
		return domain.Subscription{}, fmt.Errorf("update subscription: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return domain.Subscription{}, err
	}
	if affected == 0 {
		return domain.Subscription{}, ErrNotFound
	}
	if patch.SupplementEnabled != nil {
		if err := setJournalConsent(ctx, tx, feedID, *patch.SupplementEnabled, now); err != nil {
			return domain.Subscription{}, err
		}
	}
	if patch.RefreshPolicy != nil || patch.RefreshIntervalMinutes != nil {
		if err := rescheduleFeed(ctx, tx, feedID, now); err != nil {
			return domain.Subscription{}, err
		}
	}
	// Read just the affected row before committing. Concurrent edits cannot
	// change the response, and a failed read rolls back the patch as a unit.
	item, err := scanSubscription(tx.QueryRowContext(ctx, subscriptionSelect+" AND s.feed_id = ?", profileID, feedID))
	if err != nil {
		return domain.Subscription{}, err
	}
	if item.Supplement != nil && item.Supplement.Provider == "wiley" {
		item.Supplement.ExistingFeedID, err = visibleWileyFeed(ctx, tx, profileID)
		if err != nil {
			return domain.Subscription{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.Subscription{}, fmt.Errorf("commit subscription update: %w", err)
	}
	return item, nil
}
