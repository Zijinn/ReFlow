package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/Zijinn/ReFlow/internal/domain"
)

// --- read side ---

// loadTaskBoard reads the profile's board once and assembles the threads named by
// threadIDs (all of them when threadIDs is empty). The whole-board path scopes
// child queries by profile_id rather than by an id list: this is a personal tool
// holding tens of rows that the client fetches in one document, so a flat read
// per level beats an IN-list per thread. Single-thread reads (item/layer writes)
// pass their one id so they do not pay for the rest of the board.
func loadTaskBoard(ctx context.Context, db *sql.DB, profileID string, threadIDs []string) ([]domain.TaskThread, error) {
	threads, err := queryTaskThreads(ctx, db, profileID, threadIDs)
	if err != nil {
		return nil, err
	}
	if len(threads) == 0 {
		return []domain.TaskThread{}, nil
	}
	layersByThread, err := queryTaskLayers(ctx, db, profileID, threadIDs)
	if err != nil {
		return nil, err
	}
	itemsByThread, err := queryTaskItems(ctx, db, profileID, threadIDs)
	if err != nil {
		return nil, err
	}
	assignmentsByItem, err := queryTaskAssignments(ctx, db, profileID, threadIDs)
	if err != nil {
		return nil, err
	}
	stepsByAssignment, err := queryTaskSteps(ctx, db, profileID, threadIDs)
	if err != nil {
		return nil, err
	}
	result := make([]domain.TaskThread, 0, len(threads))
	for _, thread := range threads {
		result = append(result, assembleTaskThread(thread,
			layersByThread[thread.ID], itemsByThread[thread.ID], assignmentsByItem, stepsByAssignment))
	}
	return result, nil
}

func queryTaskThreads(ctx context.Context, db *sql.DB, profileID string, threadIDs []string) ([]domain.TaskThread, error) {
	query := `SELECT id, name, position, archived, map_markdown FROM task_threads WHERE profile_id = ?`
	args := []any{profileID}
	if len(threadIDs) > 0 {
		query += ` AND id IN (` + sqlPlaceholders(len(threadIDs)) + `)`
		for _, id := range threadIDs {
			args = append(args, id)
		}
	}
	// created_at breaks a position tie so a board seeded by two writes in the same
	// instant still reads in the order it was built rather than an arbitrary one.
	rows, err := db.QueryContext(ctx, query+" ORDER BY position, created_at", args...)
	if err != nil {
		return nil, fmt.Errorf("list task threads: %w", err)
	}
	defer rows.Close()
	threads := make([]domain.TaskThread, 0)
	for rows.Next() {
		var (
			thread   domain.TaskThread
			archived int
		)
		if err := rows.Scan(&thread.ID, &thread.Name, &thread.Position, &archived, &thread.MapMarkdown); err != nil {
			return nil, fmt.Errorf("scan task thread: %w", err)
		}
		thread.Archived = archived != 0
		threads = append(threads, thread)
	}
	return threads, rows.Err()
}

func queryTaskLayers(ctx context.Context, db *sql.DB, profileID string, threadIDs []string) (map[string][]domain.TaskLayer, error) {
	query := `SELECT id, thread_id, name, position, forced_unlock
		FROM task_layers WHERE profile_id = ?`
	args := []any{profileID}
	if len(threadIDs) > 0 {
		query += ` AND thread_id IN (` + sqlPlaceholders(len(threadIDs)) + `)`
		for _, id := range threadIDs {
			args = append(args, id)
		}
	}
	rows, err := db.QueryContext(ctx, query+` ORDER BY position, created_at`, args...)
	if err != nil {
		return nil, fmt.Errorf("list task layers: %w", err)
	}
	defer rows.Close()
	byThread := make(map[string][]domain.TaskLayer)
	for rows.Next() {
		var (
			layer        domain.TaskLayer
			threadID     string
			forcedUnlock int
		)
		if err := rows.Scan(&layer.ID, &threadID, &layer.Name, &layer.Position, &forcedUnlock); err != nil {
			return nil, fmt.Errorf("scan task layer: %w", err)
		}
		layer.ForcedUnlock = forcedUnlock != 0
		byThread[threadID] = append(byThread[threadID], layer)
	}
	return byThread, rows.Err()
}

