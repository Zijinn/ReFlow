import { IDBFactory } from "fake-indexeddb"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

beforeEach(() => { vi.resetModules(); vi.stubGlobal("indexedDB", new IDBFactory()) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each(["list", "detail"])("fences late %s cache writes across restoration", async (kind) => {
  const db = await import("../offline/database")
  const api = await import("./client")
  await db.reconcileLibraryEpoch("old")
  const scope = { kind: "all", title: "All feeds" } as const
  const key = kind === "list" ? db.entryPageCacheKey(JSON.stringify(scope), "", undefined, "en") : db.entryDetailCacheKey("e1", "en")
  const writes = vi.spyOn(db, "writeCache")
  let resolve!: (response: Response) => void
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((done) => { resolve = done }))
  const pending = kind === "list" ? api.listEntries({ scope, query: "", aiLanguage: "en" }) : api.getEntry("e1", "en")
  await db.reconcileLibraryEpoch("new")
  await db.writeCache(key, { title: "current" })
  resolve(new Response(JSON.stringify({ title: "stale" })))
  await pending
  await writes.mock.results.at(-1)?.value
  expect(await db.readCache(key)).toEqual({ title: "current" })

  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ title: "fresh" })))
  await (kind === "list" ? api.listEntries({ scope, query: "", aiLanguage: "en" }) : api.getEntry("e1", "en"))
  await writes.mock.results.at(-1)?.value
  expect(await db.readCache(key)).toEqual({ title: "fresh" })
})
