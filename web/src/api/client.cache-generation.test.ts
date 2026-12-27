import { IDBFactory } from "fake-indexeddb"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal("indexedDB", new IDBFactory())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(["list", "detail"])("fences late %s cache writes across restoration", async (kind) => {
  const db = await import("../offline/database")
  const api = await import("./client")
  await db.reconcileLibraryEpoch("old")
  const scope = { kind: "all", title: "All feeds" } as const
  const key =
    kind === "list"
      ? db.entryPageCacheKey(JSON.stringify(scope), "", undefined, "en")
      : db.entryDetailCacheKey("e1", "en")
  const writes = vi.spyOn(db, "writeCache")
  let resolve!: (response: Response) => void
  vi.spyOn(globalThis, "fetch").mockImplementation(
    () =>
      new Promise<Response>((done) => {
        resolve = done
      }),
  )
  const pending =
    kind === "list"
      ? api.listEntries({ scope, query: "", aiLanguage: "en" })
      : api.getEntry("e1", "en")
  await db.reconcileLibraryEpoch("new")
  await db.writeCache(key, { title: "current" })
  resolve(new Response(JSON.stringify({ title: "stale" })))
  await pending
  await writes.mock.results.at(-1)?.value
  expect(await db.readCache(key)).toEqual({ title: "current" })

  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ title: "fresh" })))
  await (kind === "list"
    ? api.listEntries({ scope, query: "", aiLanguage: "en" })
    : api.getEntry("e1", "en"))
  await writes.mock.results.at(-1)?.value
  expect(await db.readCache(key)).toEqual({ title: "fresh" })
})

it.each(["list", "detail"])(
  "uses the offline %s only for a network failure in the same library",
  async (kind) => {
    const db = await import("../offline/database")
    const api = await import("./client")
    const scope = { kind: "all", title: "All feeds" } as const
    const key =
      kind === "list"
        ? db.entryPageCacheKey(JSON.stringify(scope), "", undefined, "zh")
        : db.entryDetailCacheKey("e2", "zh")
    const load = (signal?: AbortSignal) =>
      kind === "list"
        ? api.listEntries({ scope, query: "", aiLanguage: "zh" }, signal)
        : api.getEntry("e2", "zh", signal)
    await db.reconcileLibraryEpoch("today")
    await db.writeCache(key, { title: "offline" })
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"))
    const reads = vi.spyOn(db, "readCache")
    await expect(load()).resolves.toEqual({ title: "offline" })

    const controller = new AbortController()
    const cancelled = load(controller.signal)
    controller.abort()
    await expect(cancelled).rejects.toThrow("offline")
    fetchMock.mockRejectedValueOnce(new DOMException("cancelled", "AbortError"))
    await expect(load()).rejects.toMatchObject({ name: "AbortError" })
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Denied", request_id: "abc" }), { status: 403 }),
    )
    await expect(load()).rejects.toMatchObject({
      name: "APIError",
      requestID: "abc",
      status: 403,
      message: "Denied",
    })
    fetchMock.mockResolvedValueOnce(new Response("{"))
    await expect(load()).rejects.toMatchObject({ name: "SyntaxError" })
    expect(reads).toHaveBeenCalledTimes(1)

    let rejectRequest!: (error: Error) => void
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((_, reject) => {
          rejectRequest = reject
        }),
    )
    const previous = load()
    await db.reconcileLibraryEpoch("next")
    await db.writeCache(key, { title: "different library" })
    rejectRequest(new TypeError("lost connection"))
    await expect(previous).rejects.toThrow("lost connection")
    expect(reads).toHaveBeenCalledTimes(1)
  },
)
