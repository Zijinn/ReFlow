import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import * as api from "../../api/client"
import type { TaskThread } from "../../api/types"
import { parseTaskOutline } from "../../lib/taskOutline"
import { useReaderStore } from "../../store/reader"
import { toast } from "../../store/toast"
import { TaskMindMap } from "./TaskMindMap"

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>()
  return {
    ...actual,
    importTaskOutline: vi.fn(),
    listTaskThreads: vi.fn(),
    createTaskThread: vi.fn(),
    createTaskLayer: vi.fn(),
    createTaskItem: vi.fn(),
    createTaskAssignment: vi.fn(),
    createTaskStep: vi.fn(),
    updateTaskThread: vi.fn(),
    updateTaskStep: vi.fn(),
  }
})
vi.mock("../../store/toast", () => ({ toast: vi.fn() }))

const ORIGINAL = "# Original thread\n## Original layer\n- Original task\n  - Original step"
const CURRENT = "# Current thread\n## Current layer\n- Current task\n  - [x] Completed step"
const DRAFT = "# My draft\n## Layer\n- Task\n  - [x] Done\n  - Next step\n"

function thread(): TaskThread {
  return {
    id: "thread-1", name: "Current thread", position: 0, archived: false,
    map_markdown: ORIGINAL,
    layers: [{ id: "layer-1", name: "Current layer", position: 0, unlocked: true,
      forced_unlock: false, item_count: 1, closed_count: 0 }],
    items: [{ id: "item-1", title: "Current task", notes: "", position: 0,
      paper_id: null, closed_at: "", closed: false, layer_count: 1, progress: 100,
      status: "active", stats: { total_steps: 1, done_steps: 1 },
      assignments: [{ id: "assignment-1", layer_id: "layer-1", layer_position: 0,
        position: 0, start_date: "", due_date: "", closed: false, closed_at: "",
        steps: [{ id: "step-1", name: "Completed step", done: true, position: 0, done_at: "" }] }] }],
    stats: { active: 1, locked: 0, unstarted: 0, overdue: 0, closed: 0, total: 1,
      slots: 1, slots_closed: 0 },
  }
}

function renderMap(offline = false) {
  const onImported = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>
    <TaskMindMap offline={offline} onImported={onImported} />
  </QueryClientProvider>)
  return { onImported, client }
}
function editor() { return screen.getByLabelText("Markdown source", { selector: "textarea" }) }
function editDraft(value = DRAFT) { fireEvent.change(editor(), { target: { value } }) }
function importDraft() {
  fireEvent.click(screen.getByRole("button", { name: "Import as long-term task" }))
}
async function selectThread() {
  await screen.findByRole("option", { name: "Current thread" })
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "thread-1" } })
}

beforeEach(() => {
  vi.resetAllMocks()
  useReaderStore.setState({ locale: "en-US" })
  vi.mocked(api.listTaskThreads).mockResolvedValue({ items: [thread()] })
  vi.mocked(api.importTaskOutline).mockResolvedValue({ ...thread(), id: "imported" })
})
afterEach(() => cleanup())

