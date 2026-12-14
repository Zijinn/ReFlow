package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"slices"
	"strings"
	"time"
)

type ResearchRecord struct {
	ID        string `json:"id"`
	PaperID   string `json:"paper_id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	Reference string `json:"reference"`
	EntryID   string `json:"entry_id"`
	CreatedAt string `json:"created_at"`
}

var ErrInvalidRecord = errors.New("invalid research record")

func AddResearchRecord(ctx context.Context, db *sql.DB, profile string, item ResearchRecord) (ResearchRecord, error) {
	item.Title = strings.TrimSpace(item.Title)
	if !slices.Contains([]string{"idea", "source", "version", "submission", "review"}, item.Kind) || item.Title == "" || len(item.Title) > 2000 || len(item.Body) > 64000 || len(item.Reference) > 4096 || len(item.EntryID) > 256 || (item.PaperID == "" && item.Kind != "idea") {
		return item, ErrInvalidRecord
	}
	item.ID = uuid.NewString()
	item.CreatedAt = formatTime(time.Now().UTC())
	result, err := db.ExecContext(ctx, `INSERT INTO research_records(id,profile_id,paper_id,kind,title,body,reference,entry_id,created_at)
 SELECT ?,?,NULLIF(?,''),?,?,?,?,?,? WHERE ?='' OR EXISTS(SELECT 1 FROM research_papers WHERE profile_id=? AND id=?)`,
		item.ID, profile, item.PaperID, item.Kind, item.Title, item.Body, item.Reference, item.EntryID, item.CreatedAt, item.PaperID, profile, item.PaperID)
	if err != nil {
		return item, err
	}
	if n, _ := result.RowsAffected(); n != 1 {
		return item, ErrNotFound
	}
	return item, nil
}

func ListResearchRecords(ctx context.Context, db *sql.DB, profile string) ([]ResearchRecord, error) {
	rows, err := db.QueryContext(ctx, `SELECT id,COALESCE(paper_id,''),kind,title,body,reference,entry_id,created_at FROM research_records WHERE profile_id=? ORDER BY created_at DESC`, profile)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ResearchRecord{}
	for rows.Next() {
		var v ResearchRecord
		if err := rows.Scan(&v.ID, &v.PaperID, &v.Kind, &v.Title, &v.Body, &v.Reference, &v.EntryID, &v.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func DeleteResearchRecord(ctx context.Context, db *sql.DB, profile, id string) error {
	return deleteWithRecovery(ctx, db, profile, "research_records", id)
}

type TrashItem struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	DeletedAt string `json:"deleted_at"`
}
type deletedRows struct {
	Tables     []BackupTable
	QuickLinks []string
	LongLinks  []string
}

func deleteWithRecovery(ctx context.Context, db *sql.DB, profile, table, id string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := archiveDeleted(ctx, tx, profile, table, id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM "+quoteIdentifier(table)+" WHERE profile_id=? AND id=?", profile, id); err != nil {
		return err
	}
	return tx.Commit()
}

// Collect only rows that this deletion will cascade to. The payload is never
// accepted from a client or a portable document. All writes share the delete tx.
func archiveDeleted(ctx context.Context, tx *sql.Tx, profile, table, id string) error {
	var payload deletedRows
	add := func(name, where string, args ...any) error {
		cols, err := tableColumns(ctx, tx, name)
		if err != nil {
			return err
		}
		t := BackupTable{Name: name, Columns: cols}
		if err = visitSelectedRows(ctx, tx, name, cols, " WHERE "+where, args, func(row []BackupValue) error {
			t.Rows = append(t.Rows, row)
			return nil
		}); err != nil {
			return err
		}
		payload.Tables = append(payload.Tables, t)
		return nil
	}
	titleCol := "title"
	where := "profile_id=? AND id=?"
	if table == "task_threads" || table == "task_layers" || table == "task_steps" {
		titleCol = "name"
	}
	if table == "task_steps" {
		where = "assignment_id IN (SELECT id FROM task_assignments WHERE item_id IN (SELECT id FROM task_items WHERE profile_id=?)) AND id=?"
	} else if table == "task_assignments" {
		where = "item_id IN (SELECT id FROM task_items WHERE profile_id=?) AND id=?"
		titleCol = "item_id"
	}
	if err := add(table, where, profile, id); err != nil {
		return err
	}
	main := payload.Tables[0]
	if len(main.Rows) == 0 {
		return ErrNotFound
	}
	title := main.Rows[0][slices.Index(main.Columns, titleCol)].Text
	var assignmentFilter string
	switch table {
	case "task_assignments":
		if err := tx.QueryRowContext(ctx, "SELECT title FROM task_items WHERE profile_id=? AND id=?", profile, title).Scan(&title); err != nil {
			return err
		}
		if err := add("task_steps", "assignment_id=?", id); err != nil {
			return err
		}
	case "research_papers":
		if err := add("research_paper_tags", "paper_id=?", id); err != nil {
			return err
		}
		if err := add("research_records", "paper_id=? AND profile_id=?", id, profile); err != nil {
			return err
		}
		for name, ids := range map[string]*[]string{"quick_tasks": &payload.QuickLinks, "task_items": &payload.LongLinks} {
			rows, err := tx.QueryContext(ctx, "SELECT id FROM "+name+" WHERE profile_id=? AND paper_id=?", profile, id)
			if err != nil {
				return err
			}
			for rows.Next() {
				var key string
				if err := rows.Scan(&key); err != nil {
					rows.Close()
					return err
				}
				*ids = append(*ids, key)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
		}
	case "task_threads":
		for _, name := range []string{"task_layers", "task_items"} {
			if err := add(name, "thread_id=? AND profile_id=?", id, profile); err != nil {
				return err
			}
		}
		assignmentFilter = "item_id IN (SELECT id FROM task_items WHERE thread_id=?)"
	case "task_items":
		assignmentFilter = "item_id=?"
	case "task_layers":
		assignmentFilter = "layer_id=?"
	}
	if assignmentFilter != "" {
		if err := add("task_assignments", assignmentFilter, id); err != nil {
			return err
		}
		if err := add("task_steps", "assignment_id IN (SELECT id FROM task_assignments WHERE "+assignmentFilter+")", id); err != nil {
			return err
		}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO research_trash(id,profile_id,epoch,kind,title,deleted_at,payload)
 VALUES(?,?,(SELECT epoch FROM library_runtime WHERE id=1),?,?,?,?)`, uuid.NewString(), profile, table, title, formatTime(time.Now().UTC()), body)
	return err
}

