// Regression test for the v2.2.0 white-screen crash: opening an unread
// article fired the auto-mark-read effect in a loop (the callback prop had a
// fresh identity per AppShell render) until React aborted with "Maximum
// update depth exceeded" and unmounted the whole tree. The state PATCH is
// deliberately delayed here so the loop cannot win the race and hide.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "./App"
import { useReaderStore } from "./store/reader"

function makeEntry(id: string, title: string, isRead = false) {
  return {
    id,
    feed_id: "feed-1",
    feed_title: "Feed One",
    canonical_url: `https://example.com/${id}`,
    title,
    author: "Author One",
    summary: "Summary text",
    published_at: "2026-08-10T00:00:00Z",
    discovered_at: "2026-08-10T01:00:00Z",
    lead_image_url: null,
    doi: null,
    tag_ids: [],
    state: {
      is_read: isRead,
      is_starred: false,
      is_read_later: false,
      updated_at: "2026-08-10T01:00:00Z",
    },
  }
}

const SUBSCRIPTION = {
  id: "subscription-1",
  feed_id: "feed-1",
  folder_id: null,
  position: 0,
  title: "Feed One",
  icon_url: null,
  feed_url: "https://example.com/feed.xml",
  site_url: "https://example.com",
  unread_count: 2,
  failure_count: 0,
  last_error_code: null,
  last_error_message: null,
  last_success_at: "2026-08-10T01:00:00Z",
  view_mode: "standard",
  refresh_policy: "inherit",
  refresh_interval_minutes: 30,
  hide_from_timeline: false,
  created_at: "2026-08-10T00:00:00Z",
  updated_at: "2026-08-10T01:00:00Z",
}

let statePatches: Array<{ id: string; is_read: boolean }> = []
let pendingPatches: Array<() => void> = []

beforeEach(() => {
  const entries = [
    makeEntry("entry-1", "First unread article"),
    makeEntry("entry-2", "Second unread article"),
    makeEntry("entry-3", "Already read article", true),
  ]
  statePatches = []
  pendingPatches = []
  localStorage.clear()
  useReaderStore.setState({
    scope: { kind: "all", title: "All feeds" },
    readerReturnScope: null,
    selectedEntryID: null,
    search: "",
    viewMode: "standard",
    mobileReaderOpen: false,
    locale: "en-US",
    paneLayout: { sidebarWidth: 246, timelineWidth: 424 },
    openFolders: {},
    readerAppearance: { fontFamily: "serif", fontSize: 19, lineHeight: 1.8 },
    annotations: [],
    theme: "system",
  })
  // jsdom lacks scroll APIs; virtual-core's scrollToIndex would throw a
  // false-positive TypeError once the selected row exists in the list.
  Element.prototype.scrollTo = () => {}
  Element.prototype.scrollIntoView = () => {}
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url
    const method = (
      init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")
    ).toUpperCase()
    const stateMatch = url.match(/\/api\/v1\/entries\/([^/?]+)\/state(?:\?|$)/)
    if (stateMatch && method === "PATCH") {
      const entry = entries.find((item) => item.id === stateMatch[1])
      if (!entry) return jsonResponse({}, 404)
      if (typeof init?.body !== "string") return jsonResponse({}, 400)
      const { is_read } = JSON.parse(init.body) as { is_read: boolean }
      statePatches.push({ id: entry.id, is_read })
      await new Promise<void>((resolve) => pendingPatches.push(resolve))
      entry.state = { ...entry.state, is_read, updated_at: "2026-08-10T01:00:01Z" }
      return jsonResponse(entry.state)
    }
    const annotationsMatch = url.match(/\/api\/v1\/entries\/([^/?]+)\/annotations(?:\?|$)/)
    if (annotationsMatch) {
      return jsonResponse({ items: [] })
    }
    const detailMatch = url.match(/\/api\/v1\/entries\/([^/?]+)(?:\?|$)/)
    if (detailMatch && method === "GET") {
      const entry = entries.find((item) => item.id === detailMatch[1])
      if (entry) return jsonResponse({ ...entry, readability_html: null, sanitized_html: null })
    }
    if (url.includes("/entries/mark-read")) return jsonResponse({ updated: 65 })
    if (url.includes("/entries?") && url.includes("since=")) {
      return jsonResponse({
        items: entries, next_cursor: "more",
        source_counts: [{ feed_id: "feed-1", title: "Feed One", total: 66, unread: 65 }],
      })
    }
    if (url.includes("/api/v1/entries")) {
      return jsonResponse({ items: entries, next_cursor: null })
    }
    if (url.includes("/api/v1/status")) {
      return jsonResponse({
        status: "ready",
        version: "test",
        api_version: "v1",
        database_ready: true,
        library_epoch: "auto-mark-read-library",
        capabilities: ["rss"],
      })
    }
    if (url.includes("/api/v1/subscriptions")) {
      return jsonResponse({ items: [SUBSCRIPTION] })
    }
    if (
      url.includes("/api/v1/folders") ||
      url.includes("/api/v1/devices") ||
      url.includes("/api/v1/sync/accounts") ||
      url.includes("/api/v1/rules") ||
      url.includes("/api/v1/tags") ||
      url.includes("/api/v1/saved-filters") ||
      url.includes("/api/v1/sync/providers") ||
      url.includes("/api/v1/ai/providers") ||
      url.includes("/api/v1/ai/profiles")
    ) {
      return jsonResponse({ items: [] })
    }
    if (url.includes("/api/v1/ai/usage")) {
      return jsonResponse({ input_tokens: 0, output_tokens: 0, total_tokens: 0 })
    }
    return jsonResponse({}, 404)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderApp() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>,
  )
}

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

