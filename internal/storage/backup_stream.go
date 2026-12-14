package storage

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

// All tables come from one read transaction, including when the response is
// streamed row-by-row. Credentials and runtime tables stay out of both formats.
func walkBackup(ctx context.Context, db *sql.DB, header func(BackupDocument) error, table func(*sql.Tx, string, []string) error) error {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	doc := BackupDocument{Format: BackupFormat, Version: 1, CreatedAt: time.Now().UTC()}
	if err = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(version), 0) FROM schema_migrations").Scan(&doc.SchemaVersion); err != nil {
		return err
	}
	if err = header(doc); err != nil {
		return err
	}
	for _, name := range backupTables {
		if _, skip := restoreSkippedTables[name]; skip {
			continue
		}
		present, err := tableExists(ctx, tx, name)
		if err != nil {
			return err
		}
		if !present {
			continue
		}
		cols, err := tableColumns(ctx, tx, name)
		if err != nil {
			return err
		}
		if err = table(tx, name, cols); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// WriteBackup emits the original JSON wire format without retaining the library
// or a second, encoded copy in RAM.
func WriteBackup(ctx context.Context, db *sql.DB, dest io.Writer) error {
	w := bufio.NewWriter(dest)
	encoder := json.NewEncoder(w)
	firstTable := true
	err := walkBackup(ctx, db, func(doc BackupDocument) error {
		_, err := fmt.Fprintf(w, `{"format":%q,"version":%d,"schema_version":%d,"created_at":%q,"tables":[`, doc.Format, doc.Version, doc.SchemaVersion, doc.CreatedAt.Format(time.RFC3339Nano))
		return err
	}, func(tx *sql.Tx, name string, cols []string) error {
		if !firstTable {
			if err := w.WriteByte(','); err != nil {
				return err
			}
		}
		firstTable = false
		columns, err := json.Marshal(cols)
		if err != nil {
			return err
		}
		if _, err = fmt.Fprintf(w, `{"name":%q,"columns":%s,"rows":[`, name, columns); err != nil {
			return err
		}
		firstRow := true
		err = visitBackupRows(ctx, tx, name, cols, func(row []BackupValue) error {
			if !firstRow {
				if err := w.WriteByte(','); err != nil {
					return err
				}
			}
			firstRow = false
			return encoder.Encode(row)
		})
		if err != nil {
			return err
		}
		_, err = w.WriteString("]}")
		return err
	})
	if err != nil {
		return err
	}
	if _, err = w.WriteString("]}"); err != nil {
		return err
	}
	return w.Flush()
}

// BackupSanitizer builds a row transformation once for each table.
type BackupSanitizer func(BackupTable) func([]BackupValue)

type backupRowSection struct {
	file           *os.File
	offset, size   int64
	count          int
	addArchiveFlag bool
}

func (t BackupTable) rowCount() int {
	if t.source != nil {
		return t.source.count
	}
	return len(t.Rows)
}

func expectDelimiter(d *json.Decoder, want json.Delim) error {
	token, err := d.Token()
	if err != nil {
		return err
	}
	if token != want {
		return fmt.Errorf("expected %q in backup", want)
	}
	return nil
}

func readObject(d *json.Decoder, field func(string) error) error {
	if err := expectDelimiter(d, '{'); err != nil {
		return err
	}
	for d.More() {
		token, err := d.Token()
		if err != nil {
			return err
		}
		name, ok := token.(string)
		if !ok {
			return errors.New("invalid backup field name")
		}
		if err := field(name); err != nil {
			return err
		}
	}
	return expectDelimiter(d, '}')
}

// ReadBackupFile indexes row arrays in a private staging file. Callers keep it
// open until restore returns. Fields can appear in any JSON object order.
func ReadBackupFile(ctx context.Context, f *os.File) (BackupDocument, error) {
	var doc BackupDocument
	size, err := f.Stat()
	if err != nil {
		return doc, err
	}
	d := json.NewDecoder(io.NewSectionReader(f, 0, size.Size()))
	err = readObject(d, func(name string) error {
		switch name {
		case "format":
			return d.Decode(&doc.Format)
		case "version":
			return d.Decode(&doc.Version)
		case "schema_version":
			return d.Decode(&doc.SchemaVersion)
		case "created_at":
			return d.Decode(&doc.CreatedAt)
		case "tables":
			if err := expectDelimiter(d, '['); err != nil {
				return err
			}
			for d.More() {
				if err := ctx.Err(); err != nil {
					return err
				}
				t, err := indexBackupTable(ctx, d, f)
				if err != nil {
					return err
				}
				doc.Tables = append(doc.Tables, t)
				if len(doc.Tables) > len(backupTables) {
					return errors.New("too many backup tables")
				}
			}
			return expectDelimiter(d, ']')
		default:
			return discardBackupJSON(d)
		}
	})
	if err == nil {
		// Token checks trailing non-whitespace without decoding another document.
		if _, end := d.Token(); end != io.EOF {
			err = errors.New("expected a single backup document")
		}
	}
	return doc, err
}

func discardBackupJSON(d *json.Decoder) error {
	var value json.RawMessage
	return d.Decode(&value)
}

func indexBackupTable(ctx context.Context, d *json.Decoder, f *os.File) (BackupTable, error) {
	var t BackupTable
	hasRows := false
	err := readObject(d, func(name string) error {
		switch name {
		case "name":
			return d.Decode(&t.Name)
		case "columns":
			return d.Decode(&t.Columns)
		case "rows":
			if hasRows {
				return errors.New("duplicate rows in backup table")
			}
			hasRows = true
			token, err := d.Token()
			if err != nil {
				return err
			}
			// Older serializers can encode an empty slice as null.
			if token == nil {
				return nil
			}
			if token != json.Delim('[') {
				return errors.New("invalid backup rows")
			}
			section := &backupRowSection{file: f, offset: d.InputOffset() - 1}
			var raw json.RawMessage
			for d.More() {
				if err := ctx.Err(); err != nil {
					return err
				}
				if err := d.Decode(&raw); err != nil {
					return err
				}
				section.count++
			}
			if err := expectDelimiter(d, ']'); err != nil {
				return err
			}
			section.size = d.InputOffset() - section.offset
			t.source = section
			return nil
		default:
			return discardBackupJSON(d)
		}
	})
	if err == nil && (!hasRows || t.Name == "" || len(t.Columns) == 0) {
		err = errors.New("incomplete backup table")
	}
	return t, err
}

func (t BackupTable) visitRows(visit func([]BackupValue) error) error {
	if t.source == nil {
		for _, row := range t.Rows {
			if err := visit(row); err != nil {
				return err
			}
		}
		return nil
	}
	s := t.source
	d := json.NewDecoder(io.NewSectionReader(s.file, s.offset, s.size))
	if err := expectDelimiter(d, '['); err != nil {
		return err
	}
	for d.More() {
		var row []BackupValue
		if err := d.Decode(&row); err != nil {
			return err
		}
		if s.addArchiveFlag {
			row = append(row, BackupValue{Kind: "integer"})
		}
		if err := visit(row); err != nil {
			return err
		}
	}
	return expectDelimiter(d, ']')
}

func insertBackupTable(ctx context.Context, tx *sql.Tx, table BackupTable, sanitizer BackupSanitizer) error {
	quoted := make([]string, len(table.Columns))
	marks := make([]string, len(table.Columns))
	for i, col := range table.Columns {
		quoted[i] = quoteIdentifier(col)
		marks[i] = "?"
	}
	stmt, err := tx.PrepareContext(ctx, "INSERT INTO "+quoteIdentifier(table.Name)+" ("+strings.Join(quoted, ",")+") VALUES ("+strings.Join(marks, ",")+")")
	if err != nil {
		return err
	}
	defer stmt.Close()
	var sanitize func([]BackupValue)
	if sanitizer != nil {
		sanitize = sanitizer(table)
	}
	values := make([]any, len(quoted))
	return table.visitRows(func(row []BackupValue) error {
		if len(row) != len(values) {
			return fmt.Errorf("backup table %q has a row with the wrong column count", table.Name)
		}
		if sanitize != nil {
			sanitize(row)
		}
		for i, v := range row {
			value, err := v.decode()
			if err != nil {
				return fmt.Errorf("decode %s row: %w", table.Name, err)
			}
			values[i] = value
		}
		if _, err := stmt.ExecContext(ctx, values...); err != nil {
			return fmt.Errorf("restore table %s: %w", table.Name, err)
		}
		return nil
	})
}