func queryTaskItems(ctx context.Context, db *sql.DB, profileID string, threadIDs []string) (map[string][]domain.TaskItem, error) {
	query := `SELECT id, thread_id, title, notes, position, paper_id, closed_at
		FROM task_items WHERE profile_id = ?`
	args := []any{profileID}
	if len(threadIDs) > 0 {
		query += ` AND thread_id IN (` + sqlPlaceholders(len(threadIDs)) + `)`
		for _, id := range threadIDs {
			args = append(args, id)
		}
	}
	rows, err := db.QueryContext(ctx, query+` ORDER BY position, created_at`, args...)
	if err != nil {
		return nil, fmt.Errorf("list task items: %w", err)
	}
	defer rows.Close()
	byThread := make(map[string][]domain.TaskItem)
	for rows.Next() {
		var (
			item     domain.TaskItem
			threadID string
			paperID  sql.NullString
		)
		if err := rows.Scan(&item.ID, &threadID, &item.Title, &item.Notes,
			&item.Position, &paperID, &item.ClosedAt); err != nil {
			return nil, fmt.Errorf("scan task item: %w", err)
		}
		if paperID.Valid {
			value := paperID.String
			item.PaperID = &value
		}
		// A card with no placements answers an empty list, never null, so the
		// client renders "跨 0 层" nothing rather than defending against nil.
		item.Assignments = make([]domain.TaskAssignment, 0)
		byThread[threadID] = append(byThread[threadID], item)
	}
	return byThread, rows.Err()
}

func queryTaskAssignments(ctx context.Context, db *sql.DB, profileID string, threadIDs []string) (map[string][]domain.TaskAssignment, error) {
	// The join to task_layers is what lets a placement come back already carrying
	// its layer's position: a card sitting in 第二层 and 第三层 has to list those
	// placements in the order the board shows the layers, not in insertion order.
	query := `SELECT a.item_id, a.id, a.layer_id, a.position, l.position,
			a.start_date, a.due_date, a.closed_at
		FROM task_assignments a
		JOIN task_items i ON i.id = a.item_id
		JOIN task_layers l ON l.id = a.layer_id
		WHERE i.profile_id = ?`
	args := []any{profileID}
	if len(threadIDs) > 0 {
		query += ` AND i.thread_id IN (` + sqlPlaceholders(len(threadIDs)) + `)`
		for _, id := range threadIDs {
			args = append(args, id)
		}
	}
	rows, err := db.QueryContext(ctx, query+` ORDER BY l.position, a.position, a.id`, args...)
	if err != nil {
		return nil, fmt.Errorf("list task assignments: %w", err)
	}
	defer rows.Close()
	byItem := make(map[string][]domain.TaskAssignment)
	for rows.Next() {
		var (
			itemID     string
			assignment domain.TaskAssignment
		)
		if err := rows.Scan(&itemID, &assignment.ID, &assignment.LayerID, &assignment.Position,
			&assignment.LayerPosition, &assignment.StartDate, &assignment.DueDate, &assignment.ClosedAt); err != nil {
			return nil, fmt.Errorf("scan task assignment: %w", err)
		}
		assignment.Steps = make([]domain.TaskStep, 0)
		byItem[itemID] = append(byItem[itemID], assignment)
	}
	return byItem, rows.Err()
}

func queryTaskSteps(ctx context.Context, db *sql.DB, profileID string, threadIDs []string) (map[string][]domain.TaskStep, error) {
	// Steps join through two levels to reach the profile: the schema keeps them on
	// the placement they belong to, so a step inherits its scope instead of
	// carrying a third copy of the profile id.
	query := `SELECT s.assignment_id, s.id, s.name, s.done, s.position, s.done_at
		FROM task_steps s
		JOIN task_assignments a ON a.id = s.assignment_id
		JOIN task_items i ON i.id = a.item_id
		WHERE i.profile_id = ?`
	args := []any{profileID}
	if len(threadIDs) > 0 {
		query += ` AND i.thread_id IN (` + sqlPlaceholders(len(threadIDs)) + `)`
		for _, id := range threadIDs {
			args = append(args, id)
		}
	}
	rows, err := db.QueryContext(ctx, query+` ORDER BY s.position, s.id`, args...)
	if err != nil {
		return nil, fmt.Errorf("list task steps: %w", err)
	}
	defer rows.Close()
	byAssignment := make(map[string][]domain.TaskStep)
	for rows.Next() {
		var (
			assignmentID string
			step         domain.TaskStep
			done         int
		)
		if err := rows.Scan(&assignmentID, &step.ID, &step.Name, &done, &step.Position, &step.DoneAt); err != nil {
			return nil, fmt.Errorf("scan task step: %w", err)
		}
		step.Done = done != 0
		byAssignment[assignmentID] = append(byAssignment[assignmentID], step)
	}
	return byAssignment, rows.Err()
}

