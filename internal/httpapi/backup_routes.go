package httpapi

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/Zijinn/ReFlow/internal/storage"
)

// Keep the same ceiling on both directions, below the desktop webview's
// single-string ceiling. Large library operations get their own transfer time.
const maxBackupBodyBytes = 500 << 20
const backupTransferTimeout = 15 * time.Minute

type limitedBackupWriter struct {
	dest io.Writer
	left int64
}

var errBackupTooLarge = errors.New("backup exceeds the 500 MiB portable file limit")

func (w *limitedBackupWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > w.left {
		return 0, errBackupTooLarge
	}
	n, err := w.dest.Write(p)
	w.left -= int64(n)
	return n, err
}

func closeBackupFile(f *os.File) {
	f.Close()
	os.Remove(f.Name())
}

func (s *Server) exportBackup(w http.ResponseWriter, r *http.Request) {
	controller := http.NewResponseController(w)
	_ = controller.SetWriteDeadline(time.Now().Add(backupTransferTimeout))
	f, err := os.CreateTemp("", "reflow-export-*.json")
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	defer closeBackupFile(f)
	output := &limitedBackupWriter{dest: f, left: maxBackupBodyBytes}
	if err := storage.WriteBackup(r.Context(), s.db, output); err != nil {
		if errors.Is(err, errBackupTooLarge) {
			writeProblem(w, r, http.StatusRequestEntityTooLarge, "backup_too_large", "Backup too large", err.Error())
		} else {
			s.internalError(w, r, err)
		}
		return
	}
	size := int64(maxBackupBodyBytes) - output.left
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="reflow-backup.json"`)
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	if _, err = io.Copy(w, io.NewSectionReader(f, 0, size)); err != nil {
		s.logger.WarnContext(r.Context(), "backup download interrupted", "error", err)
	}
}

func (s *Server) restoreBackup(w http.ResponseWriter, r *http.Request) {
	s.restoreBackupWithinLimit(w, r, maxBackupBodyBytes)
}

func (s *Server) restoreBackupWithinLimit(w http.ResponseWriter, r *http.Request, limit int64) {
	controller := http.NewResponseController(w)
	deadline := time.Now().Add(backupTransferTimeout)
	_ = controller.SetReadDeadline(deadline)
	_ = controller.SetWriteDeadline(deadline)
	if r.ContentLength > limit {
		writeJSONDecodeError(w, r, &http.MaxBytesError{Limit: limit}, "invalid_backup", "Invalid backup")
		return
	}
	f, err := os.CreateTemp("", "reflow-restore-*.json")
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	defer closeBackupFile(f)
	if _, err = io.Copy(f, http.MaxBytesReader(w, r.Body, limit)); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSONDecodeError(w, r, err, "invalid_backup", "Invalid backup")
		} else {
			s.internalError(w, r, fmt.Errorf("stage backup: %w", err))
		}
		return
	}
	document, err := storage.ReadBackupFile(r.Context(), f)
	if err != nil {
		writeJSONDecodeError(w, r, err, "invalid_backup", "Invalid backup")
		return
	}
	// Quiesce the job manager so in-flight refreshes and AI tasks do not write
	// into tables being replaced.
	maintenanceCtx, cancelMaintenance := context.WithTimeout(r.Context(), 30*time.Second)
	err = s.jobs.EnterMaintenance(maintenanceCtx, "")
	cancelMaintenance()
	if err != nil {
		writeProblem(w, r, http.StatusServiceUnavailable, "restore_busy", "Backup restore could not start", "Background work did not stop before the restore deadline.")
		return
	}
	defer s.jobs.ExitMaintenance()
	if err := storage.RestoreBackupWithSanitizer(r.Context(), s.db, document, s.feeds.BackupRowSanitizer); err != nil {
		s.logger.ErrorContext(r.Context(), "backup restore failed", "error", err)
		writeProblem(w, r, http.StatusUnprocessableEntity, "restore_failed", "Backup could not be restored",
			"The backup could not be restored. Check that it is a ReFlow backup for this schema version.")
		return
	}
	s.events.Publish("library.restored", map[string]any{"created_at": document.CreatedAt})
	writeJSON(w, http.StatusOK, map[string]string{"status": "restored"})
}
