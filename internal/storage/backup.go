package storage

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

const BackupFormat = "reflow-backup"

type BackupDocument struct {
	Format        string        `json:"format"`
	Version       int           `json:"version"`
	SchemaVersion int           `json:"schema_version"`
	CreatedAt     time.Time     `json:"created_at"`
	Tables        []BackupTable `json:"tables"`
}

type BackupTable struct {
	Name    string          `json:"name"`
	Columns []string        `json:"columns"`
	Rows    [][]BackupValue `json:"rows"`
	source  *backupRowSection
}

type BackupValue struct {
	Kind    string  `json:"kind"`
	Text    string  `json:"text,omitempty"`
	Integer int64   `json:"integer,omitempty"`
	Real    float64 `json:"real,omitempty"`
	Blob    string  `json:"blob,omitempty"`
}

var backupTables = []string{
	"profiles", "devices", "folders", "feeds", "subscriptions", "entries",
	"entry_contents", "entry_states", "entry_annotations", "tags", "feed_tags", "entry_tags",
	"jobs", "job_attempts", "rules", "sync_accounts", "sync_mappings",
	"ai_profiles", "ai_results", "ai_chat_sessions", "ai_chat_messages",
	"ai_usage",
	"processed_mutations", "saved_filters", "preferences", "zotero_exports",
	"research_papers", "research_tags", "research_paper_tags",
	"task_threads", "task_layers", "task_items", "task_assignments", "task_steps", "quick_tasks",
	"research_records",
}

// Device tokens, runtime jobs and sync credentials are not library content.
// Exporting them would put bearer-token hashes and encrypted provider secrets
// inside a portable document; restoring them would let a crafted backup mint a
// device or schedule work. They stay local and must be re-created by pairing /
// re-authentication after a restore.
var restoreSkippedTables = map[string]struct{}{
	"devices":       {},
	"jobs":          {},
	"job_attempts":  {},
	"sync_accounts": {},
	"sync_mappings": {},
	// AI profiles carry an endpoint, an approval flag, and an encrypted API
	// key. A restored backup must not be able to point the default profile at
	// a new host or re-approve content transmission; the user re-creates it.
	"ai_profiles": {},
}

func ExportBackup(ctx context.Context, db *sql.DB) (BackupDocument, error) {
	var document BackupDocument
	err := walkBackup(ctx, db, func(header BackupDocument) error { document = header; return nil },
		func(tx *sql.Tx, name string, cols []string) error {
			t := BackupTable{Name: name, Columns: cols, Rows: make([][]BackupValue, 0)}
			err := visitBackupRows(ctx, tx, name, cols, func(row []BackupValue) error { t.Rows = append(t.Rows, row); return nil })
			document.Tables = append(document.Tables, t)
			return err
		})
	return document, err
}

// reenableRestoreForeignKeys closes the connection instead of returning it to
// the pool when the pragma cannot be verified. PRAGMA foreign_keys is
// per-connection; silently pooling a connection with FK enforcement off would
// let later writes orphan task steps and quick-task paper links.
func reenableRestoreForeignKeys(connection *sql.Conn) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	enabled := false
	if _, err := connection.ExecContext(ctx, "PRAGMA foreign_keys = ON"); err == nil {
		var value int
		if err := connection.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&value); err == nil {
			enabled = value == 1
		}
	}
	if !enabled {
		_ = connection.Raw(func(any) error { return driver.ErrBadConn })
	}
}

// UpgradePortableDocument translates only known portable layouts. Migrations
// 25 and 26 added local runtime tables; 27 added one portable subscription flag.
// The full table/column/row validation still runs before a restore can commit.
func UpgradePortableDocument(document BackupDocument) BackupDocument {
	if document.SchemaVersion >= 24 && document.SchemaVersion <= 27 {
		if document.SchemaVersion < 27 {
			document.Tables = append([]BackupTable(nil), document.Tables...)
			for i := range document.Tables {
				if t := &document.Tables[i]; t.Name == "subscriptions" {
					appendBackupColumn(t, "is_archived", BackupValue{Kind: "integer"})
				}
			}
		}
		document.Tables = append(append([]BackupTable(nil), document.Tables...), BackupTable{
			Name: "research_records", Columns: []string{"id", "profile_id", "paper_id", "kind", "title", "body", "reference", "entry_id", "created_at"}, Rows: [][]BackupValue{},
		})
		document.SchemaVersion = 28
	}
	if document.SchemaVersion == 28 {
		document.Tables = append([]BackupTable(nil), document.Tables...)
		for i := range document.Tables {
			t := &document.Tables[i]
			switch t.Name {
			case "quick_tasks":
				appendBackupColumn(t, "archived", BackupValue{Kind: "integer"})
				fallthrough
			case "task_threads":
				appendBackupColumn(t, "restored_at", BackupValue{Kind: "text"})
			}
		}
		document.SchemaVersion = 29
	}
	return document
}

