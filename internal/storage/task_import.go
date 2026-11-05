package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/google/uuid"
)

const (
	taskImportIDLimit   = 200
	taskImportNodeLimit = 10000
	taskScopeImport     = "task_import"
)

// TaskImportInput preserves the original source separately from the authoritative
// outline. The import ID is scoped to a profile and is never a thread ID.
type TaskImportInput struct {
	ImportID    string            `json:"import_id"`
	Outline     TaskImportOutline `json:"outline"`
	MapMarkdown string            `json:"map_markdown"`
}

type TaskImportOutline struct {
	Thread string            `json:"thread"`
	Layers []TaskImportLayer `json:"layers"`
}

type TaskImportLayer struct {
	Title string           `json:"title"`
	Tasks []TaskImportTask `json:"tasks"`
}

type TaskImportTask struct {
	Title string           `json:"title"`
	Steps []TaskImportStep `json:"steps"`
}

type TaskImportStep struct {
	Name string `json:"name"`
	Done bool   `json:"done"`
}

// ErrTaskImportConflict means a retry ID has already committed another payload.
var ErrTaskImportConflict = errors.New("task import ID already used for another payload")

func validateTaskImport(input TaskImportInput) error {
	text := func(field, value string, limit int, required bool) error {
		if !utf8.ValidString(value) {
			return taskValidationf(taskScopeImport, "field %q must be valid UTF-8", field)
		}
		if required {
			return validateTaskRequired(taskScopeImport, field, value, limit)
		}
		return validateTaskText(taskScopeImport, field, value, limit)
	}
	if err := text("import_id", input.ImportID, taskImportIDLimit, true); err != nil {
		return err
	}
	if err := text("outline.thread", input.Outline.Thread, taskTextLimit, true); err != nil {
		return err
	}
	if err := text("map_markdown", input.MapMarkdown, taskMapLimit, false); err != nil {
		return err
	}
	if input.Outline.Layers == nil || len(input.Outline.Layers) == 0 || len(input.Outline.Layers) > taskReorderLimit {
		return taskValidationf(taskScopeImport, "outline.layers must contain 1 to %d layers", taskReorderLimit)
	}
	nodes, tasks := len(input.Outline.Layers), 0
	for layerIndex, layer := range input.Outline.Layers {
		prefix := fmt.Sprintf("outline.layers[%d]", layerIndex)
		if err := text(prefix+".title", layer.Title, taskTextLimit, true); err != nil {
			return err
		}
		if layer.Tasks == nil || len(layer.Tasks) > taskReorderLimit {
			return taskValidationf(taskScopeImport, "%s.tasks must be an array of at most %d tasks", prefix, taskReorderLimit)
		}
		tasks += len(layer.Tasks)
		nodes += len(layer.Tasks)
		for taskIndex, task := range layer.Tasks {
			taskPrefix := fmt.Sprintf("%s.tasks[%d]", prefix, taskIndex)
			if err := text(taskPrefix+".title", task.Title, taskTextLimit, true); err != nil {
				return err
			}
			if task.Steps == nil || len(task.Steps) > taskReorderLimit {
				return taskValidationf(taskScopeImport, "%s.steps must be an array of at most %d steps", taskPrefix, taskReorderLimit)
			}
			nodes += len(task.Steps)
			if nodes > taskImportNodeLimit {
				return taskValidationf(taskScopeImport, "outline exceeds %d total layers, tasks and steps", taskImportNodeLimit)
			}
			for stepIndex, step := range task.Steps {
				if err := text(fmt.Sprintf("%s.steps[%d].name", taskPrefix, stepIndex), step.Name, taskTextLimit, true); err != nil {
					return err
				}
			}
		}
	}
	if tasks == 0 {
		return taskValidationf(taskScopeImport, "outline must contain at least one task")
	}
	return nil
}

