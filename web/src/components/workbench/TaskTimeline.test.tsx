import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { QuickTask, TaskThread } from "../../api/types"
import { useReaderStore } from "../../store/reader"
import * as api from "../../api/client"
import { TaskTimeline } from "./TaskTimeline"

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>()
  return {
    ...actual,
    listQuickTasks: vi.fn(),
    listTaskThreads: vi.fn(),
    updateQuickTask: vi.fn(),
    updateTaskAssignment: vi.fn(),
  }
})

// The timeline opens on the current week, so fixed fixture dates drift out of
// view as time passes. Anchor the bars around today instead.
function relativeDate(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

const quick: QuickTask = {
  id: "q-1",
  title: "采购硬盘",
  notes: "",
  tags: [],
  start_date: relativeDate(-2),
  due_date: relativeDate(0),
  paper_id: null,
  completed_at: "",
  completed: false,
  position: 0,
}

const thread: TaskThread = {
  id: "t-1",
  name: "论文推进",
  position: 0,
  archived: false,
  map_markdown: "",
  layers: [
    {
      id: "l-1",
      name: "第一层",
      position: 0,
      unlocked: true,
      forced_unlock: false,
      item_count: 1,
      closed_count: 0,
    },
  ],
  items: [
    {
      id: "i-1",
      title: "修改正文",
      notes: "",
      position: 0,
      paper_id: null,
      closed_at: "",
      closed: false,
      layer_count: 1,
      progress: 0,
      status: "active",
      stats: { total_steps: 1, done_steps: 0 },
      assignments: [
        {
          id: "a-1",
          layer_id: "l-1",
          layer_position: 0,
          position: 0,
          start_date: relativeDate(-3),
          due_date: relativeDate(1),
          closed: false,
          closed_at: "",
          steps: [{ id: "s-1", name: "改摘要", done: false, position: 0, done_at: "" }],
        },
      ],
    },
  ],
  stats: {
    active: 1,
    locked: 0,
    unstarted: 0,
    overdue: 0,
    closed: 0,
    total: 1,
    slots: 1,
    slots_closed: 0,
  },
}

function renderTimeline() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <TaskTimeline onNewQuick={() => {}} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  useReaderStore.setState({ locale: "en-US" })
  vi.mocked(api.listQuickTasks).mockResolvedValue({ items: [quick] })
  vi.mocked(api.listTaskThreads).mockResolvedValue({ items: [thread] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe("TaskTimeline", () => {
  it("excludes archived threads from all stats and unscheduled rows", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date(2026, 2, 18, 12)) // Wednesday
    const item = thread.items[0]!
    const slot = item.assignments[0]!
    function makeThread(id: string, archived: boolean): TaskThread {
      const dated = { ...slot, start_date: relativeDate(-2), due_date: relativeDate(-1) }
      return {
        ...thread,
        id,
        name: id,
        archived,
        items: [
          { ...item, id: `${id}-late`, title: `${id} late`, assignments: [{ ...dated, id: `${id}-a` }] },
          {
            ...item,
            id: `${id}-done`,
            title: `${id} done`,
            assignments: [{ ...dated, id: `${id}-b`, closed: true, closed_at: new Date().toISOString() }],
          },
          {
            ...item,
            id: `${id}-undated`,
            title: `${id} undated`,
            assignments: [{ ...slot, id: `${id}-c`, start_date: "", due_date: "" }],
          },
          { ...item, id: `${id}-loose`, title: `${id} loose`, assignments: [] },
        ],
      }
    }
    vi.mocked(api.listTaskThreads).mockResolvedValue({
      items: [makeThread("Visible", false), makeThread("Archived", true)],
    })
    vi.mocked(api.listQuickTasks).mockResolvedValue({
      items: [{ ...quick, start_date: relativeDate(0), due_date: relativeDate(0) }],
    })
    renderTimeline()
    expect(await screen.findByText("Visible loose")).toBeInTheDocument()
    expect(screen.getByText("Visible undated")).toBeInTheDocument()
    expect(screen.queryByText(/^Archived/)).not.toBeInTheDocument()
    const stats = within(screen.getByText("Long tasks in view").closest<HTMLElement>(".wb-tm-tl-stats")!)
    for (const [label, count] of Object.entries({
      "Long tasks in view": 2,
      "Quick tasks in view": 1,
      Overdue: 1,
      "Done in view": 1,
      Unscheduled: 2,
    })) {
      expect(stats.getByText(label).previousElementSibling).toHaveTextContent(String(count))
    }
  })

  it.each(["midnight", "focus"])("updates the assignment bar and overdue count on %s", async (event) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 18, 23, 59, 59))
    const item = thread.items[0]!
    const slot = { ...item.assignments[0]!, start_date: relativeDate(-1), due_date: relativeDate(0) }
    vi.mocked(api.listQuickTasks).mockResolvedValue({ items: [] })
    vi.mocked(api.listTaskThreads).mockResolvedValue({
      items: [{ ...thread, items: [{ ...item, assignments: [slot] }] }],
    })
    renderTimeline()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const bar = screen.getByTitle(item.title)
    const count = screen.getByText("Overdue").previousElementSibling
    expect(bar).toHaveClass("wb-tm-tl-bar--active")
    expect(count).toHaveTextContent("0")

    if (event === "midnight") {
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    } else {
      vi.setSystemTime(new Date(2026, 2, 19, 9))
      fireEvent.focus(window)
    }
    expect(count).toHaveTextContent("1")
    expect(bar).toHaveClass("wb-tm-tl-bar--overdue")
    expect(bar).not.toHaveClass("wb-tm-tl-bar--active")
  })

  it("keeps overdue local to each assignment, including start-only and closed placements", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date(2026, 2, 18, 12))
    const item = thread.items[0]!
    const slots = [
      { due_date: relativeDate(-1), closed: false },
      { due_date: relativeDate(1), closed: false },
      { due_date: "", closed: false },
      { due_date: relativeDate(-2), closed: true },
    ].map((dates, index) => ({
      ...item.assignments[0]!, id: `a-${index}`, layer_id: `l-${index}`, start_date: relativeDate(-2), ...dates,
    }))
    vi.mocked(api.listQuickTasks).mockResolvedValue({ items: [] })
    vi.mocked(api.listTaskThreads).mockResolvedValue({
      items: [{
        ...thread,
        layers: slots.map((slot, position) => ({ ...thread.layers[0]!, id: slot.layer_id, position })),
        items: [{ ...item, status: "overdue", assignments: slots }],
      }],
    })
    renderTimeline()
    const bars = await screen.findAllByTitle(item.title)
    expect(bars).toHaveLength(4)
    expect(bars[0]).toHaveClass("wb-tm-tl-bar--overdue")
    expect(bars[1]).toHaveClass("wb-tm-tl-bar--active")
    expect(bars[2]).toHaveClass("wb-tm-tl-bar--active")
    expect(bars[3]).toHaveClass("wb-tm-tl-bar--closed")
    expect(screen.getByText("Overdue").previousElementSibling).toHaveTextContent("1")
  })

  it.each(["locked", "unstarted"] as const)("keeps %s assignments without a deadline idle", async (status) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date(2026, 2, 18, 12))
    const item = thread.items[0]!
    const slot = { ...item.assignments[0]!, start_date: relativeDate(-1), due_date: "" }
    vi.mocked(api.listQuickTasks).mockResolvedValue({ items: [] })
    vi.mocked(api.listTaskThreads).mockResolvedValue({
      items: [{ ...thread, items: [{ ...item, status, assignments: [slot] }] }],
    })
    renderTimeline()
    expect(await screen.findByTitle(item.title)).toHaveClass("wb-tm-tl-bar--idle")
    expect(screen.getByText("Overdue").previousElementSibling).toHaveTextContent("0")
  })

  it("counts quick and long tasks completed at Monday midnight only in the new week", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date(2026, 2, 23, 12)) // Monday
    const midnight = new Date(2026, 2, 23).toISOString()
    const dates = { start_date: relativeDate(-1), due_date: relativeDate(0) }
    const item = thread.items[0]!
    const slot = { ...item.assignments[0]!, ...dates, closed: true, closed_at: midnight }
    vi.mocked(api.listQuickTasks).mockResolvedValue({
      items: [{ ...quick, ...dates, completed: true, completed_at: midnight }],
    })
    vi.mocked(api.listTaskThreads).mockResolvedValue({
      items: [{ ...thread, items: [{ ...item, assignments: [slot] }] }],
    })
    renderTimeline()
    await screen.findByTitle(item.title)
    const done = screen.getByText("Done in view").previousElementSibling
    expect(done).toHaveTextContent("2")
    fireEvent.click(screen.getByRole("button", { name: "Previous" }))
    expect(done).toHaveTextContent("0")
  })

  it("renders quick tasks, long-task rows and their bars", async () => {
    renderTimeline()
    expect(await screen.findByText("Long tasks in view")).toBeInTheDocument()
    expect((await screen.findAllByText("修改正文")).length).toBeGreaterThan(0)
    expect(screen.getAllByText("采购硬盘").length).toBeGreaterThan(0)
    expect(document.querySelectorAll(".wb-tm-tl-bar").length).toBe(2)
    expect(document.querySelectorAll(".wb-tm-tl-bar--soon").length).toBe(2)
  })
})
