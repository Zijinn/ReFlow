import { QueryClient } from "@tanstack/react-query"
import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let events: typeof import("./libraryEvents")
let offline: typeof import("../offline/database")
class TestSource extends EventTarget {
  readyState = 1
  close = vi.fn()
  emit(name: string) { this.dispatchEvent(new Event(name)) }
}

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal("indexedDB", new IDBFactory())
  vi.stubGlobal("IDBKeyRange", IDBKeyRange)
  vi.stubGlobal("EventSource", { CLOSED: 2 })
  events = await import("./libraryEvents")
  offline = await import("../offline/database")
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe("library SSE cache contract", () => {
  it("debounces research updates and invalidates the real shared task and quick-task keys", async () => {
    vi.useFakeTimers()
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, "invalidateQueries")
    const source = new TestSource()
    const cleanup = events.listenLibraryEvents(source as unknown as EventSource, client, vi.fn(), vi.fn())
    source.emit("research.updated")
    source.emit("research.updated")
    source.emit("tasks.updated")
    source.emit("tasks.updated")
    expect(invalidate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(invalidate.mock.calls.map((call) => call[0]?.queryKey)).toEqual([
      ["research"], ["research-tags"], ["task-threads"], ["quick-tasks"],
    ])
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ["tasks"] })
    cleanup()
  })

  it("runs all-domain recovery on restored/reconnect, not the first SSE open, and cleans listeners", async () => {
    vi.useFakeTimers()
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, "invalidateQueries")
    const boundary = vi.fn()
    const state = vi.fn()
    const source = new TestSource()
    const cleanup = events.listenLibraryEvents(source as unknown as EventSource, client, boundary, state)
    source.emit("open")
    expect(boundary).not.toHaveBeenCalled()
    source.emit("error")
    expect(state).toHaveBeenLastCalledWith("reconnecting")
    source.emit("open")
    source.emit("library.restored")
    expect(boundary).toHaveBeenCalledTimes(2)
    source.emit("research.updated")
    cleanup()
    await vi.advanceTimersByTimeAsync(500)
    source.emit("library.restored")
    expect(boundary).toHaveBeenCalledTimes(2)
    expect(invalidate).not.toHaveBeenCalled()
    expect(source.close).toHaveBeenCalledOnce()
  })

  it("fences late cache returns and resets every domain on restore, while retaining old edits", async () => {
    const client = new QueryClient()
    const domains = ["entries", "entry", "subscriptions", "folders", "tags", "research", "research-tags", "task-threads", "quick-tasks", "preferences", "ai-results", "ai-chat", "ai-profiles", "sync-accounts", "annotations", "devices", "job", "server-status"]
    for (const key of domains) client.setQueryData([key], { old: true })
    await offline.reconcileLibraryEpoch("old-library")
    await offline.enqueueStateMutation({ mutationID: "old-edit", entryID: "same-entry", patch: { is_read: true }, deviceTime: "2026-07-17T01:00:00Z", createdAt: 1, libraryEpoch: "old-library" })
    const oldGeneration = offline.getGeneration()
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ database_ready: true, library_epoch: "restored-library" })))
    const boundary = events.refreshLibraryBoundary(client)
    expect(offline.getGeneration()).not.toBe(oldGeneration)
    await offline.writeCache("entry:same-entry", { old: true }, oldGeneration)
    expect(await boundary).toBe("restored-library")
    for (const key of domains) expect(client.getQueryData([key])).toBeUndefined()
    expect(await offline.readCache("entry:same-entry")).toBeUndefined()
    expect(await offline.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "old-edit", libraryEpoch: "old-library" })])
  })
})
