package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// The 长任务 board limits reuse the research values on purpose: a board card and a
// paper row have to read in the same narrow column, so the two modules drift
// together instead of one quietly allowing a longer string than the other renders.
const (
	taskTextLimit     = 500
	taskLongTextLimit = 2000
	taskReorderLimit  = 500
	taskMapLimit      = 20000
)

// taskDateLayout is the only date form the board accepts. Dates stay TEXT exactly
// like the research table's deadline, and ” means "no date picked" rather than a
// NULL the client would have to special-case on every card.
const taskDateLayout = "2006-01-02"

// Validation scopes name which board entity a client-fixable problem belongs to, so
// the API layer can answer invalid_task_layer instead of one generic code and the
// editor that sent the request knows which field to re-open.
const (
	taskScopeThread     = "task_thread"
	taskScopeLayer      = "task_layer"
	taskScopeItem       = "task_item"
	taskScopeAssignment = "task_assignment"
	taskScopeStep       = "task_step"
)

// TaskValidationError reports a client-fixable board problem so the API layer can
// answer 400 instead of 500.
type TaskValidationError struct {
	Scope  string
	Reason string
}

func (e *TaskValidationError) Error() string { return e.Reason }

// Code is the problem code the API layer answers with, derived from the scope so a
// new entity cannot ship a validation error whose code the handler never maps.
func (e *TaskValidationError) Code() string { return "invalid_" + e.Scope }

func taskValidationf(scope, format string, args ...any) *TaskValidationError {
	return &TaskValidationError{Scope: scope, Reason: fmt.Sprintf(format, args...)}
}

// ErrTaskAssignmentExists reports placing one item in one layer twice. Left to the
// UNIQUE (item_id, layer_id) key the driver would answer 500 with a constraint
// message nobody can act on, so the collision is detected and surfaced as
// 409 assignment_exists.
var ErrTaskAssignmentExists = errors.New("task assignment already exists")

// --- validation ---

func validateTaskText(scope, field, value string, limit int) error {
	if utf8.RuneCountInString(value) > limit {
		return taskValidationf(scope, "field %q exceeds %d characters", field, limit)
	}
	return nil
}

// validateTaskRequired is the rule the board enforces on names: a thread, a layer,
// a card and a step all render their label as the only text on the row, so an empty
// one is not a display problem but an unfinished write.
func validateTaskRequired(scope, field, value string, limit int) error {
	if strings.TrimSpace(value) == "" {
		return taskValidationf(scope, "field %q must not be empty", field)
	}
	return validateTaskText(scope, field, value, limit)
}

// validateTaskDate accepts ” (no date) or a calendar-exact YYYY-MM-DD. The
// re-format check is what rejects 2026-13-01 and 2026-02-30: time.Parse rolls some
// impossible dates over instead of failing, and a rolled-over date would put a
// card's deadline on a day the user never typed.
func validateTaskDate(scope, field, value string) error {
	if value == "" {
		return nil
	}
	parsed, err := time.Parse(taskDateLayout, value)
	if err != nil || parsed.Format(taskDateLayout) != value {
		return taskValidationf(scope, "field %q must be '' or YYYY-MM-DD, got %q", field, value)
	}
	return nil
}

// validateTaskWindow keeps a placement's range from running backwards. It is only
// checked when both ends are set, because the board lets the owner type the due
// date first and add the start date later.
func validateTaskWindow(scope, startDate, dueDate string) error {
	if startDate == "" || dueDate == "" {
		return nil
	}
	if dueDate < startDate {
		return taskValidationf(scope, "due_date %q is before start_date %q", dueDate, startDate)
	}
	return nil
}

// --- derived rule predicates, in SQL ---

// taskAllStepsDoneSQL spells the 本层已收口 rule for the assignment whose id is
// reachable as assignmentID: at least one step, and no step left undone. The Go
// derivation in taskStepsClosed is the same rule; both exist because the write path
// has to reconcile closed_at for rows it never loaded, and a stored boolean would
// let the two definitions drift apart.
func taskAllStepsDoneSQL(assignmentID string) string {
	return fmt.Sprintf(`(SELECT COUNT(*) FROM task_steps s WHERE s.assignment_id = %s) > 0
		AND (SELECT COUNT(*) FROM task_steps s WHERE s.assignment_id = %s AND s.done = 0) = 0`,
		assignmentID, assignmentID)
}

