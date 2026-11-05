import "fake-indexeddb/auto"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Entry } from "../api/types"
import {
  clearOfflineStorage, getGeneration, listQuarantinedMutations,
  quarantineStateMutation, reconcileLibraryEpoch,
} from "../offline/database"
import { useReaderStore } from "../store/reader"
import { AppShell } from "./AppShell"
import { OfflineRecoveryDialog } from "./OfflineRecoveryDialog"

vi.mock("./Sidebar", () => ({ Sidebar: () => <p>sidebar</p> }))
vi.mock("./TimelinePane", () => ({ TimelinePane: (props: { entries: Entry[]; onToggleStar: (entry: Entry) => void }) =>
  <div>{props.entries.map((entry) => <button key={entry.id} type="button" aria-label="toggle entry star" onClick={() => props.onToggleStar(entry)}>
    {entry.title}: {String(entry.state.is_starred)}
  </button>)}</div>,
}))
class TestSource extends EventTarget {
  static CLOSED = 2
  static instances: TestSource[] = []
  readyState = 1
  constructor() { super(); TestSource.instances.push(this) }
  close() { this.readyState = 2 }
  emit(name: string) { this.dispatchEvent(new Event(name)) }
}
let serverEpoch: string
let fetchMock: import("vitest").MockInstance<typeof fetch>
function entry(): Entry {
  return {
    id: "entry-1", feed_id: "feed-1", feed_title: "Feed", canonical_url: "https://example.com/one",
    title: `Story ${serverEpoch}`, author: null, summary: null, published_at: "2026-07-17T00:00:00Z",
    discovered_at: "2026-07-17T00:00:00Z", lead_image_url: null, tag_ids: [],
    state: { is_read: false, is_starred: false, is_read_later: false, updated_at: "2026-07-17T00:00:00Z" },
  }
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
function reply(url: RequestInfo | URL): Promise<Response> {
  if (url === "/api/v1/status") return Promise.resolve(json({
    status: "ready", version: "test", api_version: "v1", database_ready: true, capabilities: ["rss"],
    device_auth_required: false, device_authenticated: true, library_epoch: serverEpoch,
  }))
  const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url
  if (path.includes("/api/v1/entries?")) return Promise.resolve(json({ items: [entry()], next_cursor: null }))
  return Promise.resolve(json({ items: [] }))
}
beforeEach(async () => {
  await clearOfflineStorage()
  serverEpoch = "library-a"
  await reconcileLibraryEpoch(serverEpoch)
  vi.stubGlobal("EventSource", TestSource)
  TestSource.instances = []
  useReaderStore.setState({
    scope: { kind: "today", title: "Today" }, selectedEntryID: null, search: "", appView: "reader",
    locale: "en-US", annotations: [], alwaysTranslateTitles: false, alwaysTranslateContent: false,
    autoAcademicTags: false, mobileReaderOpen: false,
  })
  fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(reply)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
function renderShell(client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })) {
  render(<QueryClientProvider client={client}><AppShell /></QueryClientProvider>)
  return client
}
async function quarantine(id = "old-edit") {
  await quarantineStateMutation({ mutationID: id, entryID: "entry-1", patch: { is_starred: true },
    deviceTime: "2026-07-17T01:00:00Z", createdAt: 1, libraryEpoch: "old-library" })
}

describe("AppShell library boundaries", () => {
  it("binds a fresh empty offline database before enabling article actions", async () => {
    await clearOfflineStorage()
    renderShell()
    await screen.findByText("Story library-a: false")
    const offline = await import("../offline/database")
    expect(await offline.getKnownLibraryEpoch()).toBe("library-a")
  })

  it("keeps consecutive restore signals and finishes on the latest library", async () => {
    const client = renderShell()
    await screen.findByText("Story library-a: false")
    act(() => {
      serverEpoch = "library-b"
      TestSource.instances[0]!.emit("library.restored")
      serverEpoch = "library-c"
      TestSource.instances[0]!.emit("library.restored")
    })
    await screen.findByText("Story library-c: false")
    const offline = await import("../offline/database")
    expect(await offline.getKnownLibraryEpoch()).toBe("library-c")
    expect(client.getQueryData(["server-status"])).toMatchObject({ library_epoch: "library-c" })
  })

  it("does not bind a late periodic status result after a restore", async () => {
    const client = renderShell()
    await screen.findByText("Story library-a: false")
    let respond!: (response: Response) => void
    let delayed = false
    fetchMock.mockImplementation((url) => {
      if (url === "/api/v1/status" && !delayed) {
        delayed = true
        return new Promise<Response>((resolve) => { respond = resolve })
      }
      return reply(url)
    })
    const refetch = client.refetchQueries({ queryKey: ["server-status"] })
    await waitFor(() => expect(respond).toBeTypeOf("function"))
    serverEpoch = "library-b"
    act(() => { TestSource.instances[0]!.emit("library.restored") })
    await screen.findByText("Story library-b: false")
    await act(async () => {
      respond(json({ status: "ready", database_ready: true, library_epoch: "library-a", capabilities: ["rss"] }))
      await refetch
    })
    const offline = await import("../offline/database")
    expect(await offline.getKnownLibraryEpoch()).toBe("library-b")
    expect(client.getQueryData(["server-status"])).toMatchObject({ library_epoch: "library-b" })
    expect(screen.getByText("Story library-b: false")).toBeInTheDocument()
  })

  it("waits for epoch binding and connects research/tasks refresh to shared cache keys", async () => {
    const client = renderShell()
    const invalidate = vi.spyOn(client, "invalidateQueries")
    await screen.findByRole("button", { name: "toggle entry star" })
    expect(TestSource.instances).toHaveLength(1)
    act(() => { TestSource.instances[0]!.emit("research.updated"); TestSource.instances[0]!.emit("tasks.updated") })
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["task-threads"] }))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["quick-tasks"] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["research"] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["research-tags"] })
  })

  it("does not apply an old live mutation response after an SSE restore", async () => {
    let respond!: (response: Response) => void
    fetchMock.mockImplementation((url, init) => init?.method === "PATCH"
      ? new Promise<Response>((resolve) => { respond = resolve }) : reply(url))
    renderShell()
    fireEvent.click(await screen.findByRole("button", { name: "toggle entry star" }))
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => call[1]?.method === "PATCH")).toBe(true))
    const patch = fetchMock.mock.calls.find((call) => call[1]?.method === "PATCH")
    expect(patch?.[1]?.body).toContain('"library_epoch":"library-a"')
    const oldGeneration = getGeneration()
    serverEpoch = "library-b"
    act(() => { TestSource.instances[0]!.emit("library.restored") })
    await screen.findByText("Story library-b: false")
    expect(getGeneration()).not.toBe(oldGeneration)
    await act(async () => { respond(json({ ...entry().state, is_starred: true })); await Promise.resolve() })
    expect(screen.getByText("Story library-b: false")).toBeInTheDocument()
    await waitFor(async () => expect(await listQuarantinedMutations()).toEqual([
      expect.objectContaining({ libraryEpoch: "library-a", patch: { is_starred: true } }),
    ]))
  })

  it("keeps a live 409 library_changed action in durable quarantine rather than only a toast", async () => {
    fetchMock.mockImplementation((url, init) => {
      if (init?.method === "PATCH") { serverEpoch = "library-b"; return Promise.resolve(json({ code: "library_changed" }, 409)) }
      return reply(url)
    })
    renderShell()
    fireEvent.click(await screen.findByRole("button", { name: "toggle entry star" }))
    await screen.findByText("Story library-b: false")
    await waitFor(async () => expect(await listQuarantinedMutations()).toEqual([
      expect.objectContaining({ entryID: "entry-1", libraryEpoch: "library-a", patch: { is_starred: true } }),
    ]))
    expect(await screen.findByRole("button", { name: /Review quarantined changes \(1\)/ })).toBeInTheDocument()
  })
})