// assembleTaskThread fills every derived field of one 主线: the layer unlock chain,
// the per-layer tallies, each card's status and progress, and the thread stats.
// None of it is stored, so the same rules recompute from the step rows on every
// read and a board can never disagree with its own checklist.
func assembleTaskThread(thread domain.TaskThread, layers []domain.TaskLayer, items []domain.TaskItem,
	assignmentsByItem map[string][]domain.TaskAssignment, stepsByAssignment map[string][]domain.TaskStep,
) domain.TaskThread {
	thread.Layers = make([]domain.TaskLayer, 0, len(layers))
	thread.Items = make([]domain.TaskItem, 0, len(items))

	// Derive closure and tally every placement in a single traversal.
	type tally struct{ total, closed int }
	counts := make(map[string]tally, len(layers))
	for i, item := range items {
		item = attachTaskSteps(item, assignmentsByItem[item.ID], stepsByAssignment)
		for _, a := range item.Assignments {
			n := counts[a.LayerID]
			n.total++
			thread.Stats.Slots++
			if a.Closed {
				n.closed++
				thread.Stats.SlotsClosed++
			}
			counts[a.LayerID] = n
		}
		items[i] = item
	}

	unlocked := make(map[string]bool, len(layers))
	for index, layer := range layers {
		layer.ItemCount = counts[layer.ID].total
		layer.ClosedCount = counts[layer.ID].closed
		switch {
		case layer.ForcedUnlock:
			// The escape hatch wins without rewriting history: the owner opens a
			// layer whose predecessor is legitimately stuck.
			layer.Unlocked = true
		case index == 0:
			layer.Unlocked = true
		default:
			previous := layers[index-1]
			layer.Unlocked = counts[previous.ID].closed == counts[previous.ID].total
		}
		unlocked[layer.ID] = layer.Unlocked
		thread.Layers = append(thread.Layers, layer)
	}

	// Finally derive each card's status, tested in the contract's fixed order, so a card
	// that is both overdue and parked in a locked layer reports locked.
	// Due dates are calendar days in the user's local timezone; using UTC here
	// makes the server call an item active until 08:00 in UTC+8 while the
	// calendar already paints it overdue.
	today := time.Now().Format(taskDateLayout)
	for _, item := range items {
		item.Status = deriveTaskItemStatus(item, unlocked, today)
		thread.Stats.Total++
		switch item.Status {
		case domain.TaskStatusActive:
			thread.Stats.Active++
		case domain.TaskStatusLocked:
			thread.Stats.Locked++
		case domain.TaskStatusUnstarted:
			thread.Stats.Unstarted++
		case domain.TaskStatusOverdue:
			thread.Stats.Overdue++
		case domain.TaskStatusClosed:
			thread.Stats.Closed++
		}
		thread.Items = append(thread.Items, item)
	}
	return thread
}

// deriveTaskItemStatus applies the status precedence: closed, then locked, then
// overdue, then unstarted, with active as everything else.
func deriveTaskItemStatus(item domain.TaskItem, unlocked map[string]bool, today string) string {
	if item.Closed {
		return domain.TaskStatusClosed
	}
	anyUnlocked := false
	stepsInUnlocked := 0
	for _, assignment := range item.Assignments {
		if unlocked[assignment.LayerID] {
			anyUnlocked = true
			stepsInUnlocked += len(assignment.Steps)
		}
	}
	// Locked needs a placement to be locked in: a brand-new card nobody has dropped
	// on a layer yet is unstarted below, not locked.
	if len(item.Assignments) > 0 && !anyUnlocked {
		return domain.TaskStatusLocked
	}
	// Overdue is judged across every placement, locked ones included: a date the
	// owner typed does not stop being late because the layer holding it is shut.
	for _, assignment := range item.Assignments {
		if assignment.DueDate != "" && assignment.DueDate < today {
			return domain.TaskStatusOverdue
		}
	}
	if stepsInUnlocked == 0 {
		return domain.TaskStatusUnstarted
	}
	return domain.TaskStatusActive
}

func taskStepsClosed(steps []domain.TaskStep) bool {
	if len(steps) == 0 {
		return false
	}
	for _, step := range steps {
		if !step.Done {
			return false
		}
	}
	return true
}

// taskProgress rounds the done/total percentage of an item's whole checklist. The
// 2/2 plus 0/3 card is 40 on both of its cells, not 100 and 0, because the board
// tracks one task and the split numbers would read as two.
func taskProgress(done, total int) int {
	if total == 0 {
		return 0
	}
	return int(math.Round(float64(done) / float64(total) * 100))
}

// ListTaskThreads returns the whole 长任务 board in one document.
func ListTaskThreads(ctx context.Context, db *sql.DB, profileID string) ([]domain.TaskThread, error) {
	return loadTaskBoard(ctx, db, profileID, nil)
}

// GetTaskThread returns one thread with its full tree.
func GetTaskThread(ctx context.Context, db *sql.DB, profileID, id string) (domain.TaskThread, error) {
	if err := requireTaskThread(ctx, db, profileID, id); err != nil {
		return domain.TaskThread{}, err
	}
	threads, err := loadTaskBoard(ctx, db, profileID, []string{id})
	if err != nil {
		return domain.TaskThread{}, err
	}
	if len(threads) == 0 {
		return domain.TaskThread{}, ErrNotFound
	}
	return threads[0], nil
}

