import type { ListResponse, TaskThread, TaskAssignment, TaskItem, TaskStep } from "../../api/types"
import type { GanttWindow } from "./ganttUtils"

export type TaskTree = ListResponse<TaskThread>
export interface TaskActions {
  addThread: () => void
  renameThread: (threadID: string, name: string) => void
  archiveThread: (threadID: string, archived: boolean) => void
  deleteThread: (threadID: string) => void
  addLayer: (threadID: string) => void
  renameLayer: (layerID: string, name: string) => void
  closeLayer: (layerID: string) => void
  forceUnlock: (layerID: string, forced: boolean) => void
  deleteLayer: (layerID: string) => void
  addItem: (threadID: string, layerID?: string) => void
  renameItem: (itemID: string, title: string) => void
  saveNotes: (itemID: string, notes: string) => void
  linkPaper: (itemID: string, paperID: string | null) => void
  deleteItem: (itemID: string) => void
  moveItem: (thread: ThreadView, itemID: string, delta: number) => void
  addToLayer: (itemID: string, layerID: string) => void
  removeFromLayer: (assignment: TaskAssignment) => void
  setDates: (assignmentID: string, patch: { start_date?: string; due_date?: string }) => void
  complete: (assignment: TaskAssignment) => void
  toggleExpand: (assignmentID: string) => void
  expanded: (assignmentID: string) => boolean
  addStep: (assignmentID: string, name: string) => void
  renameStep: (stepID: string, name: string) => void
  toggleStep: (assignmentID: string, step: TaskStep) => void
  deleteStep: (stepID: string) => void
}

/** 看板共享论文标题、编辑动作和甘特图窗口。菜单状态由当前卡片管理。 */
export interface CardContext {
  paperTitles: Map<string, string>
  actions: TaskActions
  addingStep: string | null
  onAddingStep: (assignmentID: string | null) => void
  gantt: GanttWindow
}

export function byPosition(left: { position: number }, right: { position: number }) {
  return left.position - right.position
}

type LayerCard = { item: TaskItem; assignment: TaskAssignment }
export type ThreadView = ReturnType<typeof indexThread>

// A task can have one card in each of several layers. Group its assignments
// once. A stable sort preserves item order for ties within a layer.
export function indexThread(thread: TaskThread) {
  const items = [...thread.items].sort(byPosition)
  const layers = [...thread.layers].sort(byPosition)
  const cardsByLayer = new Map<string, LayerCard[]>()
  for (const item of items) {
    for (const assignment of item.assignments) {
      const cards = cardsByLayer.get(assignment.layer_id)
      const card = { item, assignment }
      if (cards) cards.push(card)
      else cardsByLayer.set(assignment.layer_id, [card])
    }
  }
  for (const cards of cardsByLayer.values()) {
    cards.sort((a, b) => byPosition(a.assignment, b.assignment))
  }
  return { ...thread, layers, items, cardsByLayer }
}

// Each step belongs to one assignment. Stop as soon as its branch changes,
// sharing every unaffected array and object with the previous query result.
function updateFirst<T>(rows: T[], edit: (row: T) => T): T[] {
  for (const [index, row] of rows.entries()) {
    const next = edit(row)
    if (next === row) continue
    const result = rows.slice()
    result[index] = next
    return result
  }
  return rows
}

export function patchStep(
  tree: TaskTree,
  vars: { assignmentID: string; stepID: string; done: boolean },
): TaskTree {
  const updateAssignment = (assignment: TaskAssignment) => {
    if (assignment.id !== vars.assignmentID) return assignment
    const steps = updateFirst(assignment.steps, (step) =>
      step.id === vars.stepID && step.done !== vars.done ? { ...step, done: vars.done } : step,
    )
    return steps === assignment.steps ? assignment : { ...assignment, steps }
  }
  const updateItem = (item: TaskItem) => {
    const assignments = updateFirst(item.assignments, updateAssignment)
    return assignments === item.assignments ? item : { ...item, assignments }
  }
  const items = updateFirst(tree.items, (thread) => {
    const items = updateFirst(thread.items, updateItem)
    return items === thread.items ? thread : { ...thread, items }
  })
  return items === tree.items ? tree : { ...tree, items }
}
