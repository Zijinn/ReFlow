package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/google/uuid"
)

type entryOrigin uint8

const (
	fromPrimary entryOrigin = iota
	fromSupplement
)

type storedEntry struct {
	id, hash, published  string
	author, summary, doi sql.NullString
}

// COALESCE stops at the first match. Explicit nonempty predicates let SQLite
// use the partial indexes even for bound values. Only use rowid within this
// statement, never as an identity across refreshes, VACUUM or restore.
const entryMatchSQL = `
 SELECT id, content_hash, published_at, author, summary, doi FROM entries
 WHERE rowid = COALESCE(
    (SELECT rowid FROM entries WHERE feed_id=?1 AND guid=?2 AND guid!=''),
    (SELECT rowid FROM entries WHERE feed_id=?1 AND canonical_url=?3 AND canonical_url!=''),
    (SELECT rowid FROM entries WHERE feed_id=?1 AND identity_hash=?4 AND identity_hash!='' LIMIT 1),
    (SELECT rowid FROM entries WHERE feed_id=?1 AND content_hash=?5)
 )`

func matchEntry(ctx context.Context, lookup *sql.Stmt, feedID string, e domain.ParsedEntry) (storedEntry, error) {
	var match storedEntry
	err := lookup.QueryRowContext(ctx, feedID, nullable(e.GUID), nullable(e.CanonicalURL), nullable(&e.IdentityHash), e.ContentHash).
		Scan(&match.id, &match.hash, &match.published, &match.author, &match.summary, &match.doi)
	if errors.Is(err, sql.ErrNoRows) {
		return storedEntry{}, nil
	}
	if err != nil {
		return storedEntry{}, fmt.Errorf("find existing entry: %w", err)
	}
	return match, nil
}

func (m storedEntry) unchanged(e domain.ParsedEntry) bool {
	return m.hash == e.ContentHash && m.published == formatTime(e.PublishedAt) &&
		nullStringEqual(m.author, e.Author) && nullStringEqual(m.summary, e.Summary) &&
		(e.DOI == nil || nullStringEqual(m.doi, e.DOI))
}

// A DOI in a different feed blocks duplication. Only the primary source may
// enrich a same-feed supplemental record with a different landing URL.
func matchDOI(ctx context.Context, tx *sql.Tx, feedID string, doi string) (id string, canEnrich bool, err error) {
	err = tx.QueryRowContext(ctx, `SELECT id, (feed_id=?1 AND COALESCE(guid,'') LIKE 'reflow-supplement:%') AS may_enrich
  FROM entries WHERE doi=?2 AND doi!='' ORDER BY may_enrich DESC LIMIT 1`, feedID, doi).Scan(&id, &canEnrich)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("check entry DOI: %w", err)
	}
	return id, canEnrich, nil
}

func saveEntries(ctx context.Context, tx *sql.Tx, profileID, feedID string, entries []domain.ParsedEntry, now time.Time, origin entryOrigin) ([]string, error) {
	inserted := make([]string, 0, len(entries))
	if len(entries) == 0 {
		return inserted, nil
	}
	lookup, err := tx.PrepareContext(ctx, entryMatchSQL)
	if err != nil {
		return nil, fmt.Errorf("prepare entry lookup: %w", err)
	}
	defer lookup.Close()

	var updated []string
	for _, entry := range entries {
		match, err := matchEntry(ctx, lookup, feedID, entry)
		if err != nil {
			return nil, err
		}
		entryID := match.id
		if entryID != "" && (origin == fromSupplement || match.unchanged(entry)) {
			continue
		}
		if entryID == "" && valueOrEmpty(entry.DOI) != "" {
			var enrich bool
			entryID, enrich, err = matchDOI(ctx, tx, feedID, *entry.DOI)
			if err != nil {
				return nil, err
			}
			if entryID != "" && (origin == fromSupplement || !enrich) {
				continue
			}
		}
		if entryID == "" {
			entryID = uuid.NewString()
			if err := insertFeedEntry(ctx, tx, profileID, feedID, entryID, entry, now); err != nil {
				return nil, err
			}
			inserted = append(inserted, entryID)
		} else {
			if err := updateFeedEntry(ctx, tx, entryID, entry, now); err != nil {
				return nil, err
			}
			updated = append(updated, entryID)
		}
		if err := upsertEntryContent(ctx, tx, entryID, entry, now); err != nil {
			return nil, err
		}
	}
	if err := writeSearchRows(ctx, tx, inserted, false); err != nil {
		return nil, err
	}
	if err := writeSearchRows(ctx, tx, updated, true); err != nil {
		return nil, err
	}
	return inserted, nil
}