func appendBackupColumn(t *BackupTable, name string, value BackupValue) {
	t.Columns = append(append([]string(nil), t.Columns...), name)
	if t.source != nil {
		section := *t.source
		section.defaults = append(append([]BackupValue(nil), section.defaults...), value)
		t.source = &section
		return
	}
	rows := make([][]BackupValue, len(t.Rows))
	for j, row := range t.Rows {
		rows[j] = append(append([]BackupValue(nil), row...), value)
	}
	t.Rows = rows
}

func RestoreBackup(ctx context.Context, db *sql.DB, document BackupDocument) error {
	return RestoreBackupWithSanitizer(ctx, db, document, nil)
}

func RestoreBackupWithSanitizer(ctx context.Context, db *sql.DB, document BackupDocument, sanitize BackupSanitizer) error {
	document = UpgradePortableDocument(document)
	if document.Format != BackupFormat || document.Version != 1 {
		return errors.New("unsupported ReFlow backup format")
	}

	connection, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire restore connection: %w", err)
	}
	defer connection.Close()
	if _, err := connection.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return fmt.Errorf("disable foreign keys for restore: %w", err)
	}
	defer reenableRestoreForeignKeys(connection)
	tx, err := connection.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin backup restore: %w", err)
	}
	defer tx.Rollback()

	if err := validateBackupForRestore(ctx, tx, document); err != nil {
		return err
	}
	for index := len(backupTables) - 1; index >= 0; index-- {
		name := backupTables[index]
		if _, skip := restoreSkippedTables[name]; skip {
			continue
		}
		exists, existsErr := tableExists(ctx, tx, name)
		if existsErr != nil {
			return existsErr
		}
		if exists {
			if _, err := tx.ExecContext(ctx, "DELETE FROM "+quoteIdentifier(name)); err != nil {
				return fmt.Errorf("clear table %s: %w", name, err)
			}
		}
	}
	for _, table := range document.Tables {
		if _, skip := restoreSkippedTables[table.Name]; skip {
			continue
		}
		if table.rowCount() == 0 {
			continue
		}
		if err := insertBackupTable(ctx, tx, table, sanitize); err != nil {
			return err
		}
	}
	// The backup no longer carries runtime/security tables. Drop stale work
	// and references that would otherwise point at devices or jobs which were
	// deliberately not restored.
	for _, statement := range []string{
		"DELETE FROM job_attempts",
		"DELETE FROM jobs",
		"DELETE FROM sync_mappings",
		"UPDATE entry_states SET updated_by_device_id = NULL WHERE updated_by_device_id IS NOT NULL",
		"UPDATE processed_mutations SET device_id = NULL WHERE device_id IS NOT NULL",
		"UPDATE ai_chat_messages SET job_id = NULL WHERE job_id IS NOT NULL",
		"UPDATE ai_usage SET job_id = NULL WHERE job_id IS NOT NULL",
		"UPDATE ai_results SET ai_profile_id = NULL WHERE ai_profile_id IS NOT NULL",
		"UPDATE ai_chat_sessions SET ai_profile_id = NULL WHERE ai_profile_id IS NOT NULL",
		"UPDATE ai_usage SET ai_profile_id = NULL WHERE ai_profile_id IS NOT NULL",
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("clean restored references: %w", err)
		}
	}
	if err := sanitizeRestoredPreferences(ctx, tx); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM entries_fts"); err != nil {
		return fmt.Errorf("clear search index: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO entries_fts (entry_id, title, author, summary, plain_text)
		SELECT e.id, e.title, COALESCE(e.author, ''), COALESCE(e.summary, ''),
			COALESCE(NULLIF(ec.readability_text, ''), ec.plain_text, '')
		FROM entries e LEFT JOIN entry_contents ec ON ec.entry_id = e.id`); err != nil {
		return fmt.Errorf("rebuild search index: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE jobs SET state = 'queued', started_at = NULL, finished_at = NULL,
			error_code = 'restored', error_message = 'Recovered from backup',
			scheduled_at = ?, updated_at = ? WHERE state = 'running'`,
		formatTime(time.Now().UTC()), formatTime(time.Now().UTC())); err != nil {
		return fmt.Errorf("recover restored jobs: %w", err)
	}
	if err := clearTaskImportReceipts(ctx, tx); err != nil {
		return err
	}
	violations, err := countForeignKeyViolations(ctx, tx)
	if err != nil {
		return err
	}
	if violations > 0 {
		return fmt.Errorf("backup restore would leave %d foreign key violations", violations)
	}
	if err := advanceLibraryEpoch(ctx, tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit backup restore: %w", err)
	}
	return nil
}

