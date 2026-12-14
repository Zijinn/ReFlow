package httpapi

import (
	"errors"
	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/Zijinn/ReFlow/internal/storage"
	"net/http"
)

func (s *Server) researchRecords(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	profile := domain.DefaultProfileID
	switch r.Method {
	case http.MethodGet:
		items, err := storage.ListResearchRecords(ctx, s.db, profile)
		if err != nil {
			s.storageError(w, r, err)
			return
		}
		writeJSON(w, 200, map[string]any{"items": items})
	case http.MethodPost:
		var v storage.ResearchRecord
		if err := decodeJSON(w, r, &v); err != nil {
			writeJSONDecodeError(w, r, err, "invalid_request", "Invalid research record")
			return
		}
		item, err := storage.AddResearchRecord(ctx, s.db, profile, v)
		if errors.Is(err, storage.ErrInvalidRecord) {
			writeProblem(w, r, 400, "invalid_record", "Invalid record", "Check the record type, length and paper.")
			return
		}
		if err != nil {
			s.storageError(w, r, err)
			return
		}
		writeJSON(w, 201, item)
	case http.MethodDelete:
		if err := storage.DeleteResearchRecord(ctx, s.db, profile, r.PathValue("id")); err != nil {
			s.storageError(w, r, err)
			return
		}
		w.WriteHeader(204)
	}
}
func (s *Server) researchTrash(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		items, err := storage.ListTrash(r.Context(), s.db, domain.DefaultProfileID)
		if err != nil {
			s.storageError(w, r, err)
			return
		}
		writeJSON(w, 200, map[string]any{"items": items})
		return
	}
	err := storage.ResolveTrash(r.Context(), s.db, domain.DefaultProfileID, r.PathValue("id"), r.Method == http.MethodPost)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			s.storageError(w, r, err)
			return
		}
		s.logger.ErrorContext(r.Context(), "resolve trash", "error", err)
		writeProblem(w, r, 409, "restore_conflict", "Recovery blocked", "The owner may be missing or the item already exists. No changes were made.")
		return
	}
	w.WriteHeader(204)
}
func (s *Server) syncDifferences(w http.ResponseWriter, r *http.Request) {
	if !s.requireSync(w, r) {
		return
	}
	diff, err := s.syncs.LibraryDifferences(r.Context(), r.PathValue("accountID"))
	if err != nil {
		writeProblem(w, r, 409, "preview_unavailable", "Preview unavailable", "Cannot compare the two libraries. No changes were made.")
		return
	}
	writeJSON(w, 200, map[string]any{"items": diff})
}
