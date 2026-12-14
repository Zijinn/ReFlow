package service

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/Zijinn/ReFlow/internal/storage"
	"slices"
)

type LibraryDifference struct {
	Table   string `json:"table"`
	Local   int    `json:"local"`
	Remote  int    `json:"remote"`
	Changed int    `json:"changed"`
}

// Preview is read-only. Never return row contents, credentials or local paths.
func (s *SyncService) LibraryDifferences(ctx context.Context, id string) ([]LibraryDifference, error) {
	r, err := storage.GetSyncAccountRecord(ctx, s.db, domain.DefaultProfileID, id)
	if err != nil {
		return nil, err
	}
	a := &r.Account
	if !isLibrarySyncProvider(a.Provider) {
		return nil, errors.New("snapshot provider required")
	}
	a.Endpoint, err = normalizeLibrarySyncEndpoint(a.Provider, a.Endpoint)
	if err != nil {
		return nil, err
	}
	if err = validateLibrarySyncTransport(a.Provider, a.Endpoint, a.AllowPrivateNetwork); err != nil {
		return nil, err
	}
	creds, err := s.decryptCredentials(r)
	if err != nil {
		return nil, err
	}
	remote, exists, _, err := s.readRemoteSnapshot(ctx, r, creds)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, errors.New("remote snapshot missing")
	}
	local, err := storage.ExportLibrarySnapshot(ctx, s.db)
	if err != nil {
		return nil, err
	}
	return compareLibraries(local, remote)
}

func compareLibraries(local, remote storage.BackupDocument) ([]LibraryDifference, error) {
	index := func(doc storage.BackupDocument, name string) (map[string][32]byte, error) {
		m := map[string][32]byte{}
		for _, t := range doc.Tables {
			if t.Name != name {
				continue
			}
			col := slices.Index(t.Columns, "id")
			for _, row := range t.Rows {
				if col < 0 || len(row) != len(t.Columns) || row[col].Text == "" {
					return nil, errors.New("invalid snapshot row")
				}
				key := row[col].Text
				if _, dup := m[key]; dup {
					return nil, errors.New("duplicate snapshot row")
				}
				data, err := json.Marshal(row)
				if err != nil {
					return nil, err
				}
				m[key] = sha256.Sum256(data)
			}
		}
		return m, nil
	}
	out := []LibraryDifference{}
	for _, name := range []string{"research_papers", "research_records", "quick_tasks", "task_threads", "task_layers", "task_items", "task_assignments", "task_steps", "entries", "entry_annotations"} {
		l, err := index(local, name)
		if err != nil {
			return nil, err
		}
		r, err := index(remote, name)
		if err != nil {
			return nil, err
		}
		d := LibraryDifference{Table: name}
		for id, v := range l {
			if other, ok := r[id]; !ok {
				d.Local++
			} else if v != other {
				d.Changed++
			}
		}
		for id := range r {
			if _, ok := l[id]; !ok {
				d.Remote++
			}
		}
		if d.Local+d.Remote+d.Changed > 0 {
			out = append(out, d)
		}
	}
	return out, nil
}