describe("explicit offline recovery UI", () => {
  it("lists quarantined entry and state and never discards before confirmation", async () => {
    await quarantine()
    render(<OfflineRecoveryDialog onRecovered={vi.fn<() => Promise<void>>().mockResolvedValue(undefined)} />)
    fireEvent.click(await screen.findByRole("button", { name: /Review quarantined changes/ }))
    expect(screen.getByText("entry-1")).toBeInTheDocument()
    expect(screen.getByText("Starred: true")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Discard these changes" }))
    expect(await listQuarantinedMutations()).toHaveLength(1)
    expect(screen.getByText(/Permanently discard/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
    await waitFor(async () => expect(await listQuarantinedMutations()).toHaveLength(0))
  })

  it("requires recovery confirmation, rebinds only selected operations and then invokes replay", async () => {
    await quarantine()
    const recovered = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    render(<OfflineRecoveryDialog onRecovered={recovered} />)
    fireEvent.click(await screen.findByRole("button", { name: /Review quarantined changes/ }))
    fireEvent.click(screen.getByRole("button", { name: "Recover into current library" }))
    expect(await listQuarantinedMutations()).toHaveLength(1)
    expect(recovered).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }))
    await waitFor(() => expect(recovered).toHaveBeenCalledOnce())
    expect(await listQuarantinedMutations()).toHaveLength(0)
  })
})
