import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ResearchPaper } from "../../api/types"
import { useReaderStore } from "../../store/reader"
import { Dashboard } from "./Dashboard"

beforeEach(() => {
  useReaderStore.setState({ locale: "en-US" })
})

function paper(overrides: Partial<ResearchPaper> = {}): ResearchPaper {
  return {
    id: "p-1",
    kind: "research",
    position: 0,
    title: "A Working Paper",
    authors: [],
    keywords: [],
    file_path: "",
    next_action: "Finalize tables",
    notes: "",
    research_area: "",
    status: "",
    tag_ids: ["t-high"],
    target_journal: "经济研究",
    stages: [
      { name: "Done", done: true, children: [] },
      { name: "Pending", done: false, children: [] },
    ],
    current_journal: "",
    submission_date: "",
    manuscript_id: "",
    submission_count: 0,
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
    last_updated: "2026-09-10",
    created_at: "",
    updated_at: "",
    ...overrides,
  }
}

describe("Dashboard", () => {
  const metric = (label: string): Element | undefined =>
    Array.from(document.querySelectorAll(".wb-ov-metric")).find((element) =>
      element.textContent?.includes(label),
    )

  it("shows the summary metrics and average progress", () => {
    render(
      <Dashboard
        research={[paper()]}
        submitted={[paper({ id: "s-1", kind: "submitted", title: "Under Review" })]}
        published={[paper({ id: "q-1", kind: "published", title: "Published" })]}
        onNavigate={() => {}}
      />,
    )
    expect(metric("Working papers")).toHaveTextContent("1")
    expect(metric("Submissions")).toHaveTextContent("1")
    expect(metric("Publications")).toHaveTextContent("1")
    expect(metric("Average progress")).toHaveTextContent("50%")
    expect(document.querySelector(".wb-overview .wb-daily")).not.toBeNull()
  })

  function progressChart() {
    const chart = screen.getByText("Progress layers").closest("article")
    if (!chart) throw new Error("Missing progress chart")
    return within(chart)
  }

  function dailyPlan() {
    return within(screen.getByRole("region", { name: "Today's progress plan" }))
  }

  function renderProgressChart() {
    const stages = (done: number) =>
      Array.from({ length: 5 }, (_, i) => ({
        name: String(i),
        done: i < done,
        children: [],
      }))
    const research = [4, 2, 0].map((done, i) =>
      paper({ id: String(i), title: `Paper ${i}`, stages: stages(done) }),
    )
    const onNavigate = vi.fn()
    render(<Dashboard research={research} submitted={[]} published={[]} onNavigate={onNavigate} />)
    return { chart: progressChart(), onNavigate }
  }

  it("draws the average on a percentage scale and opens working papers", () => {
    const { chart, onNavigate } = renderProgressChart()
    const scale = chart.getByRole("button", { name: "Average progress · 40%" })
    expect(scale.querySelector(".wb-average-track > span")).toHaveStyle({ width: "40%" })
    fireEvent.click(scale)
    expect(onNavigate).toHaveBeenCalledWith("research")
  })

  it.each([
    { label: /Near done.*80%/, paperName: /Paper 0/ },
    { label: /Midway.*40–79%/, paperName: /Paper 1/ },
    { label: /Early.*<40%/, paperName: /Paper 2/ },
  ])("shows only the matching paper for $label", ({ label, paperName }) => {
    const { chart } = renderProgressChart()
    fireEvent.click(chart.getByRole("button", { name: label }))
    const dialog = within(screen.getByRole("dialog"))
    expect(dialog.getByRole("button", { name: paperName })).toBeInTheDocument()
    expect(dialog.getAllByRole("listitem")).toHaveLength(1)
    fireEvent.click(dialog.getByRole("button", { name: "Close" }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("keeps all eight empty weeks selectable and omits the average marker for an empty library", () => {
    render(<Dashboard research={[]} submitted={[]} published={[]} onNavigate={() => {}} />)
    const weeks = within(screen.getByRole("group", { name: "Updates by week" }))
    expect(weeks.getAllByRole("button", { name: /0 papers$/ })).toHaveLength(8)
    expect(
      progressChart()
        .getByRole("button", { name: "Average progress · —" })
        .querySelector(".wb-average-track > span"),
    ).toBeNull()
    expect(document.querySelectorAll(".wb-mix-share")).toHaveLength(3)
    for (const share of document.querySelectorAll(".wb-mix-share"))
      expect(share).toHaveTextContent("—")
    fireEvent.click(weeks.getAllByRole("button")[0]!)
    expect(within(screen.getByRole("dialog")).getByRole("status")).toHaveTextContent(
      "No papers match",
    )
  })

  it("opens the earliest dated paper from the deadline brief, across working papers and submissions", () => {
    const onOpenPaper = vi.fn()
    render(
      <Dashboard
        research={[paper({ id: "later", deadline: "2024-10-15" }), paper({ id: "undated", deadline: "" })]}
        submitted={[paper({ id: "early", kind: "submitted", title: "Earlier submission", deadline: "2024-10-11" })]}
        published={[]}
        onNavigate={() => {}}
        onOpenPaper={onOpenPaper}
      />,
    )
    fireEvent.click(dailyPlan().getByRole("button", { name: /First deadline.*Earlier submission/ }))
    expect(onOpenPaper).toHaveBeenCalledWith("early")
    fireEvent.click(document.querySelectorAll(".wb-deadline-paper")[1]!)
    expect(onOpenPaper).toHaveBeenLastCalledWith("later")
  })

  it("switches the manuscript record by stable ID and opens the exact paper", () => {
    const onOpenPaper = vi.fn()
    const draft = paper({
      id: "a",
      title: "Capital flows",
      authors: ["Lin"],
      target_journal: "Finance",
      next_action: "Review table 4",
      deadline: "2026-01-05",
    })
    const other = paper({
      id: "b",
      title: "Green credit",
      authors: ["Zhou"],
      next_action: "Check the appendix",
      stages: [
        {
          name: "Analysis",
          done: true,
          children: [
            { name: "Baseline", done: true, children: [] },
            { name: "Placebo", done: false, children: [] },
          ],
        },
      ],
    })
    const renderDesk = (research: ResearchPaper[]) => (
      <Dashboard
        research={research}
        submitted={[]}
        published={[]}
        onNavigate={() => {}}
        onOpenPaper={onOpenPaper}
      />
    )
    const view = render(renderDesk([other, draft]))
    const desk = within(screen.getByRole("region", { name: "Manuscript workspace" }))
    expect(desk.getByRole("radio", { name: "Capital flows · 50%" })).toBeChecked()
    expect(desk.getByRole("list", { name: /progress/i }).querySelector('[aria-current="step"]')).toHaveTextContent("Pending")
    fireEvent.click(desk.getByRole("radio", { name: "Green credit · 50%" }))
    const record = within(desk.getByRole("article"))
    expect(record.getByRole("heading", { name: "Green credit" })).toBeInTheDocument()
    expect(record.getByText("Zhou")).toBeInTheDocument()
    expect(record.getByText("Analysis")).toBeInTheDocument()
    expect(record.getByText("1/2 complete")).toBeInTheDocument()
    expect(record.getByText("Check the appendix")).toBeInTheDocument()
    fireEvent.click(record.getByRole("button", { name: "Open manuscript" }))
    expect(onOpenPaper).toHaveBeenCalledWith("b")
    view.rerender(renderDesk([draft]))
    expect(desk.getByRole("radio", { name: "Capital flows · 50%" })).toBeChecked()
    expect(desk.getByText("Review table 4")).toBeInTheDocument()
  })

  it("distinguishes an unrecorded stage plan from a recorded zero and links the full collection", () => {
    const onNavigate = vi.fn()
    const research = Array.from({ length: 7 }, (_, i) =>
      paper({
        id: String(i),
        title: `Manuscript ${i}`,
        stages: i === 0 ? [] : [{ name: "Data", done: false, children: [] }],
      }),
    )
    render(<Dashboard research={research} submitted={[]} published={[]} onNavigate={onNavigate} />)
    const desk = within(screen.getByRole("region", { name: "Manuscript workspace" }))
    expect(desk.getAllByRole("radio")).toHaveLength(5)
    expect(desk.getByRole("radio", { name: "Manuscript 0 · No stages recorded" })).toBeChecked()
    expect(desk.getByRole("radio", { name: "Manuscript 1 · 0%" })).toBeInTheDocument()
    expect(desk.getByText("Showing the first 5 manuscripts")).toBeInTheDocument()
    fireEvent.click(desk.getByRole("button", { name: "View all (7)" }))
    expect(onNavigate).toHaveBeenCalledWith("research")
  })

  it("shows review metadata and publication details when there are no working papers", () => {
    const onOpenPaper = vi.fn()
    const submitted = paper({
      id: "s",
      kind: "submitted",
      title: "City networks",
      current_journal: "Regional Studies",
      status: "under_review",
      submission_date: "2025/9/3",
    })
    const published = paper({
      id: "p",
      kind: "published",
      title: "Trade costs",
      journal: "Journal of Economics",
      year: "2025",
      abstract: "A study of trade costs.",
    })
    const view = render(
      <Dashboard
        research={[]}
        submitted={[submitted]}
        published={[published]}
        onOpenPaper={onOpenPaper}
        onNavigate={() => {}}
      />,
    )
    const register = within(screen.getByRole("region", { name: "Submission tracker" }))
    expect(register.getByText("2025-09-03")).toBeInTheDocument()
    expect(register.getByText("Under review")).toBeInTheDocument()
    fireEvent.click(register.getByRole("button", { name: /City networks.*Regional Studies/ }))
    expect(onOpenPaper).toHaveBeenCalledWith("s")
    view.rerender(
      <Dashboard
        research={[]}
        submitted={[]}
        published={[published]}
        onOpenPaper={onOpenPaper}
        onNavigate={() => {}}
      />,
    )
    const record = within(screen.getByRole("region", { name: "Manuscript workspace" })).getByRole(
      "article",
    )
    expect(record).toHaveTextContent("Journal of Economics")
    expect(record).toHaveTextContent("A study of trade costs.")
    expect(within(record).queryByText("Next action")).toBeNull()
  })

  it("aligns the stage matrix by recorded names and retains the selection when changing views", () => {
    const stages = (count: number) => [
      { name: "Design", done: true, children: [] },
      {
        name: "Analysis",
        done: false,
        children: [
          { name: "Baseline", done: count > 0, children: [] },
          { name: "Checks", done: count > 1, children: [] },
        ],
      },
    ]
    const first = paper({ id: "a", title: "Draft A", stages: stages(1) })
    const second = paper({ id: "b", title: "Draft B", stages: stages(0) })
    const desk = (papers: ResearchPaper[]) => (
      <Dashboard research={papers} submitted={[]} published={[]} onNavigate={() => {}} />
    )
    const view = render(desk([first, second]))
    const region = within(screen.getByRole("region", { name: "Manuscript workspace" }))
    expect(region.getByRole("button", { name: "Stage matrix" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(region.getByRole("radio", { name: "Draft A · 67%" })).toHaveAccessibleDescription(
      "Design 100% · Analysis 50%",
    )
    fireEvent.click(region.getByRole("radio", { name: "Draft B · 33%" }))
    fireEvent.click(region.getByRole("button", { name: "Completion" }))
    expect(region.getByRole("radio", { name: "Draft B · 33%" })).toBeChecked()
    expect(document.querySelector(".wb-desk-row[data-picked] .wb-dot-stem")).toHaveStyle({
      width: "33%",
    })
    view.rerender(desk([first, { ...second, stages: [...second.stages].reverse() }]))
    expect(region.queryByRole("button", { name: "Stage matrix" })).toBeNull()
    expect(document.querySelectorAll(".wb-dot-plot")).toHaveLength(2)
  })

  it("counts priority projects from the top palette tag", () => {
    // 优先项目取调色板最前的标签，与标签叫什么无关：用户改名后这一栏依旧成立。
    const tags = [
      { id: "t-high", name: "冲刺中", position: 0, color: "", color_enabled: true },
      { id: "t-average", name: "Average", position: 2, color: "", color_enabled: true },
    ]
    render(
      <Dashboard
        research={[paper(), paper({ id: "p-2", title: "Low prio", tag_ids: ["t-average"] })]}
        submitted={[]}
        published={[]}
        tags={tags}
        onNavigate={() => {}}
      />,
    )
    expect(metric("Priority projects")).toHaveTextContent("1")
    expect(metric("Priority projects")).toHaveTextContent("冲刺中")
  })

  it("counts a paper wearing the top tag next to others", () => {
    const tags = [
      { id: "t-field", name: "Fieldwork", position: 0, color: "", color_enabled: true },
      { id: "t-high", name: "High", position: 1, color: "", color_enabled: true },
    ]
    render(
      <Dashboard
        research={[paper({ id: "p-9", title: "Both tags", tag_ids: ["t-high", "t-field"] })]}
        submitted={[]}
        published={[]}
        tags={tags}
        onNavigate={() => {}}
      />,
    )
    expect(metric("Priority projects")).toHaveTextContent("1")
  })

  it("navigates to the matching page when a stat card is activated", () => {
    const onNavigate = vi.fn()
    render(
      <Dashboard
        research={[paper()]}
        submitted={[paper({ id: "s-1", kind: "submitted" })]}
        published={[paper({ id: "q-1", kind: "published" })]}
        onNavigate={onNavigate}
      />,
    )
    fireEvent.click(metric("Publications") as Element)
    expect(onNavigate).toHaveBeenLastCalledWith("published")
    fireEvent.click(metric("Average progress") as Element)
    expect(onNavigate).toHaveBeenLastCalledWith("research")
  })

  function renderDeadlineDashboard() {
    const onOpenPaper = vi.fn()
    const onNavigate = vi.fn()
    const current = new Date()
    const date = (d: Date) =>
      [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, "0"),
        String(d.getDate()).padStart(2, "0"),
      ].join("-")
    const past = new Date(current)
    past.setDate(past.getDate() - 20)
    const working = paper({ title: "Priority paper", last_updated: date(current) })
    const submitted = paper({
      id: "s",
      kind: "submitted",
      title: "Overdue submission",
      deadline: date(past),
      last_updated: date(past),
    })
    render(
      <Dashboard
        research={[working]}
        submitted={[submitted]}
        published={[]}
        tags={[{ id: "t-high", name: "High", position: 0, color: "", color_enabled: true }]}
        onOpenPaper={onOpenPaper}
        onNavigate={onNavigate}
      />,
    )
    const dialog = () => within(screen.getByRole("dialog"))
    const close = () => fireEvent.click(dialog().getByRole("button", { name: "Close" }))
    return { dialog, close, onOpenPaper }
  }

  it("opens the same overdue submission from the daily brief and the metric", () => {
    const { dialog, close, onOpenPaper } = renderDeadlineDashboard()
    fireEvent.click(dailyPlan().getByRole("button", { name: "Past deadline · 1" }))
    expect(dialog().getByText("Overdue submission")).toBeInTheDocument()
    close()
    fireEvent.click(metric("Overdue")!)
    expect(dialog().queryByText("Priority paper")).toBeNull()
    fireEvent.click(dialog().getByRole("button", { name: /Overdue submission/ }))
    expect(onOpenPaper).toHaveBeenLastCalledWith("s")
  })

  it("shows the priority paper from the priority metric and the midway bucket", () => {
    const { dialog, close } = renderDeadlineDashboard()
    fireEvent.click(metric("Priority projects")!)
    expect(dialog().getByText("Priority paper")).toBeInTheDocument()
    close()
    fireEvent.click(progressChart().getByRole("button", { name: /Midway.*40–79%/ }))
    expect(dialog().getByText("Priority paper")).toBeInTheDocument()
  })

  it("drills into the selected week, including empty results", () => {
    const { dialog, close } = renderDeadlineDashboard()
    const weeks = within(screen.getByRole("group", { name: "Updates by week" })).getAllByRole(
      "button",
    )
    expect(weeks).toHaveLength(8)
    fireEvent.click(weeks[7]!)
    expect(dialog().getByText("Priority paper")).toBeInTheDocument()
    expect(dialog().queryByText("Overdue submission")).toBeNull()
    close()
    fireEvent.click(weeks[0]!)
    expect(dialog().getByRole("status")).toHaveTextContent("No papers match")
    close()
  })

  it("keeps the daily progress brief and a single generate action", () => {
    const onConfigureAI = vi.fn()
    render(
      <Dashboard
        research={[paper()]}
        submitted={[paper({ id: "s-1", kind: "submitted", deadline: "2026-09-12" })]}
        published={[]}
        onConfigureAI={onConfigureAI}
        onNavigate={() => {}}
      />,
    )
    const card = screen.getByRole("region", { name: "Today's progress plan" })
    expect(card).toBeInTheDocument()
    expect(document.querySelector(".wb-overview .wb-daily")).toBe(card)
    expect(card).toHaveTextContent("Configure AI to get a daily progress plan here.")
    // The overview header owns the one generate/configure action; the card must
    // not repeat it.
    expect(screen.queryByRole("button", { name: "Configure AI" })).toBeNull()
  })

  it("counts the deadline pressure of the papers it is given", () => {
    const today = Date.now()
    const day = (offset: number) => new Date(today + offset * 86_400_000).toISOString().slice(0, 10)
    render(
      <Dashboard
        research={[paper()]}
        submitted={[
          paper({ id: "s-1", kind: "submitted", deadline: day(2) }),
          paper({ id: "s-2", kind: "submitted", deadline: day(30) }),
          paper({ id: "s-3", kind: "submitted", deadline: "TBD" }),
        ]}
        published={[paper({ id: "q-1", kind: "published" })]}
        onNavigate={() => {}}
      />,
    )
    const rows = Array.from(document.querySelectorAll(".wb-daily dl > div")).map((row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("dd")?.textContent,
    ])
    // Published papers have no forward deadline, so the plan covers the live
    // queue only; unparseable deadlines are ignored, never guessed.
    expect(rows).toEqual([
      ["Papers", "4"],
      ["Due in 7 days", "1"],
      ["Overdue", "0"],
    ])
  })
})

afterEach(() => cleanup())