func insertFeedEntry(ctx context.Context, tx *sql.Tx, profileID, feedID, entryID string, entry domain.ParsedEntry, now time.Time) error {
	_, err := tx.ExecContext(ctx, `
				INSERT INTO entries (
					id, feed_id, guid, canonical_url, title, author, summary,
					published_at, discovered_at, content_hash, identity_hash, lead_image_url,
					audio_url, video_url, language, doi, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entryID, feedID, nullable(entry.GUID), nullable(entry.CanonicalURL), entry.Title,
		nullable(entry.Author), nullable(entry.Summary), formatTime(entry.PublishedAt), formatTime(now),
		entry.ContentHash, nullable(&entry.IdentityHash), nullable(entry.LeadImageURL), nullable(entry.AudioURL), nullable(entry.VideoURL),
		nullable(entry.Language), nullable(entry.DOI), formatTime(now), formatTime(now),
	)
	if err != nil {
		return fmt.Errorf("insert entry: %w", err)
	}
	_, err = tx.ExecContext(ctx, `
				INSERT INTO entry_states (profile_id, entry_id, updated_at)
                SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM active_subscriptions WHERE profile_id = ? AND feed_id = ?)`,
		profileID, entryID, formatTime(now), profileID, feedID)
	if err != nil {
		return fmt.Errorf("insert entry state: %w", err)
	}
	return nil
}

func updateFeedEntry(ctx context.Context, tx *sql.Tx, entryID string, entry domain.ParsedEntry, now time.Time) error {
	_, err := tx.ExecContext(ctx, `
				UPDATE entries SET guid = ?, canonical_url = ?, title = ?, author = ?, summary = ?,
					published_at = ?, content_hash = ?, identity_hash = ?, lead_image_url = ?, audio_url = ?,
					video_url = ?, language = ?, doi = COALESCE(NULLIF(?,''),doi), updated_at = ? WHERE id = ?`,
		nullable(entry.GUID), nullable(entry.CanonicalURL), entry.Title, nullable(entry.Author), nullable(entry.Summary),
		formatTime(entry.PublishedAt), entry.ContentHash, nullable(&entry.IdentityHash), nullable(entry.LeadImageURL), nullable(entry.AudioURL),
		nullable(entry.VideoURL), nullable(entry.Language), nullable(entry.DOI), formatTime(now), entryID,
	)
	if err != nil {
		return fmt.Errorf("update entry: %w", err)
	}
	return nil
}

func upsertEntryContent(ctx context.Context, tx *sql.Tx, entryID string, entry domain.ParsedEntry, now time.Time) error {
	_, err := tx.ExecContext(ctx, `
			INSERT INTO entry_contents (entry_id, source_html, sanitized_html, plain_text, updated_at)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(entry_id) DO UPDATE SET source_html = excluded.source_html,
				sanitized_html = excluded.sanitized_html, plain_text = excluded.plain_text,
				updated_at = excluded.updated_at`,
		entryID, entry.SourceHTML, entry.SanitizedHTML, entry.PlainText, formatTime(now),
	)
	if err != nil {
		return fmt.Errorf("upsert entry content: %w", err)
	}
	return nil
}

func nullStringEqual(stored sql.NullString, incoming *string) bool {
	if incoming == nil {
		return !stored.Valid
	}
	return stored.Valid && stored.String == *incoming
}