// taskItemClosedSQL is the item-level 已收口 rule: at least one placement, and every
// placement closed.
func taskItemClosedSQL() string {
	return `(SELECT COUNT(*) FROM task_assignments a WHERE a.item_id = task_items.id) > 0
		AND NOT EXISTS (SELECT 1 FROM task_assignments a
			WHERE a.item_id = task_items.id AND NOT (` + taskAllStepsDoneSQL("a.id") + `))`
}

// taskExecer is the write half of *sql.DB and *sql.Tx, so one helper serves both
// the transaction that made a change and a standalone statement that is its own.
type taskExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// syncTaskClosedStamps rewrites the two closed_at display columns for the items
// selected by itemWhere so they agree with the step-derived truth: stamped when the
// last step flips to done, cleared when a step flips back. Each statement only
// matches the rows whose value genuinely has to change, so a write that left the
// close state alone never re-stamps a card's history.
//
// itemWhere is written over task_items columns; the placement statements reach the
// same set through a subquery, because task_assignments has no thread or profile
// column of its own.
func syncTaskClosedStamps(ctx context.Context, exec taskExecer, itemWhere string, args []any, now string) error {
	assignmentScope := fmt.Sprintf("item_id IN (SELECT id FROM task_items WHERE %s)", itemWhere)
	itemScope := itemWhere
	assignmentClosed := taskAllStepsDoneSQL("task_assignments.id")
	statements := []struct {
		query  string
		values []any
	}{
		{fmt.Sprintf(`UPDATE task_assignments SET closed_at = ''
			WHERE closed_at <> '' AND %s AND NOT (%s)`, assignmentScope, assignmentClosed), nil},
		{fmt.Sprintf(`UPDATE task_assignments SET closed_at = ?
			WHERE closed_at = '' AND %s AND %s`, assignmentScope, assignmentClosed), []any{now}},
		{fmt.Sprintf(`UPDATE task_items SET closed_at = ''
			WHERE closed_at <> '' AND %s AND NOT (%s)`, itemScope, taskItemClosedSQL()), nil},
		{fmt.Sprintf(`UPDATE task_items SET closed_at = ?
			WHERE closed_at = '' AND %s AND %s`, itemScope, taskItemClosedSQL()), []any{now}},
	}
	for _, statement := range statements {
		values := append(append([]any{}, statement.values...), args...)
		if _, err := exec.ExecContext(ctx, statement.query, values...); err != nil {
			return fmt.Errorf("sync task closed stamps: %w", err)
		}
	}
	return nil
}

// ResolveTaskThreadID reports the 主线 a board row belongs to, so a write that
// arrived by entity id can still publish the thread the client should refresh.
func ResolveTaskThreadID(ctx context.Context, db *sql.DB, profileID, entity, id string) (string, error) {
	switch entity {
	case "thread":
		if err := requireTaskThread(ctx, db, profileID, id); err != nil {
			return "", err
		}
		return id, nil
	case "layer":
		return taskLayerThreadID(ctx, db, profileID, id)
	case "item":
		return taskItemThreadID(ctx, db, profileID, id)
	case "assignment":
		return taskAssignmentThreadID(ctx, db, profileID, id)
	case "step":
		return taskStepThreadID(ctx, db, profileID, id)
	default:
		return "", fmt.Errorf("resolve task thread: unknown board entity %q", entity)
	}
}

func requireTaskThread(ctx context.Context, db *sql.DB, profileID, id string) error {
	var exists bool
	if err := db.QueryRowContext(ctx,
		"SELECT EXISTS(SELECT 1 FROM task_threads WHERE profile_id = ? AND id = ?)", profileID, id).
		Scan(&exists); err != nil {
		return fmt.Errorf("check task thread: %w", err)
	}
	if !exists {
		return ErrNotFound
	}
	return nil
}

func taskLayerThreadID(ctx context.Context, db *sql.DB, profileID, id string) (string, error) {
	return scanTaskOwnerID(ctx, db,
		"SELECT thread_id FROM task_layers WHERE profile_id = ? AND id = ?", id, profileID, "task layer")
}

func taskItemThreadID(ctx context.Context, db *sql.DB, profileID, id string) (string, error) {
	return scanTaskOwnerID(ctx, db,
		"SELECT thread_id FROM task_items WHERE profile_id = ? AND id = ?", id, profileID, "task item")
}

