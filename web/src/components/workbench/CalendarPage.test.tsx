import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { QuickTask, ResearchPaper, TaskThread } from "../../api/types"
import { useReaderStore } from "../../store/reader"
import { CalendarPage } from "./CalendarPage"
import { formatDeadline } from "./utils"

// Pinned so the grid window (which spans the neighbouring months) always
// contains every offset used below.
const TODAY = new Date(2026, 2, 15, 12)

beforeEach(() => {
  useReaderStore.setState({ locale: "en-US" })
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
  vi.setSystemTime(TODAY)
})

function dayOffset(days: number): string {
  const date = new Date(TODAY)
  date.setDate(date.getDate() + days)
  return formatDeadline(date)
}

function paper(overrides: Partial<ResearchPaper> = {}): ResearchPaper {
  return {
    id: "s-1",
    kind: "submitted",
    position: 0,
    title: "Submitted Paper",
    authors: ["Li Si"],
    keywords: [],
    file_path: "",
    next_action: "",
    notes: "",
    research_area: "",
    status: "under_review",
    tag_ids: [],
    target_journal: "",
    stages: [],
    current_journal: "Journal of Development Economics",
    submission_date: "2026-08-01",
    manuscript_id: "",
    submission_count: 1,
    target_level: "",
    editor: "",
    deadline: "",
    history: [],
    abstract: "",
    journal: "",
    language: "",
    year: "",
    volume: "",
    issue: "",
    pages: "",
    doi: "",
    citations: null,
    citation_source: "",
    citation_updated_at: "",
    last_updated: "",
    created_at: "",
    updated_at: "",
    ...overrides,
  }
}

function quickTask(overrides: Partial<QuickTask> = {}): QuickTask {
  return {
    id: "q-1",
    title: "Quick task",
    notes: "",
    tags: [],
    start_date: "",
    due_date: "",
    paper_id: null,
    completed_at: "",
    completed: false,
    position: 0,
    ...overrides,
  }
}

function taskThread(
  start: string,
  due: string,
  overrides: { id?: string; title?: string; closed?: boolean; archived?: boolean } = {},
): TaskThread {
  const suffix = overrides.id ?? "open"
  return {
    id: `thread-${suffix}`,
    name: "Thread",
    position: 0,
    archived: overrides.archived ?? false,
    map_markdown: "",
    layers: [
      {
        id: "layer-1",
        name: "Layer one",
        position: 0,
        unlocked: true,
        forced_unlock: false,
        item_count: 1,
        closed_count: 0,
      },
    ],
    items: [
      {
        id: `item-${suffix}`,
        title: overrides.title ?? "Long task",
        notes: "",
        position: 0,
        paper_id: null,
        closed_at: "",
        closed: false,
        layer_count: 1,
        progress: 0,
        status: "active",
        stats: { total_steps: 0, done_steps: 0 },
        assignments: [
          {
            id: `assignment-${suffix}`,
            layer_id: "layer-1",
            layer_position: 0,
            position: 0,
            start_date: start,
            due_date: due,
            closed: overrides.closed ?? false,
            closed_at: "",
            steps: [],
          },
        ],
      },
    ],
    stats: { active: 1, locked: 0, unstarted: 0, overdue: 0, closed: 0, total: 1, slots: 1, slots_closed: 0 },
  }
}