func validateBackupForRestore(ctx context.Context, tx *sql.Tx, document BackupDocument) error {
	var currentSchema int
	if err := tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(version), 0) FROM schema_migrations").Scan(&currentSchema); err != nil {
		return fmt.Errorf("read current schema version: %w", err)
	}
	if document.SchemaVersion != currentSchema {
		return fmt.Errorf("backup schema version %d does not match ReFlow schema version %d", document.SchemaVersion, currentSchema)
	}

	allowed := make(map[string]struct{}, len(backupTables))
	required := make(map[string][]string, len(backupTables))
	available := make(map[string][]string, len(backupTables))
	for _, name := range backupTables {
		allowed[name] = struct{}{}
		exists, err := tableExists(ctx, tx, name)
		if err != nil {
			return fmt.Errorf("check backup table %s: %w", name, err)
		}
		if !exists {
			continue
		}
		columns, err := tableColumns(ctx, tx, name)
		if err != nil {
			return err
		}
		available[name] = columns
		if _, skip := restoreSkippedTables[name]; !skip {
			required[name] = columns
		}
	}

	seen := make(map[string]struct{}, len(document.Tables))
	containsProfiles := false
	for _, table := range document.Tables {
		if _, ok := allowed[table.Name]; !ok {
			return fmt.Errorf("backup contains unsupported table %q", table.Name)
		}
		currentColumns, exists := available[table.Name]
		if !exists {
			return fmt.Errorf("backup contains table %q which does not exist in the current schema", table.Name)
		}
		if _, duplicate := seen[table.Name]; duplicate {
			return fmt.Errorf("backup contains duplicate table %q", table.Name)
		}
		seen[table.Name] = struct{}{}
		if !sameStrings(currentColumns, table.Columns) {
			return fmt.Errorf("backup table %q columns do not match the current schema", table.Name)
		}
		if table.Name == "profiles" && table.rowCount() > 0 {
			containsProfiles = true
		}
		for _, row := range table.Rows {
			if len(row) != len(table.Columns) {
				return fmt.Errorf("backup table %q has a row with the wrong column count", table.Name)
			}
		}
	}
	for _, name := range backupTables {
		if _, skip := restoreSkippedTables[name]; skip {
			continue
		}
		if _, exists := required[name]; !exists {
			continue
		}
		if _, ok := seen[name]; !ok {
			return fmt.Errorf("backup is missing table %q", name)
		}
	}
	if !containsProfiles {
		return errors.New("backup does not contain a profile")
	}
	return nil
}

func sanitizeRestoredPreferences(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx,
		"SELECT profile_id, value_json FROM preferences WHERE key = ?", PreferenceRetentionDays)
	if err != nil {
		return fmt.Errorf("read restored preferences: %w", err)
	}
	type update struct{ profileID string }
	updates := make([]update, 0)
	for rows.Next() {
		var profileID, raw string
		if err := rows.Scan(&profileID, &raw); err != nil {
			rows.Close()
			return fmt.Errorf("scan restored preference: %w", err)
		}
		var days int
		if err := json.Unmarshal([]byte(raw), &days); err != nil || days < 0 || days > 3650 {
			updates = append(updates, update{profileID: profileID})
		}
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close restored preferences: %w", err)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read restored preferences: %w", err)
	}
	for _, item := range updates {
		if _, err := tx.ExecContext(ctx, `
			UPDATE preferences SET value_json = '0', updated_at = ?
			WHERE profile_id = ? AND key = ?`,
			formatTime(time.Now().UTC()), item.profileID, PreferenceRetentionDays); err != nil {
			return fmt.Errorf("clamp restored retention preference: %w", err)
		}
	}
	return nil
}

