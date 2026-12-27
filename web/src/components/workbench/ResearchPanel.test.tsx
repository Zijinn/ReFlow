import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import * as api from "../../api/client"
import { makePaper } from "../../test/researchPaper"
import { useReaderStore } from "../../store/reader"
import ResearchPanel, { type PanelRequest } from "./ResearchPanel"

const paper = makePaper({
  id: "p",
  title: "Trade and firms",
  kind: "research",
  authors: ["Lee"],
  keywords: [],
  history: [],
  next_action: "Revise",
  deadline: "",
  last_updated: "2026-01-01T00:00:00Z",
})
const record: api.ResearchRecord = {
  id: "one",
  paper_id: paper.id,
  kind: "source",
  title: "Evidence",
  body: "Text",
  reference: "",
  entry_id: "article",
  created_at: "2026-01-01T12:00:00Z",
}
const show = (request: PanelRequest) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onPaper = vi.fn(),
    onTask = vi.fn(),
    onEntry = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <ResearchPanel
        request={request}
        onPaper={onPaper}
        onTask={onTask}
        onEntry={onEntry}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  )
  return { onPaper, onTask, onEntry }
}
beforeEach(() => {
  useReaderStore.setState({ locale: "en-US" })
  vi.spyOn(api, "listResearchPapers").mockImplementation((kind) =>
    Promise.resolve({ items: kind === "research" ? [paper] : [] }),
  )
  vi.spyOn(api, "listRecords").mockResolvedValue({ items: [record] })
  vi.spyOn(api, "listEntries").mockResolvedValue({ items: [], next_cursor: null })
  vi.spyOn(api, "listTaskThreads").mockResolvedValue({ items: [] })
  vi.spyOn(api, "listQuickTasks").mockResolvedValue({ items: [] })
  vi.spyOn(api, "listTrash").mockResolvedValue({ items: [] })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it("requires a paper choice before attaching an excerpt and keeps the supplied article id", async () => {
  const save = vi.spyOn(api, "addRecord").mockResolvedValue(record)
  show({
    page: "researchArchive",
    source: { id: "article", title: "Evidence", reference: "ref", body: "Text" },
  })
  const submit = await screen.findByRole("button", { name: "Link to paper" })
  expect(submit).toBeDisabled()
  fireEvent.change(screen.getByRole("combobox", { name: "Link to paper" }), {
    target: { value: "p" },
  })
  fireEvent.click(submit)
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      kind: "source",
      title: "Evidence",
      body: "Text",
      entry_id: "article",
      reference: "ref",
      paper_id: "p",
    }),
  )
  await screen.findByText("Saved")
})
it("matches papers and opens an archived source without writing it again", async () => {
  const { onEntry, onPaper } = show({ page: "globalSearch", query: "Evidence" })
  fireEvent.click(await screen.findByText("Evidence"))
  fireEvent.click(await screen.findByText(/Read source/))
  expect(onEntry).toHaveBeenCalledWith("article")
  fireEvent.click(screen.getByText("Open paper", { exact: false }))
  expect(onPaper).toHaveBeenCalledWith(paper)
})
it("builds evidence prompts only after selecting two records, then clears selection across tabs", async () => {
  vi.mocked(api.listRecords).mockResolvedValue({
    items: [record, { ...record, id: "two", title: "Other", body: "Second" }],
  })
  const { onPaper } = show({ page: "researchArchive", paperID: paper.id })
  const compare = await screen.findByRole("button", { name: "Compare studies" })
  expect(compare).toBeDisabled()
  for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box)
  fireEvent.click(compare)
  expect(onPaper).toHaveBeenCalledWith(paper, expect.stringContaining("Other\nSecond"))
  fireEvent.click(screen.getByRole("button", { name: "Ideas" }))
  fireEvent.click(screen.getByRole("button", { name: "Paper archive" }))
  expect(screen.getByRole("button", { name: "Compare studies" })).toBeDisabled()
})
it("reads only trash data on the local trash page and prompts before permanent deletion", async () => {
  vi.mocked(api.listTrash).mockResolvedValue({
    items: [
      { id: "gone", kind: "research_records", title: "Discarded", deleted_at: record.created_at },
    ],
  })
  const resolve = vi.spyOn(api, "resolveTrash").mockResolvedValue(undefined)
  show({ page: "localTrash" })
  fireEvent.click(await screen.findByRole("button", { name: "Delete permanently" }))
  expect(api.listRecords).not.toHaveBeenCalled()
  expect(api.listResearchPapers).not.toHaveBeenCalled()
  expect(resolve).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("gone", false))
})
