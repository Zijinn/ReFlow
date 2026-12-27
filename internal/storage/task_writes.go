package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/google/uuid"
)

// --- thread writes ---

// CreateTaskThread appends a 主线 to the board. A thread with no layers is a legal
// state: the owner names the thread first and adds 层 to it afterwards.
func CreateTaskThread(ctx context.Context, db *sql.DB, profileID, name string) (domain.TaskThread, error) {
	name = strings.TrimSpace(name)
	if err := validateTaskRequired(taskScopeThread, "name", name, taskTextLimit); err != nil {
		return domain.TaskThread{}, err
	}
	now := formatTime(time.Now().UTC())
	id := uuid.NewString()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskThread{}, fmt.Errorf("begin task thread create: %w", err)
	}
	defer tx.Rollback()
	position, err := nextTaskPosition(ctx, tx, "task_threads", "profile_id = ?", profileID)
	if err != nil {
		return domain.TaskThread{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_threads
		(id, profile_id, name, position, archived, map_markdown, created_at, updated_at)
		VALUES (?, ?, ?, ?, 0, '', ?, ?)`, id, profileID, name, position, now, now); err != nil {
		return domain.TaskThread{}, fmt.Errorf("create task thread: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskThread{}, fmt.Errorf("commit task thread create: %w", err)
	}
	return GetTaskThread(ctx, db, profileID, id)
}

// UpdateTaskThread applies a partial patch: a nil field is left alone, so the board
// renames, reorders, or archives a thread in whichever request the control makes.
func UpdateTaskThread(ctx context.Context, db *sql.DB, profileID, id string, patch domain.TaskThreadPatch) (domain.TaskThread, error) {
	if patch.Name != nil {
		trimmed := strings.TrimSpace(*patch.Name)
		if err := validateTaskRequired(taskScopeThread, "name", trimmed, taskTextLimit); err != nil {
			return domain.TaskThread{}, err
		}
		patch.Name = &trimmed
	}
	if patch.Position != nil && *patch.Position < 0 {
		return domain.TaskThread{}, taskValidationf(taskScopeThread, "position must not be negative")
	}
	if err := requireTaskThread(ctx, db, profileID, id); err != nil {
		return domain.TaskThread{}, err
	}
	sets := []string{}
	args := []any{}
	if patch.Name != nil {
		sets = append(sets, "name = ?")
		args = append(args, *patch.Name)
	}
	if patch.Position != nil {
		sets = append(sets, "position = ?")
		args = append(args, *patch.Position)
	}
	if patch.Archived != nil {
		sets, args = appendTaskArchivePatch(sets, args, *patch.Archived)
	}
	if patch.MapMarkdown != nil {
		trimmed := strings.TrimSpace(*patch.MapMarkdown)
		if err := validateTaskText(taskScopeThread, "map_markdown", trimmed, taskMapLimit); err != nil {
			return domain.TaskThread{}, err
		}
		sets = append(sets, "map_markdown = ?")
		args = append(args, trimmed)
	}
	if len(sets) > 0 {
		sets = append(sets, "updated_at = ?")
		args = append(args, formatTime(time.Now().UTC()))
		args = append(args, profileID, id)
		if _, err := db.ExecContext(ctx,
			"UPDATE task_threads SET "+joinComma(sets)+" WHERE profile_id = ? AND id = ?", args...); err != nil {
			return domain.TaskThread{}, fmt.Errorf("update task thread: %w", err)
		}
	}
	return GetTaskThread(ctx, db, profileID, id)
}

// DeleteTaskThread drops a board and everything under it: the cascade from thread to
// layer and item takes the placements, and each placement takes its steps.
func DeleteTaskThread(ctx context.Context, db *sql.DB, profileID, id string) error {
	return deleteWithRecovery(ctx, db, profileID, "task_threads", id)
}

// --- layer writes ---

// CreateTaskLayer appends a 层 to one thread. A missing name is filled in here
// rather than left to the client: the board adds a layer with one click, and the
// label that appears is the server's ordering rule, so the client can send {} and
// still get 第2层 instead of an empty pill.
func CreateTaskLayer(ctx context.Context, db *sql.DB, profileID, threadID string, name *string) (domain.TaskLayer, error) {
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if err := validateTaskRequired(taskScopeLayer, "name", trimmed, taskTextLimit); err != nil {
			return domain.TaskLayer{}, err
		}
		name = &trimmed
	}
	if err := requireTaskThread(ctx, db, profileID, threadID); err != nil {
		return domain.TaskLayer{}, err
	}
	now := formatTime(time.Now().UTC())
	id := uuid.NewString()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskLayer{}, fmt.Errorf("begin task layer create: %w", err)
	}
	defer tx.Rollback()
	position, err := nextTaskPosition(ctx, tx, "task_layers", "profile_id = ? AND thread_id = ?", profileID, threadID)
	if err != nil {
		return domain.TaskLayer{}, err
	}
	label := fmt.Sprintf("第%d层", position+1)
	if name != nil {
		label = *name
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_layers
		(id, thread_id, profile_id, name, position, forced_unlock, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 0, ?, ?)`, id, threadID, profileID, label, position, now, now); err != nil {
		return domain.TaskLayer{}, fmt.Errorf("create task layer: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskLayer{}, fmt.Errorf("commit task layer create: %w", err)
	}
	return GetTaskThreadLayer(ctx, db, profileID, threadID, id)
}

// UpdateTaskLayer applies a partial layer patch. Moving a layer changes which
// predecessor gates it, and unlock is recomputed on read, so a PATCH that only
// mentions position re-chains the whole board by itself.
func UpdateTaskLayer(ctx context.Context, db *sql.DB, profileID, id string, patch domain.TaskLayerPatch) (domain.TaskLayer, error) {
	if patch.Name != nil {
		trimmed := strings.TrimSpace(*patch.Name)
		if err := validateTaskRequired(taskScopeLayer, "name", trimmed, taskTextLimit); err != nil {
			return domain.TaskLayer{}, err
		}
		patch.Name = &trimmed
	}
	if patch.Position != nil && *patch.Position < 0 {
		return domain.TaskLayer{}, taskValidationf(taskScopeLayer, "position must not be negative")
	}
	threadID, err := taskLayerThreadID(ctx, db, profileID, id)
	if err != nil {
		return domain.TaskLayer{}, err
	}
	sets := []string{}
	args := []any{}
	if patch.Name != nil {
		sets = append(sets, "name = ?")
		args = append(args, *patch.Name)
	}
	if patch.Position != nil {
		sets = append(sets, "position = ?")
		args = append(args, *patch.Position)
	}
	if patch.ForcedUnlock != nil {
		sets = append(sets, "forced_unlock = ?")
		args = append(args, boolToInt(*patch.ForcedUnlock))
	}
	if len(sets) > 0 {
		sets = append(sets, "updated_at = ?")
		args = append(args, formatTime(time.Now().UTC()))
		args = append(args, profileID, id)
		if _, err := db.ExecContext(ctx,
			"UPDATE task_layers SET "+joinComma(sets)+" WHERE profile_id = ? AND id = ?", args...); err != nil {
			return domain.TaskLayer{}, fmt.Errorf("update task layer: %w", err)
		}
	}
	return GetTaskThreadLayer(ctx, db, profileID, threadID, id)
}

// DeleteTaskLayer drops a 层 with its placements and their steps. There is no rule
// about removing the only layer or one that still has open work: the board is the
// owner's, and a cascade that refused to run would only teach them to delete a row
// at a time.
func DeleteTaskLayer(ctx context.Context, db *sql.DB, profileID, id string) error {
	threadID, err := taskLayerThreadID(ctx, db, profileID, id)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin task layer delete: %w", err)
	}
	defer tx.Rollback()
	if err := archiveDeleted(ctx, tx, profileID, "task_layers", id); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM task_layers WHERE profile_id = ? AND id = ?", profileID, id)
	if err != nil {
		return fmt.Errorf("delete task layer: %w", err)
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return ErrNotFound
	}
	// The placements this cascade removed can have been the only open ones of
	// their cards, so every item of the thread needs its display stamp reconciled.
	// The layer's own id is gone by now, which is why the whole thread is the scope.
	if err := syncTaskClosedStamps(ctx, tx, "profile_id = ? AND thread_id = ?",
		[]any{profileID, threadID}, formatTime(time.Now().UTC())); err != nil {
		return err
	}
	return tx.Commit()
}