func taskAssignmentThreadID(ctx context.Context, db *sql.DB, profileID, id string) (string, error) {
	return scanTaskOwnerID(ctx, db, `SELECT i.thread_id FROM task_assignments a
		JOIN task_items i ON i.id = a.item_id WHERE i.profile_id = ? AND a.id = ?`,
		id, profileID, "task assignment")
}

func taskStepThreadID(ctx context.Context, db *sql.DB, profileID, id string) (string, error) {
	return scanTaskOwnerID(ctx, db, `SELECT i.thread_id FROM task_steps s
		JOIN task_assignments a ON a.id = s.assignment_id
		JOIN task_items i ON i.id = a.item_id WHERE i.profile_id = ? AND s.id = ?`,
		id, profileID, "task step")
}

func scanTaskOwnerID(ctx context.Context, db *sql.DB, query, id, profileID, label string) (string, error) {
	var owner string
	err := db.QueryRowContext(ctx, query, profileID, id).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("locate %s: %w", label, err)
	}
	return owner, nil
}

// taskAssignmentItemID resolves the card a placement belongs to, scoped by profile
// so an id from another board answers 404 rather than touching a stranger's rows.
func taskAssignmentItemID(ctx context.Context, db rowQueryer, profileID, assignmentID string) (string, error) {
	var itemID string
	err := db.QueryRowContext(ctx, `SELECT a.item_id FROM task_assignments a
		JOIN task_items i ON i.id = a.item_id WHERE i.profile_id = ? AND a.id = ?`, profileID, assignmentID).
		Scan(&itemID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("locate task assignment item: %w", err)
	}
	return itemID, nil
}

func taskStepAssignmentID(ctx context.Context, db rowQueryer, profileID, stepID string) (string, error) {
	var assignmentID string
	err := db.QueryRowContext(ctx, `SELECT s.assignment_id FROM task_steps s
		JOIN task_assignments a ON a.id = s.assignment_id
		JOIN task_items i ON i.id = a.item_id
		WHERE i.profile_id = ? AND s.id = ?`, profileID, stepID).Scan(&assignmentID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("locate task step assignment: %w", err)
	}
	return assignmentID, nil
}

// --- shared write helpers ---

// tickTaskSteps marks every undone step selected by where as done. Steps already
// done keep the done_at they were originally ticked at, so closing a layer in one
// click does not rewrite the history of work finished last week.
func tickTaskSteps(ctx context.Context, exec taskExecer, where string, arg any) error {
	now := formatTime(time.Now().UTC())
	if _, err := exec.ExecContext(ctx,
		"UPDATE task_steps SET done = 1, done_at = ?, updated_at = ? WHERE done = 0 AND "+where,
		now, now, arg); err != nil {
		return fmt.Errorf("complete task steps: %w", err)
	}
	return nil
}

// nextTaskPosition returns MAX(position)+1 of the sibling set selected by where, or
// 0 when the set is empty. New rows always append: unlike the research list, where
// the row the user just made is the one they are looking for and lands on top, a
// board card the owner adds is work queued behind what is already on the board.
func nextTaskPosition(ctx context.Context, exec queryer, table, where string, args ...any) (int, error) {
	var position int
	if err := exec.QueryRowContext(ctx,
		"SELECT COALESCE(MAX(position)+1, 0) FROM "+table+" WHERE "+where, args...).Scan(&position); err != nil {
		return 0, fmt.Errorf("compute task %s position: %w", table, err)
	}
	return position, nil
}

// requireResearchPaper checks a card's optional paper link against the profile that
// owns it. A dead id would render as a chip pointing at nothing, and one of someone
// else's papers would leak a title, so both are refused before the write.
func requireResearchPaper(ctx context.Context, db *sql.DB, profileID, paperID string) error {
	var exists bool
	if err := db.QueryRowContext(ctx,
		"SELECT EXISTS(SELECT 1 FROM research_papers WHERE profile_id = ? AND id = ?)", profileID, paperID).
		Scan(&exists); err != nil {
		return fmt.Errorf("check research paper: %w", err)
	}
	if !exists {
		return taskValidationf(taskScopeItem, "paper %s is not in this profile's research workspace", paperID)
	}
	return nil
}

func taskNullableString(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}