// GetTaskLayer returns one layer with its unlock state and tallies.
func GetTaskLayer(ctx context.Context, db *sql.DB, profileID, id string) (domain.TaskLayer, error) {
	threadID, err := taskLayerThreadID(ctx, db, profileID, id)
	if err != nil {
		return domain.TaskLayer{}, err
	}
	return GetTaskThreadLayer(ctx, db, profileID, threadID, id)
}

// GetTaskThreadLayer returns one layer out of a thread the caller already resolved,
// which is how the write paths answer without locating the owner twice.
func GetTaskThreadLayer(ctx context.Context, db *sql.DB, profileID, threadID, layerID string) (domain.TaskLayer, error) {
	thread, err := GetTaskThread(ctx, db, profileID, threadID)
	if err != nil {
		return domain.TaskLayer{}, err
	}
	for _, layer := range thread.Layers {
		if layer.ID == layerID {
			return layer, nil
		}
	}
	return domain.TaskLayer{}, ErrNotFound
}

// GetTaskItem returns one card with its placements, steps and status.
func GetTaskItem(ctx context.Context, db *sql.DB, profileID, id string) (domain.TaskItem, error) {
	threadID, err := taskItemThreadID(ctx, db, profileID, id)
	if err != nil {
		return domain.TaskItem{}, err
	}
	thread, err := GetTaskThread(ctx, db, profileID, threadID)
	if err != nil {
		return domain.TaskItem{}, err
	}
	for _, item := range thread.Items {
		if item.ID == id {
			return item, nil
		}
	}
	return domain.TaskItem{}, ErrNotFound
}

// GetTaskAssignment returns one placement with its steps.
func GetTaskAssignment(ctx context.Context, db *sql.DB, profileID, id string) (domain.TaskAssignment, error) {
	threadID, err := taskAssignmentThreadID(ctx, db, profileID, id)
	if err != nil {
		return domain.TaskAssignment{}, err
	}
	thread, err := GetTaskThread(ctx, db, profileID, threadID)
	if err != nil {
		return domain.TaskAssignment{}, err
	}
	for _, item := range thread.Items {
		for _, assignment := range item.Assignments {
			if assignment.ID == id {
				return assignment, nil
			}
		}
	}
	return domain.TaskAssignment{}, ErrNotFound
}

// GetTaskStep returns one step. A step has no derived field, but it is still read
// through its placement and card, because the step row carries no profile column of
// its own and that join is what makes a step id from another board answer 404
// instead of leaking someone else's checklist.
func GetTaskStep(ctx context.Context, db *sql.DB, profileID, id string) (domain.TaskStep, error) {
	var (
		step domain.TaskStep
		done int
	)
	err := db.QueryRowContext(ctx, `SELECT s.id, s.name, s.done, s.position, s.done_at
		FROM task_steps s
		JOIN task_assignments a ON a.id = s.assignment_id
		JOIN task_items i ON i.id = a.item_id
		WHERE i.profile_id = ? AND s.id = ?`, profileID, id).
		Scan(&step.ID, &step.Name, &done, &step.Position, &step.DoneAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.TaskStep{}, ErrNotFound
	}
	if err != nil {
		return domain.TaskStep{}, fmt.Errorf("get task step: %w", err)
	}
	step.Done = done != 0
	return step, nil
}

func attachTaskSteps(item domain.TaskItem, placements []domain.TaskAssignment, stepsByAssignment map[string][]domain.TaskStep) domain.TaskItem {
	item.Assignments = make([]domain.TaskAssignment, 0, len(placements))
	item.LayerCount = len(placements)
	item.Closed = len(placements) > 0
	for _, a := range placements {
		a.Steps = stepsByAssignment[a.ID]
		if a.Steps == nil {
			a.Steps = []domain.TaskStep{}
		}
		a.Closed = taskStepsClosed(a.Steps)
		item.Closed = item.Closed && a.Closed
		item.Stats.TotalSteps += len(a.Steps)
		for _, step := range a.Steps {
			if step.Done {
				item.Stats.DoneSteps++
			}
		}
		item.Assignments = append(item.Assignments, a)
	}
	sort.SliceStable(item.Assignments, func(i, j int) bool {
		left, right := item.Assignments[i], item.Assignments[j]
		if left.LayerPosition != right.LayerPosition {
			return left.LayerPosition < right.LayerPosition
		}
		return left.Position < right.Position
	})
	item.Progress = taskProgress(item.Stats.DoneSteps, item.Stats.TotalSteps)
	return item
}