// Keep the request genuinely in flight until the assertion, then flush the
// actual response. A wall-clock sleep can finish before the request on slow CI.
async function completePatch(expected: number) {
  await waitFor(() => expect(statePatches).toHaveLength(expected), { timeout: 5_000 })
  const finish = pendingPatches.shift()
  if (!finish) throw new Error("No pending read response")
  await act(async () => { finish(); await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function openArticle(title: string) {
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(title) }, { timeout: 5_000 }))
  await screen.findByRole("heading", { name: title, level: 1 }, { timeout: 5_000 })
}

describe("auto mark-read on article open", { timeout: 15_000 }, () => {
  it("fires exactly one state PATCH and keeps the UI mounted", async () => {
    renderApp()
    await openArticle("First unread article")
    await completePatch(1)
    expect(statePatches).toHaveLength(1)
    expect(
      screen.getByRole("heading", { name: "First unread article", level: 1 }),
    ).toBeInTheDocument()
  })

  it("adjusts the full unread total and requires confirmation across pages", async () => {
    useReaderStore.setState({ scope: { kind: "today", title: "Today" } })
    renderApp()
    await openArticle("First unread article")
    await completePatch(1)
    await waitFor(() => expect(document.querySelector(".daily-signal dl div:last-child dd")).toHaveTextContent("64"))
    const bulk = () => screen.getByRole("button", { name: "Mark all read" })
    const requests = () => vi.mocked(fetch).mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url
      return url.includes("entries/mark-read")
    })
    fireEvent.click(bulk())
    expect(await screen.findByText(/Mark all 64 unread articles/)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))
    expect(requests()).toHaveLength(0)
    fireEvent.click(bulk())
    fireEvent.click(await screen.findByRole("button", { name: "Confirm" }))
    await waitFor(() => expect(requests()).toHaveLength(1))
    expect(requests()[0]?.[1]?.body).toContain('"since"')
  })

  it("rejects yesterday's confirmation before marking a new day read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date(2026, 2, 15, 23, 59))
      useReaderStore.setState({ scope: { kind: "today", title: "Today" } })
      renderApp()
      await screen.findByText("First unread article")
      fireEvent.click(screen.getByRole("button", { name: "Mark all read" }))
      const confirm = await screen.findByRole("button", { name: "Confirm" })
      vi.setSystemTime(new Date(2026, 2, 16, 0, 1))
      fireEvent.click(confirm)
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
      expect(fetch).not.toHaveBeenCalledWith("/api/v1/entries/mark-read", expect.anything())
      expect(await screen.findByText(/The date has changed/)).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps an initially read article manually unread until it is reopened", async () => {
    renderApp()
    await openArticle("Already read article")
    expect(statePatches).toHaveLength(0)

    fireEvent.click(screen.getByRole("button", { name: "Mark unread" }))
    await completePatch(1)
    expect(await screen.findByRole("button", { name: "Mark read" })).toBeEnabled()
    expect(statePatches).toEqual([{ id: "entry-3", is_read: false }])

    await openArticle("First unread article")
    await completePatch(2)
    await openArticle("Already read article")
    await completePatch(3)
    expect(await screen.findByRole("button", { name: "Mark unread" })).toBeEnabled()
    expect(statePatches).toEqual([
      { id: "entry-3", is_read: false },
      { id: "entry-1", is_read: true },
      { id: "entry-3", is_read: true },
    ])
  })

  it("applies duplicate read responses to the unread count only once", async () => {
    renderApp()
    await openArticle("First unread article")

    fireEvent.click(screen.getByRole("button", { name: "Mark read" }))
    await completePatch(1)
    await completePatch(2)

    expect(statePatches).toHaveLength(2)
    expect(document.querySelector(".feed-row__count")).toHaveTextContent("1")
  })

  it("fires once per article when switching from one article to another", async () => {
    renderApp()
    await openArticle("First unread article")
    await completePatch(1)
    expect(statePatches).toHaveLength(1)

    await openArticle("Second unread article")
    await completePatch(2)
    expect(statePatches).toHaveLength(2)
    expect(
      screen.getByRole("heading", { name: "Second unread article", level: 1 }),
    ).toBeInTheDocument()
  })
})