func ListTrash(ctx context.Context, db *sql.DB, profile string) ([]TrashItem, error) {
	rows, err := db.QueryContext(ctx, `SELECT id,kind,title,deleted_at FROM research_trash WHERE profile_id=? AND epoch=(SELECT epoch FROM library_runtime WHERE id=1) ORDER BY deleted_at DESC`, profile)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TrashItem{}
	for rows.Next() {
		var v TrashItem
		if err := rows.Scan(&v.ID, &v.Kind, &v.Title, &v.DeletedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// A failed insert (e.g. the owning thread is still in the bin) rolls back
// the removal of the trash entry as well. Never replace an existing row.
func ResolveTrash(ctx context.Context, db *sql.DB, profile, id string, restore bool) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var body []byte
	err = tx.QueryRowContext(ctx, `DELETE FROM research_trash WHERE id=? AND profile_id=? AND epoch=(SELECT epoch FROM library_runtime WHERE id=1) RETURNING payload`, id, profile).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if !restore {
		return tx.Commit()
	}
	var data deletedRows
	if err = json.Unmarshal(body, &data); err != nil {
		return err
	}
	if len(data.Tables) == 0 || len(data.Tables[0].Rows) != 1 {
		return ErrInvalidRecord
	}
	for _, t := range data.Tables {
		if !slices.Contains([]string{"research_records", "research_papers", "research_paper_tags", "quick_tasks", "task_threads", "task_items", "task_layers", "task_assignments", "task_steps"}, t.Name) {
			return ErrInvalidRecord
		}
		if err := insertBackupTable(ctx, tx, t, nil); err != nil {
			return err
		}
	}
	main := data.Tables[0]
	if main.Name == "task_assignments" || main.Name == "task_steps" {
		column := "item_id"
		filter := "id=?"
		if main.Name == "task_steps" {
			column = "assignment_id"
			filter = "id IN (SELECT item_id FROM task_assignments WHERE id=?)"
		}
		key := main.Rows[0][slices.Index(main.Columns, column)].Text
		if err := syncTaskClosedStamps(ctx, tx, "profile_id=? AND "+filter, []any{profile, key}, formatTime(time.Now().UTC())); err != nil {
			return err
		}
	}
	if main.Name == "research_papers" {
		paper := main.Rows[0][slices.Index(main.Columns, "id")].Text
		for table, ids := range map[string][]string{"quick_tasks": data.QuickLinks, "task_items": data.LongLinks} {
			for _, key := range ids {
				if _, err := tx.ExecContext(ctx, "UPDATE "+table+" SET paper_id=? WHERE id=? AND profile_id=? AND paper_id IS NULL", paper, key, profile); err != nil {
					return err
				}
			}
		}
	}
	if main.Name == "task_layers" {
		thread := main.Rows[0][slices.Index(main.Columns, "thread_id")].Text
		if err := syncTaskClosedStamps(ctx, tx, "profile_id=? AND thread_id=?", []any{profile, thread}, formatTime(time.Now().UTC())); err != nil {
			return err
		}
	}
	return tx.Commit()
}
