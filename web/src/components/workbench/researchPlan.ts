import type { QuickTask, ResearchPaper, TaskThread } from "../../api/types"
import type { ResearchRecord } from "../../api/client"
import { parseDeadline } from "./utils"

function normalizedDeadline(raw: string) {
  const date = parseDeadline(raw)
  return date ? dateKey(date) : ""
}

export const labels: Record<string, string> = {
  research_papers: "论文",
  research_records: "档案",
  quick_tasks: "即时任务",
  task_threads: "任务主线",
  task_layers: "任务层",
  task_items: "长任务",
  task_assignments: "任务指派",
  task_steps: "任务步骤",
  entries: "文章",
  entry_annotations: "批注",
}

export function dateKey(date: Date, offset = 0) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset)
  return [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-")
}

export function collectTasks(quick: QuickTask[], threads: TaskThread[]) {
  const singles = quick.map((q) => ({
    kind: "quick" as const,
    id: q.id,
    title: q.title,
    paper: q.paper_id,
    notes: [q.notes, ...q.tags].join(" "),
    due: q.due_date,
    start: q.start_date,
    done: q.completed,
    closed: q.completed_at,
    locked: false,
  }))
  const long = threads
    .filter((t) => !t.archived)
    .flatMap((t) => {
      const unlocked = new Set(t.layers.filter((layer) => layer.unlocked).map((layer) => layer.id))
      return t.items.flatMap((item) => {
        const current =
          item.assignments.find((a) => !a.closed && unlocked.has(a.layer_id)) ??
          item.assignments.find((a) => !a.closed) ??
          item.assignments[0]
        if (!current) return []
        return [
          {
            kind: "assignment" as const,
            id: current.id,
            title: item.title,
            paper: item.paper_id,
            notes: [
              t.name,
              item.notes,
              ...item.assignments.flatMap((a) => a.steps.map((s) => s.name)),
            ].join(" "),
            due: current.due_date,
            start: current.start_date,
            done: item.closed,
            closed: item.closed_at,
            locked: item.status === "locked",
          },
        ]
      })
    })
  return [...singles, ...long]
}

export type PlanTask = ReturnType<typeof collectTasks>[number]

export function priorities(tasks: PlanTask[], papers: ResearchPaper[], now: Date) {
  const today = dateKey(now)
  const soon = dateKey(now, 6)
  const upcoming = (date: string) => date && date <= soon
  const available = tasks.filter(
    (t) => !t.done && !t.locked && (!t.start || t.start <= today || (t.due && t.due <= today)),
  )
  const taskRows = available.map((task) => ({
    title: task.title,
    due: task.due,
    task,
    paper: null,
    rank: upcoming(task.due) ? 0 : task.start === today ? 1 : 3,
  }))
  // Index the earliest scheduled occurrence of each open action. A
  // matching undated task suppresses a paper only when it too is undated.
  const dueByPaper = new Map<string, Map<string, string>>()
  for (const task of available) {
    if (task.paper == null) continue
    const actions = dueByPaper.get(task.paper) ?? new Map<string, string>()
    const title = task.title.trim()
    const previous = actions.get(title)
    if (!previous || (task.due && task.due < previous)) actions.set(title, task.due)
    dueByPaper.set(task.paper, actions)
  }
  const paperRows = papers
    .filter((p) => p.kind !== "published")
    .map((p) => ({ ...p, deadline: normalizedDeadline(p.deadline) }))
    .filter((p) => {
      const due = dueByPaper.get(p.id)?.get(p.next_action.trim())
      return due === undefined || (!!p.deadline && (!due || due > p.deadline))
    })
    .map((paper) => ({
      title: paper.title,
      due: paper.deadline,
      task: null,
      paper,
      rank: upcoming(paper.deadline)
        ? 0
        : !paper.next_action.trim() || paper.last_updated.slice(0, 10) <= dateKey(now, -7)
          ? 2
          : 4,
    }))
  return [...taskRows, ...paperRows]
    .sort((a, b) => a.rank - b.rank || (a.due || "9999").localeCompare(b.due || "9999"))
    .slice(0, 3)
}

export function weeklySummary(
  tasks: PlanTask[],
  papers: ResearchPaper[],
  records: ResearchRecord[],
  now: Date,
  zh: boolean,
) {
  const start = dateKey(now, -6),
    today = dateKey(now),
    end = dateKey(now, 6)
  const recent = (raw: string) => {
    if (!raw) return false
    const day = dateKey(new Date(raw))
    return day >= start && day <= today
  }
  const due = (date: string) => date && date <= end
  const active = papers
    .filter((p) => p.kind !== "published")
    .map((p) => ({ ...p, deadline: normalizedDeadline(p.deadline) }))
  const sections: [string, string[]][] = [
    [
      zh ? "完成任务" : "Tasks completed",
      tasks.filter((t) => t.done && recent(t.closed)).map((t) => t.title),
    ],
    [
      zh ? "更新论文" : "Papers updated",
      papers
        .filter((p) => recent(p.last_updated))
        .map((p) => [p.title, p.next_action].filter(Boolean).join(" · ")),
    ],
    [
      zh ? "新增档案与灵感" : "New records and ideas",
      records.filter((r) => recent(r.created_at)).map((r) => r.title),
    ],
    [
      zh ? "已逾期及未来七天截止（含今天）" : "Overdue or due within seven days including today",
      [
        ...active.filter((p) => due(p.deadline)).map((p) => p.deadline + "  " + p.title),
        ...tasks.filter((t) => !t.done && due(t.due)).map((t) => t.due + "  " + t.title),
      ].sort(),
    ],
  ]
  return [
    (zh ? "科研周报" : "Research report") + "  " + start + " — " + today,
    ...sections.map(([label, rows]) =>
      [label + " (" + rows.length + ")", ...rows.map((row) => "· " + row)].join("\n"),
    ),
  ].join("\n\n")
}

export type RecordKind = ResearchRecord["kind"]
export function recordNames(zh: boolean): Record<RecordKind, string> {
  return zh
    ? {
        source: "文献",
        idea: "灵感",
        version: "稿件版本",
        submission: "投稿节点",
        review: "审稿意见",
      }
    : {
        source: "Source",
        idea: "Idea",
        version: "Version",
        submission: "Submission",
        review: "Review",
      }
}