describe("CalendarPage", () => {
  it("draws open task ranges, hides completed tasks, and keeps undated tasks below", () => {
    const onSelectTask = vi.fn()
    render(
      <CalendarPage
        papers={[]}
        onSelectPaper={vi.fn()}
        quickTasks={[
          quickTask({
            id: "q-open",
            title: "Open range",
            start_date: dayOffset(1),
            due_date: dayOffset(3),
          }),
          quickTask({
            id: "q-done",
            title: "Done range",
            start_date: dayOffset(1),
            due_date: dayOffset(3),
            completed: true,
          }),
          quickTask({ id: "q-loose", title: "Unscheduled quick" }),
        ]}
        taskThreads={[
          taskThread(dayOffset(-1), dayOffset(2), { id: "open", title: "Long range" }),
          taskThread(dayOffset(1), dayOffset(2), {
            id: "closed",
            title: "Closed range",
            closed: true,
          }),
          taskThread("", "", { id: "loose", title: "Unscheduled long" }),
        ]}
        onSelectTask={onSelectTask}
      />,
    )

    // One quick bar plus two week segments for the long range.
    expect(document.querySelectorAll(".wb-cal-task-bar")).toHaveLength(3)
    expect(document.querySelector(".wb-cal-task-bar--continues-left")).not.toBeNull()
    expect(document.querySelector(".wb-cal-task-bar--continues-right")).not.toBeNull()
    expect(screen.queryByText("Done range")).not.toBeInTheDocument()
    expect(screen.queryByText("Closed range")).not.toBeInTheDocument()

    const unscheduled = screen.getByRole("region", { name: "Unscheduled tasks" })
    expect(within(unscheduled).getByText("Unscheduled quick")).toBeInTheDocument()
    expect(within(unscheduled).getByText("Unscheduled long")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: /Open range/ }))
    expect(onSelectTask).toHaveBeenCalledWith("quick", "q-open")
  })

  it("places each submitted deadline on its day with an urgency tint", () => {
    render(
      <CalendarPage
        papers={[
          paper({ id: "s-over", title: "Overdue", deadline: dayOffset(-2) }),
          paper({ id: "s-today", title: "Due now", deadline: dayOffset(0) }),
          paper({ id: "s-soon", title: "Soon", deadline: dayOffset(3) }),
          paper({ id: "s-far", title: "Later", deadline: dayOffset(15) }),
        ]}
        onSelectPaper={vi.fn()}
      />,
    )
    expect(document.querySelectorAll(".wb-cal-cell")).toHaveLength(42)
    expect(document.querySelectorAll(".wb-cal-event")).toHaveLength(4)
    expect(document.querySelector(".wb-cal-event--overdue")).not.toBeNull()
    expect(document.querySelector(".wb-cal-event--today")).not.toBeNull()
    expect(document.querySelector(".wb-cal-event--soon")).not.toBeNull()
    // The countdown lives in the chip's tooltip, the colour carries the urgency.
    expect(document.querySelector(".wb-cal-event--overdue")?.getAttribute("title")).toContain(
      "2 d overdue",
    )
    const month = screen.getByRole("group", { name: "March 2026" })
    expect(within(month).getByText("Due now")).toBeInTheDocument()
    // A deadline further out than a week carries no urgency tint.
    expect(screen.getByText("Later").parentElement?.className).toBe("wb-cal-event")
  })

  it("refreshes the highlight and deadline at local midnight without changing the month", () => {
    vi.setSystemTime(new Date(2026, 2, 31, 23, 59, 59))
    render(<CalendarPage papers={[paper({ deadline: "2026-04-01" })]} onSelectPaper={vi.fn()} />)
    const grid = screen.getByRole("group", { name: "March 2026" })
    const chip = within(grid).getByRole("button", { name: /Submitted Paper/ })
    expect(chip).toHaveClass("wb-cal-event--soon")
    expect(chip.title).toContain("1 d left")

    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.getByRole("heading", { name: "March 2026" })).toBeInTheDocument()
    expect(chip.closest(".wb-cal-cell")).toHaveClass("wb-cal-cell--today")
    expect(chip).toHaveClass("wb-cal-event--today")
    expect(chip.title).toContain("Due today")

    act(() => { vi.advanceTimersByTime(86_400_000) })
    expect(chip).toHaveClass("wb-cal-event--overdue")
    expect(chip.title).toContain("1 d overdue")
  })

  it.each(["focus", "visibilitychange"])("catches up on %s and preserves the browsed month", (event) => {
    const { unmount } = render(
      <CalendarPage papers={[paper({ deadline: "2026-03-31" })]} onSelectPaper={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Next month" }))
    const target = event === "focus" ? window : document
    vi.setSystemTime(new Date(2026, 2, 31, 23, 59, 59))
    fireEvent(target, new Event(event))
    const grid = screen.getByRole("group", { name: "April 2026" })
    const chip = within(grid).getByRole("button", { name: /Submitted Paper/ })
    expect(chip.closest(".wb-cal-cell")).toHaveClass("wb-cal-cell--today")
    expect(chip.title).toContain("Due today")

    act(() => { vi.advanceTimersByTime(1000) })
    expect(chip.title).toContain("1 d overdue")
    unmount()
    fireEvent(target, new Event(event))
    expect(vi.getTimerCount()).toBe(0)
  })

  it("hides archived threads and normalises reversed ranges", () => {
    render(
      <CalendarPage
        papers={[]}
        onSelectPaper={vi.fn()}
        quickTasks={[
          quickTask({
            id: "q-reversed",
            title: "Reversed range",
            start_date: dayOffset(5),
            due_date: dayOffset(2),
          }),
        ]}
        taskThreads={[
          taskThread(dayOffset(1), dayOffset(2), {
            id: "archived",
            title: "Archived work",
            archived: true,
          }),
        ]}
        onSelectTask={vi.fn()}
      />,
    )
    expect(screen.queryByText("Archived work")).not.toBeInTheDocument()
    const bar = document.querySelector<HTMLElement>(".wb-cal-task-bar")
    expect(bar).not.toBeNull()
    expect(bar?.style.gridColumn).toMatch(/^\d+ \/ \d+$/)
    expect(screen.getByRole("button", { name: /Reversed range/ })).toBeInTheDocument()
  })

  it("ignores papers without a parseable deadline", () => {
    render(
      <CalendarPage
        papers={[paper({ deadline: "" }), paper({ id: "s-2", deadline: "TBD" })]}
        onSelectPaper={vi.fn()}
      />,
    )
    expect(document.querySelectorAll(".wb-cal-event")).toHaveLength(0)
    expect(screen.getByText(/No deadlines this month/)).toBeInTheDocument()
  })

  it("caps a busy day at three chips and expands on demand", () => {
    const same = dayOffset(5)
    render(
      <CalendarPage
        papers={[1, 2, 3, 4].map((n) =>
          paper({ id: `s-${n}`, title: `Paper ${n}`, deadline: same }),
        )}
        onSelectPaper={vi.fn()}
      />,
    )
    expect(document.querySelectorAll(".wb-cal-event")).toHaveLength(3)
    fireEvent.click(screen.getByRole("button", { name: "+1" }))
    expect(document.querySelectorAll(".wb-cal-event")).toHaveLength(4)
  })

  it("asks the parent to open the paper behind a deadline", () => {
    const onSelectPaper = vi.fn()
    render(
      <CalendarPage
        papers={[paper({ id: "s-jump", title: "Jump target", deadline: dayOffset(1) })]}
        onSelectPaper={onSelectPaper}
      />,
    )
    const month = screen.getByRole("group", { name: "March 2026" })
    fireEvent.click(within(month).getByRole("button", { name: /Jump target/ }))
    expect(onSelectPaper).toHaveBeenCalledWith("s-jump")
    const digest = screen.getByRole("region", { name: "Today's progress plan" })
    fireEvent.click(within(digest).getByRole("button", { name: /Jump target/ }))
    expect(onSelectPaper).toHaveBeenCalledTimes(2)
    expect(onSelectPaper).toHaveBeenLastCalledWith("s-jump")
  })

  // 在研论文的截止日期与在投的同进一张网格：日历过去只喂在投那一列，所以在研设的
  // 死线永远看不见。编号各按各表自己数，点过去由父层决定落到哪一页。
  it("puts a working paper's deadline beside a submission's", () => {
    const onSelectPaper = vi.fn()
    render(
      <CalendarPage
        papers={[
          paper({ id: "r-1", kind: "research", title: "Robustness", deadline: dayOffset(2) }),
          paper({ id: "r-2", kind: "research", title: "No date", deadline: "" }),
          paper({ id: "r-3", kind: "research", title: "Rewrite", deadline: dayOffset(2) }),
          paper({ id: "s-1", title: "Desk reject", deadline: dayOffset(2) }),
        ]}
        onSelectPaper={onSelectPaper}
      />,
    )
    const codes = Array.from(document.querySelectorAll(".wb-cal-event-code")).map(
      (node) => node.textContent,
    )
    // r-2 没有日期、不进气泡，但顺位照样占一格：所以下一篇在研是 R003 而不是 R002。
    expect(codes).toEqual(["R001", "R003", "S001"])
    const month = screen.getByRole("group", { name: "March 2026" })
    fireEvent.click(within(month).getByRole("button", { name: /Rewrite/ }))
    expect(onSelectPaper).toHaveBeenCalledWith("r-3")
  })

  it("moves between months and jumps back to today", () => {
    render(<CalendarPage papers={[]} onSelectPaper={vi.fn()} />)
    expect(screen.getByRole("heading", { name: "March 2026" })).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Next month" }))
    expect(screen.getByRole("heading", { name: "April 2026" })).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }))
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }))
    expect(screen.getByRole("heading", { name: "February 2026" })).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Today" }))
    expect(screen.getByRole("heading", { name: "March 2026" })).toBeInTheDocument()
    expect(document.querySelector(".wb-cal-day--today")).not.toBeNull()
  })

  // The assistant has to be usable from the calendar too, so the daily plan lives
  // here rather than only on the overview — and it sits above the grid, not
  // inside it, so a narrow viewport never squeezes the month.
  it("hosts the daily progress plan between the month header and the grid", () => {
    render(
      <CalendarPage
        papers={[paper({ id: "s-due", title: "Due soon", deadline: dayOffset(1) })]}
        onSelectPaper={vi.fn()}
      />,
    )
    const card = screen.getByRole("region", { name: "Today's progress plan" })
    expect(card).toBeInTheDocument()
    const calendar = document.querySelector(".wb-calendar") as HTMLElement
    expect(Array.from(calendar.children).indexOf(card)).toBe(1)
    expect(card.previousElementSibling?.className).toBe("wb-cal-head")
    expect(card.nextElementSibling?.className).toBe("wb-cal-grid")
    expect(card).toHaveTextContent("Configure AI to get a daily progress plan here.")
    expect(card).toHaveTextContent("Due in 7 days")
    expect(screen.getByRole("heading", { name: "March 2026" })).toBeInTheDocument()
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