describe("TaskMindMap", () => {
  it("imports the complete outline in one call and refreshes tasks without clearing the draft", async () => {
    const { onImported } = renderMap()
    await selectThread()
    editDraft()
    importDraft()
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1))
    const parsed = parseTaskOutline(DRAFT)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(api.importTaskOutline).toHaveBeenCalledTimes(1)
    const input = vi.mocked(api.importTaskOutline).mock.calls[0]?.[0]
    expect(input?.import_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(input?.outline).toEqual(parsed.outline)
    expect(input?.map_markdown).toBe(DRAFT)
    expect(api.listTaskThreads).toHaveBeenCalledTimes(2)
    expect(editor()).toHaveValue(DRAFT)
    for (const method of [api.createTaskThread, api.createTaskLayer, api.createTaskItem,
      api.createTaskAssignment, api.createTaskStep, api.updateTaskThread, api.updateTaskStep]) {
      expect(method).not.toHaveBeenCalled()
    }
  })

  it("retries unchanged failed input with the same ID and shows API error details", async () => {
    vi.mocked(api.importTaskOutline).mockRejectedValueOnce(new api.APIError(409,
      "import_id is already used for another payload", { code: "import_conflict", request_id: "req-1" }))
    const { onImported } = renderMap()
    editDraft()
    importDraft()
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("import_id is already used for another payload")
    expect(alert).toHaveTextContent("HTTP 409")
    expect(alert).toHaveTextContent("import_conflict")
    expect(alert).toHaveTextContent("req-1")
    expect(editor()).toHaveValue(DRAFT)
    expect(onImported).not.toHaveBeenCalled()
    const first = vi.mocked(api.importTaskOutline).mock.calls[0]?.[0]
    importDraft()
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.importTaskOutline).mock.calls[1]?.[0]).toEqual(first)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("assigns a new ID after any source edit, including a prose-only edit", async () => {
    vi.mocked(api.importTaskOutline).mockRejectedValue(new Error("Network unavailable"))
    renderMap()
    editDraft()
    importDraft()
    await screen.findByRole("alert")
    const first = vi.mocked(api.importTaskOutline).mock.calls[0]?.[0]
    const changed = `${DRAFT}\nAn explanatory note.`
    editDraft(changed)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    importDraft()
    await screen.findByRole("alert")
    const second = vi.mocked(api.importTaskOutline).mock.calls[1]?.[0]
    expect(second?.import_id).not.toBe(first?.import_id)
    expect(second?.outline).toEqual(first?.outline)
    expect(second?.map_markdown).toBe(changed)
  })

  it("prevents concurrent submissions and keeps edits made while importing", async () => {
    let finish!: (value: TaskThread) => void
    vi.mocked(api.importTaskOutline).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const { onImported } = renderMap()
    editDraft()
    importDraft()
    const busy = screen.getByRole("button", { name: "Importing…" })
    expect(busy).toBeDisabled()
    fireEvent.click(busy)
    editDraft(`${DRAFT}- New task\n`)
    await act(async () => { finish(thread()); await Promise.resolve() })
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1))
    expect(api.importTaskOutline).toHaveBeenCalledTimes(1)
    expect(editor()).toHaveValue(`${DRAFT}- New task\n`)
  })

  it("keeps the editor unchanged when selecting or deselecting a thread", async () => {
    renderMap()
    editDraft()
    await selectThread()
    expect(editor()).toHaveValue(DRAFT)
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } })
    expect(editor()).toHaveValue(DRAFT)
  })

  it("loads original source only after confirmation and can restore the previous draft", async () => {
    renderMap()
    editDraft()
    await selectThread()
    fireEvent.click(screen.getByRole("button", { name: "Load original outline" }))
    expect(editor()).toHaveValue(DRAFT)
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(editor()).toHaveValue(DRAFT)
    fireEvent.click(screen.getByRole("button", { name: "Load original outline" }))
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
    expect(editor()).toHaveValue(ORIGINAL)
    fireEvent.click(screen.getByRole("button", { name: "Restore previous draft" }))
    expect(editor()).toHaveValue(ORIGINAL)
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
    expect(editor()).toHaveValue(DRAFT)
    expect(api.importTaskOutline).not.toHaveBeenCalled()
  })

  it("generates the current tree instead of stale source only after confirmation", async () => {
    renderMap()
    editDraft()
    await selectThread()
    fireEvent.click(screen.getByRole("button", { name: "Generate from current tasks" }))
    expect(editor()).toHaveValue(DRAFT)
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
    expect(editor()).toHaveValue(CURRENT)
    fireEvent.click(screen.getByRole("button", { name: "Restore previous draft" }))
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
    expect(editor()).toHaveValue(DRAFT)
  })

  it("uses confirmation for a new draft and disables original-source loading when absent", async () => {
    vi.mocked(api.listTaskThreads).mockResolvedValue({ items: [{ ...thread(), map_markdown: "" }] })
    renderMap()
    editDraft()
    await selectThread()
    expect(screen.getByRole("button", { name: "Load original outline" })).toBeDisabled()
    fireEvent.click(screen.getByRole("button", { name: "New outline draft" }))
    expect(editor()).toHaveValue(DRAFT)
    fireEvent.keyDown(document, { key: "Escape" })
    expect(editor()).toHaveValue(DRAFT)
  })

  it("does not import offline or when the outline has no tasks", () => {
    renderMap(true)
    editDraft()
    importDraft()
    expect(api.importTaskOutline).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("Offline"))
    editDraft("# Only a heading")
    expect(screen.getByRole("button", { name: "Import as long-term task" })).toBeDisabled()
  })
})