// --- item writes ---

// CreateTaskItem appends a card to one thread. A layerID also mints the placement in
// the same transaction: dropping a card onto a 层 block is one user action, and two
// round trips would let a half-created card show up in between.
func CreateTaskItem(ctx context.Context, db *sql.DB, profileID, threadID, title string, layerID string) (domain.TaskItem, error) {
	title = strings.TrimSpace(title)
	if err := validateTaskRequired(taskScopeItem, "title", title, taskTextLimit); err != nil {
		return domain.TaskItem{}, err
	}
	if err := requireTaskThread(ctx, db, profileID, threadID); err != nil {
		return domain.TaskItem{}, err
	}
	if layerID != "" {
		owner, err := taskLayerThreadID(ctx, db, profileID, layerID)
		if err != nil {
			return domain.TaskItem{}, err
		}
		if owner != threadID {
			return domain.TaskItem{}, taskValidationf(taskScopeItem,
				"layer %s belongs to another thread", layerID)
		}
	}
	now := formatTime(time.Now().UTC())
	id := uuid.NewString()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskItem{}, fmt.Errorf("begin task item create: %w", err)
	}
	defer tx.Rollback()
	position, err := nextTaskPosition(ctx, tx, "task_items", "profile_id = ? AND thread_id = ?", profileID, threadID)
	if err != nil {
		return domain.TaskItem{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_items
		(id, thread_id, profile_id, title, notes, position, paper_id, closed_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, '', ?, NULL, '', ?, ?)`,
		id, threadID, profileID, title, position, now, now); err != nil {
		return domain.TaskItem{}, fmt.Errorf("create task item: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE task_threads SET archived = 0, restored_at = ?, updated_at = ?
		WHERE profile_id = ? AND id = ? AND archived = 1`, now, now, profileID, threadID); err != nil {
		return domain.TaskItem{}, fmt.Errorf("reopen task thread: %w", err)
	}
	if layerID != "" {
		// The first placement of a card starts at 0 within the card, and it is the
		// only one this call can make, so no sibling lookup is needed.
		if _, err := tx.ExecContext(ctx, `INSERT INTO task_assignments
			(id, item_id, layer_id, position, start_date, due_date, closed_at)
			VALUES (?, ?, ?, 0, '', '', '')`, uuid.NewString(), id, layerID); err != nil {
			return domain.TaskItem{}, fmt.Errorf("assign task item to layer: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskItem{}, fmt.Errorf("commit task item create: %w", err)
	}
	return GetTaskItem(ctx, db, profileID, id)
}

// UpdateTaskItem applies a partial card patch. paper_id is tri-state: the route says
// whether the field was mentioned at all, and a mention carrying an explicit null
// unlinks the card instead of leaving the old paper attached.
func UpdateTaskItem(ctx context.Context, db *sql.DB, profileID, id string, patch domain.TaskItemPatch) (domain.TaskItem, error) {
	if patch.Title != nil {
		trimmed := strings.TrimSpace(*patch.Title)
		if err := validateTaskRequired(taskScopeItem, "title", trimmed, taskTextLimit); err != nil {
			return domain.TaskItem{}, err
		}
		patch.Title = &trimmed
	}
	if patch.Notes != nil {
		if err := validateTaskText(taskScopeItem, "notes", *patch.Notes, taskLongTextLimit); err != nil {
			return domain.TaskItem{}, err
		}
	}
	if patch.Position != nil && *patch.Position < 0 {
		return domain.TaskItem{}, taskValidationf(taskScopeItem, "position must not be negative")
	}
	if patch.SetPaperID && patch.PaperID != nil {
		if err := requireResearchPaper(ctx, db, profileID, *patch.PaperID); err != nil {
			return domain.TaskItem{}, err
		}
	}
	if _, err := taskItemThreadID(ctx, db, profileID, id); err != nil {
		return domain.TaskItem{}, err
	}
	sets := []string{}
	args := []any{}
	if patch.Title != nil {
		sets = append(sets, "title = ?")
		args = append(args, *patch.Title)
	}
	if patch.Notes != nil {
		sets = append(sets, "notes = ?")
		args = append(args, *patch.Notes)
	}
	if patch.Position != nil {
		sets = append(sets, "position = ?")
		args = append(args, *patch.Position)
	}
	if patch.SetPaperID {
		sets = append(sets, "paper_id = ?")
		args = append(args, taskNullableString(patch.PaperID))
	}
	if len(sets) > 0 {
		sets = append(sets, "updated_at = ?")
		args = append(args, formatTime(time.Now().UTC()))
		args = append(args, profileID, id)
		if _, err := db.ExecContext(ctx,
			"UPDATE task_items SET "+joinComma(sets)+" WHERE profile_id = ? AND id = ?", args...); err != nil {
			return domain.TaskItem{}, fmt.Errorf("update task item: %w", err)
		}
	}
	return GetTaskItem(ctx, db, profileID, id)
}

// DeleteTaskItem drops a card and, through the cascade, its placements and their
// steps. Papers are untouched: the link is the card's, not the paper's.
func DeleteTaskItem(ctx context.Context, db *sql.DB, profileID, id string) error {
	return deleteWithRecovery(ctx, db, profileID, "task_items", id)
}

// ReorderTaskItems rewrites card order inside one thread to match orderedIDs, which
// is how a dragged card sticks. Ids of another thread or profile are ignored, so a
// stale drag list can never move somebody else's card.
func ReorderTaskItems(ctx context.Context, db *sql.DB, profileID, threadID string, orderedIDs []string) error {
	if len(orderedIDs) > taskReorderLimit {
		return taskValidationf(taskScopeItem, "reorder accepts at most %d item ids", taskReorderLimit)
	}
	if err := requireTaskThread(ctx, db, profileID, threadID); err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin task item reorder: %w", err)
	}
	defer tx.Rollback()
	now := formatTime(time.Now().UTC())
	for position, id := range orderedIDs {
		if _, err := tx.ExecContext(ctx,
			"UPDATE task_items SET position = ?, updated_at = ? WHERE profile_id = ? AND thread_id = ? AND id = ?",
			position, now, profileID, threadID, id); err != nil {
			return fmt.Errorf("reorder task item: %w", err)
		}
	}
	return tx.Commit()
}

// --- assignment writes ---

// CreateTaskAssignment places an existing card in an existing layer. A locked layer
// accepts the placement: the board lets the owner queue work for a layer that has
// not opened yet, so rejecting it would turn a status into a permission.
func CreateTaskAssignment(ctx context.Context, db *sql.DB, profileID, itemID, layerID, startDate, dueDate string) (domain.TaskAssignment, error) {
	if err := validateTaskDate(taskScopeAssignment, "start_date", startDate); err != nil {
		return domain.TaskAssignment{}, err
	}
	if err := validateTaskDate(taskScopeAssignment, "due_date", dueDate); err != nil {
		return domain.TaskAssignment{}, err
	}
	if err := validateTaskWindow(taskScopeAssignment, startDate, dueDate); err != nil {
		return domain.TaskAssignment{}, err
	}
	itemThread, err := taskItemThreadID(ctx, db, profileID, itemID)
	if err != nil {
		return domain.TaskAssignment{}, err
	}
	layerThread, err := taskLayerThreadID(ctx, db, profileID, layerID)
	if err != nil {
		return domain.TaskAssignment{}, err
	}
	if itemThread != layerThread {
		return domain.TaskAssignment{}, taskValidationf(taskScopeAssignment,
			"item and layer belong to different threads")
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskAssignment{}, fmt.Errorf("begin task assignment create: %w", err)
	}
	defer tx.Rollback()
	var taken bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS(SELECT 1 FROM task_assignments WHERE item_id = ? AND layer_id = ?)", itemID, layerID).
		Scan(&taken); err != nil {
		return domain.TaskAssignment{}, fmt.Errorf("check task assignment: %w", err)
	}
	if taken {
		return domain.TaskAssignment{}, ErrTaskAssignmentExists
	}
	position, err := nextTaskPosition(ctx, tx, "task_assignments", "item_id = ?", itemID)
	if err != nil {
		return domain.TaskAssignment{}, err
	}
	id := uuid.NewString()
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_assignments
		(id, item_id, layer_id, position, start_date, due_date, closed_at)
		VALUES (?, ?, ?, ?, ?, ?, '')`, id, itemID, layerID, position, startDate, dueDate); err != nil {
		return domain.TaskAssignment{}, fmt.Errorf("create task assignment: %w", err)
	}
	// A new placement has no steps, so it is not closed: the card it hangs on can
	// have gone from 已收口 back to open, and its stamp has to follow.
	if err := syncTaskClosedStamps(ctx, tx, "id = ?", []any{itemID}, formatTime(time.Now().UTC())); err != nil {
		return domain.TaskAssignment{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskAssignment{}, fmt.Errorf("commit task assignment create: %w", err)
	}
	return GetTaskAssignment(ctx, db, profileID, id)
}

// UpdateTaskAssignment applies a partial placement patch. The date window is
// re-checked across both ends even when the patch mentions one, because a card
// already due on 10/31 must not accept a start date of 11/02.
func UpdateTaskAssignment(ctx context.Context, db *sql.DB, profileID, id string, patch domain.TaskAssignmentPatch) (domain.TaskAssignment, error) {
	if patch.StartDate != nil {
		if err := validateTaskDate(taskScopeAssignment, "start_date", *patch.StartDate); err != nil {
			return domain.TaskAssignment{}, err
		}
	}
	if patch.DueDate != nil {
		if err := validateTaskDate(taskScopeAssignment, "due_date", *patch.DueDate); err != nil {
			return domain.TaskAssignment{}, err
		}
	}
	if patch.Position != nil && *patch.Position < 0 {
		return domain.TaskAssignment{}, taskValidationf(taskScopeAssignment, "position must not be negative")
	}
	var currentStart, currentDue string
	err := db.QueryRowContext(ctx, `SELECT a.start_date, a.due_date FROM task_assignments a
		JOIN task_items i ON i.id = a.item_id WHERE i.profile_id = ? AND a.id = ?`, profileID, id).
		Scan(&currentStart, &currentDue)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.TaskAssignment{}, ErrNotFound
	}
	if err != nil {
		return domain.TaskAssignment{}, fmt.Errorf("read task assignment: %w", err)
	}
	startDate, dueDate := currentStart, currentDue
	if patch.StartDate != nil {
		startDate = *patch.StartDate
	}
	if patch.DueDate != nil {
		dueDate = *patch.DueDate
	}
	if err := validateTaskWindow(taskScopeAssignment, startDate, dueDate); err != nil {
		return domain.TaskAssignment{}, err
	}
	sets := []string{}
	args := []any{}
	if patch.StartDate != nil {
		sets = append(sets, "start_date = ?")
		args = append(args, *patch.StartDate)
	}
	if patch.DueDate != nil {
		sets = append(sets, "due_date = ?")
		args = append(args, *patch.DueDate)
	}
	if patch.Position != nil {
		sets = append(sets, "position = ?")
		args = append(args, *patch.Position)
	}
	if len(sets) > 0 {
		// The profile scope was settled by the read above, which answers ErrNotFound
		// for a placement outside it; this statement only needs its own locator.
		args = append(args, id)
		if _, err := db.ExecContext(ctx,
			"UPDATE task_assignments SET "+joinComma(sets)+" WHERE id = ?", args...); err != nil {
			return domain.TaskAssignment{}, fmt.Errorf("update task assignment: %w", err)
		}
	}
	return GetTaskAssignment(ctx, db, profileID, id)
}

// DeleteTaskAssignment lifts one placement; the card stays on the board with its
// other placements untouched.
func DeleteTaskAssignment(ctx context.Context, db *sql.DB, profileID, id string) error {
	itemID, err := taskAssignmentItemID(ctx, db, profileID, id)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin task assignment delete: %w", err)
	}
	defer tx.Rollback()
	if err := archiveDeleted(ctx, tx, profileID, "task_assignments", id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM task_assignments WHERE id = ?", id); err != nil {
		return fmt.Errorf("delete task assignment: %w", err)
	}
	if err := syncTaskClosedStamps(ctx, tx, "id = ?", []any{itemID}, formatTime(time.Now().UTC())); err != nil {
		return err
	}
	return tx.Commit()
}

// CompleteTaskAssignment is the card-level 完成 button: it closes this placement's
// steps in one click so the board stops asking for a tick per checkbox. A placement
// with no steps has nothing to close and stays open rather than being stamped
// closed, because 本层已收口 means the checklist ran out, not the button.
func CompleteTaskAssignment(ctx context.Context, db *sql.DB, profileID, id string) (domain.TaskAssignment, error) {
	itemID, err := taskAssignmentItemID(ctx, db, profileID, id)
	if err != nil {
		return domain.TaskAssignment{}, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskAssignment{}, fmt.Errorf("begin task assignment complete: %w", err)
	}
	defer tx.Rollback()
	if err := tickTaskSteps(ctx, tx, "assignment_id = ?", id); err != nil {
		return domain.TaskAssignment{}, err
	}
	if err := syncTaskClosedStamps(ctx, tx, "id = ?", []any{itemID}, formatTime(time.Now().UTC())); err != nil {
		return domain.TaskAssignment{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskAssignment{}, fmt.Errorf("commit task assignment complete: %w", err)
	}
	return GetTaskAssignment(ctx, db, profileID, id)
}

// CloseTaskLayer is the layer-wide 完成 action: it closes every placement of one
// 层, which in turn opens the next layer through the chain the read side walks.
func CloseTaskLayer(ctx context.Context, db *sql.DB, profileID, layerID string) (domain.TaskLayer, error) {
	threadID, err := taskLayerThreadID(ctx, db, profileID, layerID)
	if err != nil {
		return domain.TaskLayer{}, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskLayer{}, fmt.Errorf("begin task layer close: %w", err)
	}
	defer tx.Rollback()
	if err := tickTaskSteps(ctx, tx,
		"assignment_id IN (SELECT id FROM task_assignments WHERE layer_id = ?)", layerID); err != nil {
		return domain.TaskLayer{}, err
	}
	// Only this layer's cards had a placement ticked, but the reconciliation is
	// cheap and covers a card that closed here while still sitting in another open
	// layer as well.
	if err := syncTaskClosedStamps(ctx, tx,
		"profile_id = ? AND id IN (SELECT item_id FROM task_assignments WHERE layer_id = ?)",
		[]any{profileID, layerID}, formatTime(time.Now().UTC())); err != nil {
		return domain.TaskLayer{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskLayer{}, fmt.Errorf("commit task layer close: %w", err)
	}
	return GetTaskThreadLayer(ctx, db, profileID, threadID, layerID)
}

// --- step writes ---

// CreateTaskStep appends a checkbox to one placement.
func CreateTaskStep(ctx context.Context, db *sql.DB, profileID, assignmentID, name string) (domain.TaskStep, error) {
	name = strings.TrimSpace(name)
	if err := validateTaskRequired(taskScopeStep, "name", name, taskTextLimit); err != nil {
		return domain.TaskStep{}, err
	}
	itemID, err := taskAssignmentItemID(ctx, db, profileID, assignmentID)
	if err != nil {
		return domain.TaskStep{}, err
	}
	now := formatTime(time.Now().UTC())
	id := uuid.NewString()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskStep{}, fmt.Errorf("begin task step create: %w", err)
	}
	defer tx.Rollback()
	position, err := nextTaskPosition(ctx, tx, "task_steps", "assignment_id = ?", assignmentID)
	if err != nil {
		return domain.TaskStep{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_steps
		(id, assignment_id, name, done, position, done_at, created_at, updated_at)
		VALUES (?, ?, ?, 0, ?, '', ?, ?)`, id, assignmentID, name, position, now, now); err != nil {
		return domain.TaskStep{}, fmt.Errorf("create task step: %w", err)
	}
	// Adding the first step is what makes a placement closable at all, and adding
	// an undone step to a closed one takes its 本层已收口 chip away.
	if err := syncTaskClosedStamps(ctx, tx, "id = ?", []any{itemID}, now); err != nil {
		return domain.TaskStep{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskStep{}, fmt.Errorf("commit task step create: %w", err)
	}
	return GetTaskStep(ctx, db, profileID, id)
}

// UpdateTaskStep applies a partial step patch. done_at is stamped when a step flips
// to done and cleared when it flips back, and a patch that repeats the value already
// stored leaves the original stamp alone rather than rewriting when it happened.
func UpdateTaskStep(ctx context.Context, db *sql.DB, profileID, id string, patch domain.TaskStepPatch) (domain.TaskStep, error) {
	if patch.Name != nil {
		trimmed := strings.TrimSpace(*patch.Name)
		if err := validateTaskRequired(taskScopeStep, "name", trimmed, taskTextLimit); err != nil {
			return domain.TaskStep{}, err
		}
		patch.Name = &trimmed
	}
	if patch.Position != nil && *patch.Position < 0 {
		return domain.TaskStep{}, taskValidationf(taskScopeStep, "position must not be negative")
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaskStep{}, fmt.Errorf("begin task step update: %w", err)
	}
	defer tx.Rollback()
	var currentDone int
	err = tx.QueryRowContext(ctx, `SELECT s.done FROM task_steps s
		JOIN task_assignments a ON a.id = s.assignment_id
		JOIN task_items i ON i.id = a.item_id
		WHERE i.profile_id = ? AND s.id = ?`, profileID, id).Scan(&currentDone)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.TaskStep{}, ErrNotFound
	}
	if err != nil {
		return domain.TaskStep{}, fmt.Errorf("read task step: %w", err)
	}
	assignmentID, err := taskStepAssignmentID(ctx, tx, profileID, id)
	if err != nil {
		return domain.TaskStep{}, err
	}
	itemID, err := taskAssignmentItemID(ctx, tx, profileID, assignmentID)
	if err != nil {
		return domain.TaskStep{}, err
	}
	now := formatTime(time.Now().UTC())
	sets := []string{}
	args := []any{}
	if patch.Name != nil {
		sets = append(sets, "name = ?")
		args = append(args, *patch.Name)
	}
	if patch.Position != nil {
		sets = append(sets, "position = ?")
		args = append(args, *patch.Position)
	}
	flipped := patch.Done != nil && *patch.Done != (currentDone != 0)
	if flipped {
		sets = append(sets, "done = ?", "done_at = ?")
		if *patch.Done {
			args = append(args, 1, now)
		} else {
			args = append(args, 0, "")
		}
	}
	if len(sets) > 0 {
		sets = append(sets, "updated_at = ?")
		args = append(args, now, id)
		if _, err := tx.ExecContext(ctx,
			"UPDATE task_steps SET "+joinComma(sets)+" WHERE id = ?", args...); err != nil {
			return domain.TaskStep{}, fmt.Errorf("update task step: %w", err)
		}
	}
	if flipped {
		// The tick is what the closed chip and the percentage are read from, so a
		// flip reconciles the placement's and the card's display stamps with it.
		if err := syncTaskClosedStamps(ctx, tx, "id = ?", []any{itemID}, now); err != nil {
			return domain.TaskStep{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.TaskStep{}, fmt.Errorf("commit task step update: %w", err)
	}
	return GetTaskStep(ctx, db, profileID, id)
}

// DeleteTaskStep drops one checkbox. This is the write that can close a placement by
// subtraction, since removing the only undone step leaves everything else done, so
// it reconciles the stamps like any other step change.
func DeleteTaskStep(ctx context.Context, db *sql.DB, profileID, id string) error {
	assignmentID, err := taskStepAssignmentID(ctx, db, profileID, id)
	if err != nil {
		return err
	}
	itemID, err := taskAssignmentItemID(ctx, db, profileID, assignmentID)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin task step delete: %w", err)
	}
	defer tx.Rollback()
	if err := archiveDeleted(ctx, tx, profileID, "task_steps", id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM task_steps WHERE id = ?", id); err != nil {
		return fmt.Errorf("delete task step: %w", err)
	}
	if err := syncTaskClosedStamps(ctx, tx, "id = ?", []any{itemID}, formatTime(time.Now().UTC())); err != nil {
		return err
	}
	return tx.Commit()
}