func countForeignKeyViolations(ctx context.Context, tx *sql.Tx) (int, error) {
	rows, err := tx.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return 0, fmt.Errorf("foreign key check: %w", err)
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		count++
	}
	return count, rows.Err()
}

func exportTable(ctx context.Context, db queryer, name string) (BackupTable, error) {
	columns, err := tableColumns(ctx, db, name)
	if err != nil {
		return BackupTable{}, err
	}
	table := BackupTable{Name: name, Columns: columns, Rows: make([][]BackupValue, 0)}
	err = visitBackupRows(ctx, db, name, columns, func(row []BackupValue) error {
		table.Rows = append(table.Rows, row)
		return nil
	})
	return table, err
}

func visitBackupRows(ctx context.Context, db queryer, name string, columns []string, visit func([]BackupValue) error) error {
	return visitSelectedRows(ctx, db, name, columns, "", nil, visit)
}

func visitSelectedRows(ctx context.Context, db queryer, name string, columns []string, where string, args []any, visit func([]BackupValue) error) error {
	quoted := make([]string, len(columns))
	for index, column := range columns {
		quoted[index] = quoteIdentifier(column)
	}
	rows, err := db.QueryContext(ctx, "SELECT "+strings.Join(quoted, ",")+" FROM "+quoteIdentifier(name)+where, args...)
	if err != nil {
		return fmt.Errorf("export table %s: %w", name, err)
	}
	defer rows.Close()

	for rows.Next() {
		values := make([]any, len(columns))
		destinations := make([]any, len(columns))
		for index := range values {
			destinations[index] = &values[index]
		}
		if err := rows.Scan(destinations...); err != nil {
			return fmt.Errorf("scan backup table %s: %w", name, err)
		}
		encoded := make([]BackupValue, len(values))
		for index, value := range values {
			encoded[index], err = encodeBackupValue(value)
			if err != nil {
				return fmt.Errorf("encode backup table %s: %w", name, err)
			}
		}
		if err := visit(encoded); err != nil {
			return err
		}
	}
	return rows.Err()
}

func encodeBackupValue(value any) (BackupValue, error) {
	switch typed := value.(type) {
	case nil:
		return BackupValue{Kind: "null"}, nil
	case string:
		return BackupValue{Kind: "text", Text: typed}, nil
	case []byte:
		return BackupValue{Kind: "blob", Blob: base64.StdEncoding.EncodeToString(typed)}, nil
	case int64:
		return BackupValue{Kind: "integer", Integer: typed}, nil
	case float64:
		return BackupValue{Kind: "real", Real: typed}, nil
	case bool:
		if typed {
			return BackupValue{Kind: "integer", Integer: 1}, nil
		}
		return BackupValue{Kind: "integer"}, nil
	default:
		body, err := json.Marshal(typed)
		if err != nil {
			return BackupValue{}, err
		}
		return BackupValue{Kind: "text", Text: string(body)}, nil
	}
}

func (value BackupValue) decode() (any, error) {
	switch value.Kind {
	case "null":
		return nil, nil
	case "text":
		return value.Text, nil
	case "integer":
		return value.Integer, nil
	case "real":
		return value.Real, nil
	case "blob":
		decoded, err := base64.StdEncoding.DecodeString(value.Blob)
		if err != nil {
			return nil, err
		}
		return decoded, nil
	default:
		return nil, fmt.Errorf("unknown backup value kind %q", value.Kind)
	}
}

type queryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func tableColumns(ctx context.Context, db queryer, name string) ([]string, error) {
	rows, err := db.QueryContext(ctx, "PRAGMA table_info("+quoteIdentifier(name)+")")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTableColumns(rows, name)
}

func scanTableColumns(rows *sql.Rows, name string) ([]string, error) {
	columns := make([]string, 0)
	for rows.Next() {
		var cid, notNull, primaryKey int
		var columnName, columnType string
		var defaultValue any
		if err := rows.Scan(&cid, &columnName, &columnType, &notNull, &defaultValue, &primaryKey); err != nil {
			return nil, fmt.Errorf("read columns for %s: %w", name, err)
		}
		columns = append(columns, columnName)
	}
	return columns, rows.Err()
}

func tableExists(ctx context.Context, db queryer, name string) (bool, error) {
	var exists bool
	err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?)", name).Scan(&exists)
	return exists, err
}

func quoteIdentifier(value string) string {
	return `"` + strings.ReplaceAll(value, `"`, `""`) + `"`
}

func sameStrings(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}
