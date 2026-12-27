import { describe, expect, it } from "vitest"
import { makePaper } from "../../test/researchPaper"
import { dateKey, priorities, weeklySummary, type PlanTask } from "./researchPlan"

const now = new Date(2026, 0, 2, 12)
const paper = makePaper({
  id: "p",
  title: "Study",
  kind: "research",
  next_action: "Revise",
  deadline: "2026/1/3",
  last_updated: now.toISOString(),
})
function task(title: string, due: string, patch: Partial<PlanTask> = {}): PlanTask {
  return {
    id: title,
    title,
    due,
    kind: "quick",
    notes: "",
    start: "",
    closed: "",
    done: false,
    locked: false,
    paper: null,
    ...patch,
  }
}
describe("research agenda", () => {
  it("orders deadlines, excludes locked and completed tasks, limits the plan to three", () => {
    const list = [
      task("Later", "2026-01-06"),
      task("Blocked", "2025-01-01", { locked: true }),
      task("Done", "2025-01-02", { done: true }),
      task("Overdue", "2025-12-31"),
      task("Today", "2026-01-02"),
    ]
    expect(priorities(list, [paper], now).map((x) => x.title)).toEqual([
      "Overdue",
      "Today",
      "Study",
    ])
  })
  it("keeps an earlier paper deadline but suppresses a matching action due the same day", () => {
    expect(priorities([task("Revise", "2026-01-03", { paper: "p" })], [paper], now)).toHaveLength(1)
    expect(priorities([task("Revise", "2026-01-04", { paper: "p" })], [paper], now)).toHaveLength(2)
  })
  it("uses seven local calendar days across years and separates older completions", () => {
    expect(dateKey(now, -6)).toBe("2025-12-27")
    const report = weeklySummary(
      [
        task("New", "", { done: true, closed: now.toISOString() }),
        task("Old", "", { done: true, closed: new Date(2025, 11, 26, 23).toISOString() }),
      ],
      [paper],
      [],
      now,
      true,
    )
    expect(report).toContain("New")
    expect(report).not.toContain("Old")
    expect(report).toContain("2026-01-03  Study")
  })
})

it("matches the earliest dated action even with duplicate names and undated tasks", () => {
  const actions = [
    task("Revise", "2026-01-08", { paper: "p" }),
    task("Revise", "", { paper: "p" }),
    task("  Revise  ", "2026-01-01", { paper: "p" }),
  ]
  for (const list of [actions, [...actions].reverse()]) {
    expect(priorities(list, [paper], now).some((row) => row.paper)).toBe(false)
  }
  const undated = [task("Revise", "", { paper: "p" })]
  expect(priorities(undated, [paper], now).some((row) => row.paper)).toBe(true)
  expect(priorities(undated, [{ ...paper, deadline: "" }], now).some((row) => row.paper)).toBe(
    false,
  )
})
