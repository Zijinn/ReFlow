import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { EntryPage } from "../api/types"
import type { StateMutationRecord } from "./database"

let database: typeof import("./database")
let serverEpoch: string
let fetchMock: import("vitest").MockInstance<typeof fetch>
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const mutation = (id: string, createdAt = 1, libraryEpoch: string | null = "library-a"): StateMutationRecord => ({
  mutationID: id, entryID: "entry-1", patch: { is_starred: true },
  deviceTime: "2026-07-17T01:00:00Z", createdAt, libraryEpoch,
})
const page: EntryPage = {
  next_cursor: null,
  items: [{
    id: "entry-1", feed_id: "feed-1", feed_title: "Feed", canonical_url: "https://example.com/one",
    title: "One", author: null, summary: null, published_at: "2026-07-17T00:00:00Z",
    discovered_at: "2026-07-17T00:00:00Z", lead_image_url: null, tag_ids: [],
    state: { is_read: false, is_starred: false, is_read_later: false, updated_at: "2026-07-17T00:00:00Z" },
  }],
}

beforeEach(async () => {
  vi.resetModules()
  // New in-memory factory per test: never open the browser's real storage.
  vi.stubGlobal("indexedDB", new IDBFactory())
  vi.stubGlobal("IDBKeyRange", IDBKeyRange)
  serverEpoch = "library-a"
  fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((url) => Promise.resolve(
    url === "/api/v1/status" ? json({ database_ready: true, library_epoch: serverEpoch }) : json({}),
  ))
  database = await import("./database")
  await database.reconcileLibraryEpoch(serverEpoch)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const patches = () => fetchMock.mock.calls.filter((call) => call[1]?.method === "PATCH")

describe("epoch-bound offline reading database", () => {
  it("updates cached state and replays once with a real epoch check and epoch body", async () => {
    const key = database.entryPageCacheKey("today", "")
    await database.writeCache(key, page)
    await database.enqueueStateMutation(mutation("once"))
    expect((await database.readCache<EntryPage>(key))?.items[0]?.state.is_starred).toBe(true)
    expect(await database.flushMutationOutbox()).toBe(1)
    expect(patches()).toHaveLength(1)
    expect(patches()[0]?.[1]?.body).toContain('"library_epoch":"library-a"')
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/v1/status")
    expect(await database.flushMutationOutbox()).toBe(0)
    expect(patches()).toHaveLength(1)
  })

  it("updates only the matching offline summary for read changes on later pages", async () => {
    const key = database.entryPageCacheKey("today", "")
    const other = database.entryPageCacheKey("today", "unrelated")
    const next = database.entryPageCacheKey("today", "", "page2")
    const summary = {
      items: [], next_cursor: "page2",
      source_counts: [{ feed_id: "feed-1", title: "Feed", total: 65, unread: 65 }],
    }
    await database.writeCache(key, summary)
    await database.writeCache(other, summary)
    await database.writeCache(next, page, database.getGeneration(), key)
    for (const id of ["read", "duplicate"]) {
      await database.enqueueStateMutation({ ...mutation(id), patch: { is_read: true } })
    }
    expect((await database.readCache<EntryPage>(key))?.source_counts?.[0]?.unread).toBe(64)
    expect((await database.readCache<EntryPage>(other))?.source_counts?.[0]?.unread).toBe(65)
    expect((await database.readCache<EntryPage>(next))?.items[0]?.state.is_read).toBe(true)
  })

  it("preserves same-epoch creation ordering and coalesces overlapping flushes", async () => {
    await database.enqueueStateMutation(mutation("later", 2))
    await database.enqueueStateMutation(mutation("earlier", 1))
    expect(await Promise.all([database.flushMutationOutbox(), database.flushMutationOutbox()])).toEqual([2, 2])
    expect(patches()).toHaveLength(2)
    expect(patches()[0]?.[1]?.body).toContain('"mutation_id":"earlier"')
    expect(patches()[1]?.[1]?.body).toContain('"mutation_id":"later"')
  })

  it("checks status only after the serial live mutation and never replays across a restore", async () => {
    let release!: () => void
    const live = database.queueStateMutation(() => new Promise<void>((resolve) => { release = resolve }))
    await database.enqueueStateMutation(mutation("behind-live"))
    const flush = database.flushMutationOutbox()
    serverEpoch = "library-b"
    expect(fetchMock).not.toHaveBeenCalled()
    release()
    await live
    expect(await flush).toBe(0)
    expect(patches()).toHaveLength(0)
    expect(await database.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "behind-live", libraryEpoch: "library-a", reason: "library_changed" })])
  })

  it("quarantines old outbox, clears cache and rejects old in-flight cache writes", async () => {
    const oldGeneration = database.getGeneration()
    await database.writeCache("entry:entry-1", { title: "old" }, oldGeneration)
    await database.enqueueStateMutation(mutation("old-edit"))
    await database.reconcileLibraryEpoch("library-b")
    await database.writeCache("entry:entry-1", { title: "late old response" }, oldGeneration)
    expect(await database.readCache("entry:entry-1")).toBeUndefined()
    await database.writeCache("entry:entry-1", { title: "new" }, database.getGeneration())
    expect(await database.readCache("entry:entry-1")).toEqual({ title: "new" })
    expect(await database.listQuarantinedMutations()).toHaveLength(1)
  })

  it("fences cache writes synchronously on restore while preserving queued edits", async () => {
    const oldGeneration = database.getGeneration()
    await database.enqueueStateMutation(mutation("saved"))
    const clearing = database.beginLibraryRefresh("restore")
    expect(database.getGeneration()).not.toBe(oldGeneration)
    await database.writeCache("entry:entry-1", { title: "old" }, oldGeneration)
    await clearing
    expect(await database.readCache("entry:entry-1")).toBeUndefined()
    expect(await database.flushMutationOutbox()).toBe(1)
  })

  it("keeps a replay quarantined when restore races its successful response", async () => {
    await database.enqueueStateMutation(mutation("in-flight"))
    let respond!: (response: Response) => void
    let started!: () => void
    const patchStarted = new Promise<void>((resolve) => { started = resolve })
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method !== "PATCH") return json({ database_ready: true, library_epoch: "library-a" })
      started()
      return new Promise<Response>((resolve) => { respond = resolve })
    })
    const flush = database.flushMutationOutbox()
    await patchStarted
    await database.reconcileLibraryEpoch("library-b")
    respond(json({}))
    expect(await flush).toBe(0)
    expect(await database.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "in-flight" })])
  })

  it("retains a 409 library_changed operation even if the follow-up status request fails", async () => {
    await database.enqueueStateMutation(mutation("conflict"))
    let statusCalls = 0
    fetchMock.mockImplementation((_url, init) => {
      if (init?.method === "PATCH") return Promise.resolve(json({ code: "library_changed" }, 409))
      if (++statusCalls > 1) return Promise.reject(new TypeError("offline"))
      return Promise.resolve(json({ database_ready: true, library_epoch: "library-a" }))
    })
    expect(await database.flushMutationOutbox()).toBe(0)
    expect(await database.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "conflict", reason: "library_changed" })])
  })

  it.each([403, 409, 422, 500])("keeps unsuccessful %i replays durable", async (status) => {
    await database.enqueueStateMutation(mutation("retry"))
    fetchMock.mockImplementation((_url, init) => Promise.resolve(init?.method === "PATCH"
      ? json({ code: "other" }, status) : json({ database_ready: true, library_epoch: "library-a" })))
    expect(await database.flushMutationOutbox()).toBe(0)
    fetchMock.mockImplementation((_url, init) => Promise.resolve(init?.method === "PATCH"
      ? json({}) : json({ database_ready: true, library_epoch: "library-a" })))
    expect(await database.flushMutationOutbox()).toBe(1)
  })

  it("keeps unavailable/auth-required status from allowing unsafe replay", async () => {
    await database.enqueueStateMutation(mutation("auth-required"))
    fetchMock.mockResolvedValue(json({ database_ready: true, library_epoch: "library-a", device_auth_required: true, device_authenticated: false }))
    expect(await database.flushMutationOutbox()).toBe(0)
    expect(patches()).toHaveLength(0)
    fetchMock.mockResolvedValue(json({ database_ready: true, library_epoch: "library-a" }))
    expect(await database.flushMutationOutbox()).toBe(1)
  })

  it("quarantines legacy enqueues and keeps missing entries for explicit review", async () => {
    await database.enqueueStateMutation(mutation("unbound", 1, null))
    await database.enqueueStateMutation(mutation("missing", 2))
    fetchMock.mockImplementation((_url, init) => Promise.resolve(init?.method === "PATCH"
      ? json({}, 404) : json({ database_ready: true, library_epoch: "library-a" })))
    expect(await database.flushMutationOutbox()).toBe(0)
    expect(await database.listQuarantinedMutations()).toEqual([
      expect.objectContaining({ mutationID: "unbound", reason: "legacy" }),
      expect.objectContaining({ mutationID: "missing", reason: "entry_missing" }),
    ])
  })

  it("persists quarantine across reload and explicitly recovers with new mutation IDs", async () => {
    await database.enqueueStateMutation(mutation("old-id"))
    serverEpoch = "library-b"
    await database.reconcileLibraryEpoch(serverEpoch)
    vi.resetModules()
    database = await import("./database")
    expect(await database.getKnownLibraryEpoch()).toBe("library-b")
    expect(await database.listQuarantinedMutations()).toHaveLength(1)
    await database.restoreQuarantinedMutations(["old-id"], "library-b")
    expect(await database.listQuarantinedMutations()).toHaveLength(0)
    expect(await database.flushMutationOutbox()).toBe(1)
    expect(patches()[0]?.[1]?.body).toContain('"library_epoch":"library-b"')
    expect(patches()[0]?.[1]?.body).not.toContain('"mutation_id":"old-id"')
  })

  it("rejects recovery into a library changed during confirmation and discards only selected edits", async () => {
    await database.quarantineStateMutation(mutation("one"))
    await database.quarantineStateMutation(mutation("two", 2))
    serverEpoch = "library-b"
    await expect(database.restoreQuarantinedMutations(["one"], "library-a")).rejects.toThrow("Library changed")
    expect(await database.listQuarantinedMutations()).toHaveLength(2)
    await database.discardQuarantinedMutations(["one"])
    expect(await database.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "two" })])
  })

  it("rejects stale cache and mutation writes after another tab changes persistent epoch", async () => {
    const firstTab = database
    const oldGeneration = firstTab.getGeneration()
    await firstTab.writeCache("entry:entry-1", { title: "old" }, oldGeneration)
    vi.resetModules()
    const otherTab = await import("./database")
    await otherTab.reconcileLibraryEpoch("library-b")
    await otherTab.writeCache("entry:entry-1", { title: "new" })
    expect(firstTab.getGeneration()).toBe(oldGeneration)
    await firstTab.writeCache("entry:entry-1", { title: "late old" }, oldGeneration)
    expect(await firstTab.readCache("entry:entry-1")).toBeUndefined()
    expect(await otherTab.readCache("entry:entry-1")).toEqual({ title: "new" })
    await firstTab.enqueueStateMutation(mutation("stale-tab"))
    expect(await otherTab.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "stale-tab", libraryEpoch: "library-a" })])
  })

  it("atomically migrates a v1 outbox into persistent quarantine without adopting its old cache", async () => {
    // A separate fake factory contains an actual v1 schema before the new client opens it.
    vi.stubGlobal("indexedDB", new IDBFactory())
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("reflow-offline-v1", 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore("cache", { keyPath: "key" }).put({ key: "entry:entry-1", value: "legacy", updatedAt: Date.now() })
        const outbox = request.result.createObjectStore("outbox", { keyPath: "mutationID" })
        const legacy = { ...mutation("legacy") }
        delete legacy.libraryEpoch
        outbox.put(legacy)
      }
      request.onsuccess = () => { request.result.close(); resolve() }
      request.onerror = () => reject(request.error ?? new Error("Could not create fake legacy database"))
    })
    vi.resetModules()
    database = await import("./database")
    await database.reconcileLibraryEpoch("library-a")
    expect(await database.readCache("entry:entry-1")).toBeUndefined()
    expect(await database.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "legacy", reason: "legacy" })])
    expect(await database.flushMutationOutbox()).toBe(0)
    expect(patches()).toHaveLength(0)
  })
})

it("opens a saved article after a cold offline start without enabling replay", async () => {
  const detail = { ...page.items[0]!, sanitized_html: "<p>Cached text</p>", readability_html: null }
  await database.writeCache(database.entryDetailCacheKey(detail.id, "English"), detail)
  vi.resetModules()
  const cold = await import("./database")
  const [article] = await cold.listOfflineArticles()
  expect(article?.title).toBe(detail.title)
  expect(await cold.readOfflineArticle(article!)).toEqual(detail)
  expect(patches()).toHaveLength(0)
  await cold.forgetOfflineReaderAccess()
  expect(await cold.listOfflineArticles()).toEqual([])
  expect(await cold.readOfflineArticle(article!)).toBeUndefined()
})