// ImportTasks validates the entire tree before acquiring a write transaction.
// The immediate transaction (configured by Open) serializes receipt lookup and
// creation, so concurrent retries cannot both create a thread. Its response is
// assembled from exactly the committed rows and saved with the receipt, allowing
// a lost-response retry to replay the original result without re-running writes.
// Deleting the thread cascades its receipt; library restores clear all receipts.
func ImportTasks(ctx context.Context, db *sql.DB, profileID string, input TaskImportInput) (domain.TaskThread, bool, error) {
	if err := validateTaskImport(input); err != nil {
		return domain.TaskThread{}, false, err
	}
	payload, err := json.Marshal(input)
	if err != nil {
		return domain.TaskThread{}, false, fmt.Errorf("encode task import: %w", err)
	}
	digest := sha256.Sum256(payload)
	payloadHash := hex.EncodeToString(digest[:])
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskThread{}, false, fmt.Errorf("begin task import: %w", err)
	}
	defer tx.Rollback()
	var storedHash, responseJSON string
	err = tx.QueryRowContext(ctx, `SELECT payload_hash, response_json FROM task_imports
		WHERE profile_id = ? AND import_id = ?`, profileID, input.ImportID).Scan(&storedHash, &responseJSON)
	if err == nil {
		if storedHash != payloadHash {
			return domain.TaskThread{}, false, ErrTaskImportConflict
		}
		var thread domain.TaskThread
		if err := json.Unmarshal([]byte(responseJSON), &thread); err != nil {
			return domain.TaskThread{}, false, fmt.Errorf("decode task import receipt: %w", err)
		}
		return thread, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return domain.TaskThread{}, false, fmt.Errorf("read task import receipt: %w", err)
	}

	now := formatTime(time.Now().UTC())
	position, err := nextTaskPosition(ctx, tx, "task_threads", "profile_id = ?", profileID)
	if err != nil {
		return domain.TaskThread{}, false, err
	}
	thread := domain.TaskThread{ID: uuid.NewString(), Name: strings.TrimSpace(input.Outline.Thread), Position: position, MapMarkdown: input.MapMarkdown}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_threads
		(id, profile_id, name, position, archived, map_markdown, created_at, updated_at)
		VALUES (?, ?, ?, ?, 0, ?, ?, ?)`, thread.ID, profileID, thread.Name, position, input.MapMarkdown, now, now); err != nil {
		return domain.TaskThread{}, false, fmt.Errorf("import task thread: %w", err)
	}
	layers := make([]domain.TaskLayer, 0, len(input.Outline.Layers))
	items := make([]domain.TaskItem, 0)
	assignments := make(map[string][]domain.TaskAssignment)
	steps := make(map[string][]domain.TaskStep)
	for layerIndex, sourceLayer := range input.Outline.Layers {
		layer := domain.TaskLayer{ID: uuid.NewString(), Name: strings.TrimSpace(sourceLayer.Title), Position: layerIndex}
		if _, err := tx.ExecContext(ctx, `INSERT INTO task_layers
			(id, thread_id, profile_id, name, position, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`, layer.ID, thread.ID, profileID, layer.Name, layerIndex, now, now); err != nil {
			return domain.TaskThread{}, false, fmt.Errorf("import task layer: %w", err)
		}
		layers = append(layers, layer)
		for taskIndex, sourceTask := range sourceLayer.Tasks {
			item := domain.TaskItem{ID: uuid.NewString(), Title: strings.TrimSpace(sourceTask.Title), Position: len(items)}
			assignment := domain.TaskAssignment{ID: uuid.NewString(), LayerID: layer.ID, LayerPosition: layerIndex, Position: taskIndex}
			itemSteps := make([]domain.TaskStep, 0, len(sourceTask.Steps))
			for stepIndex, sourceStep := range sourceTask.Steps {
				step := domain.TaskStep{ID: uuid.NewString(), Name: strings.TrimSpace(sourceStep.Name), Done: sourceStep.Done, Position: stepIndex}
				if step.Done {
					step.DoneAt = now
				}
				itemSteps = append(itemSteps, step)
			}
			if taskStepsClosed(itemSteps) {
				item.ClosedAt, assignment.ClosedAt = now, now
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO task_items
				(id, thread_id, profile_id, title, position, closed_at, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, item.ID, thread.ID, profileID, item.Title, item.Position, item.ClosedAt, now, now); err != nil {
				return domain.TaskThread{}, false, fmt.Errorf("import task item: %w", err)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO task_assignments
				(id, item_id, layer_id, position, closed_at) VALUES (?, ?, ?, ?, ?)`,
				assignment.ID, item.ID, layer.ID, assignment.Position, assignment.ClosedAt); err != nil {
				return domain.TaskThread{}, false, fmt.Errorf("import task assignment: %w", err)
			}
			for _, step := range itemSteps {
				if _, err := tx.ExecContext(ctx, `INSERT INTO task_steps
					(id, assignment_id, name, done, position, done_at, created_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, step.ID, assignment.ID, step.Name, boolInt(step.Done), step.Position, step.DoneAt, now, now); err != nil {
					return domain.TaskThread{}, false, fmt.Errorf("import task step: %w", err)
				}
			}
			items = append(items, item)
			assignments[item.ID] = []domain.TaskAssignment{assignment}
			steps[assignment.ID] = itemSteps
		}
	}
	thread = assembleTaskThread(thread, layers, items, assignments, steps)
	response, err := json.Marshal(thread)
	if err != nil {
		return domain.TaskThread{}, false, fmt.Errorf("encode task import response: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_imports
		(profile_id, import_id, payload_hash, thread_id, response_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, profileID, input.ImportID, payloadHash, thread.ID, string(response), now); err != nil {
		return domain.TaskThread{}, false, fmt.Errorf("save task import receipt: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskThread{}, false, fmt.Errorf("commit task import: %w", err)
	}
	return thread, true, nil
}
