import type { QuickTask } from "../../api/types"
import { daysUntil, parseDeadline } from "./utils"

export type QuickTaskGroup = "overdue" | "today" | "next7" | "later" | "unscheduled"
const groups: QuickTaskGroup[] = ["overdue", "today", "next7", "later", "unscheduled"]

function byDeadline(due: Date | null, now: Date): QuickTaskGroup {
  if (!due) return "unscheduled"
  const days = daysUntil(due, now)
  if (days < 0) return "overdue"
  if (days === 0) return "today"
  if (days <= 7) return "next7"
  return "later"
}

type RankedTask = { task: QuickTask; due: number; start: number }

// Parse each date once instead of inside every filter and sort comparison.
// Empty or invalid dates sort after real dates. Preserve completion order.
export function groupQuickTasks(tasks: QuickTask[], now: Date) {
  const buckets: Record<QuickTaskGroup, RankedTask[]> = {
    overdue: [],
    today: [],
    next7: [],
    later: [],
    unscheduled: [],
  }
  const completed: QuickTask[] = []
  let datedCount = 0
  for (const task of tasks) {
    if (task.start_date || task.due_date) datedCount++
    if (task.completed) {
      completed.push(task)
      continue
    }
    const due = parseDeadline(task.due_date)
    buckets[byDeadline(due, now)].push({
      task,
      due: due?.getTime() ?? Number.MAX_SAFE_INTEGER,
      start: parseDeadline(task.start_date)?.getTime() ?? Number.MAX_SAFE_INTEGER,
    })
  }
  const groupedOpen = groups
    .filter((key) => buckets[key].length)
    .map((key) => ({
      key,
      tasks: buckets[key]
        .sort((a, b) => a.due - b.due || a.start - b.start || a.task.position - b.task.position)
        .map((row) => row.task),
    }))
  return {
    groupedOpen,
    completed,
    openCount: tasks.length - completed.length,
    datedCount,
    overdueCount: buckets.overdue.length,
  }
}
