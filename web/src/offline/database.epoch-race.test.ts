import { IDBFactory } from "fake-indexeddb"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

beforeEach(() => { vi.resetModules(); vi.stubGlobal("indexedDB", new IDBFactory()) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it("rejects a late status response without rebinding old edits", async () => {
  const db = await import("./database")
  await db.reconcileLibraryEpoch("old")
  await db.enqueueStateMutation({ mutationID: "old-edit", entryID: "e1", patch: { is_read: true }, deviceTime: "2026-11-05T00:00:00Z", createdAt: 1, libraryEpoch: "old" })
  let resolve!: (response: Response) => void
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((done) => { resolve = done }))
  const pending = db.confirmLibraryEpoch().catch((error: unknown) => error)
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  await db.reconcileLibraryEpoch("new")
  resolve(new Response(JSON.stringify({ database_ready: true, library_epoch: "old" })))
  expect(await pending).toBeInstanceOf(Error)
  expect(await db.getKnownLibraryEpoch()).toBe("new")
  expect(await db.listQuarantinedMutations()).toEqual([expect.objectContaining({ mutationID: "old-edit", libraryEpoch: "old" })])
})

it("lets the latest concurrent reconciliation win even before IndexedDB opens", async () => {
  const db = await import("./database")
  const older = db.reconcileLibraryEpoch("old").catch((error: unknown) => error)
  const newer = db.reconcileLibraryEpoch("new")
  expect(await older).toBeInstanceOf(Error)
  await newer
  expect(await db.getKnownLibraryEpoch()).toBe("new")
})

it("rejects a stale response when another tab changes the persistent epoch", async () => {
  const firstTab = await import("./database")
  await firstTab.reconcileLibraryEpoch("old")
  const firstGeneration = firstTab.getGeneration()
  vi.resetModules()
  const otherTab = await import("./database")
  await otherTab.reconcileLibraryEpoch("old")
  let resolve!: (response: Response) => void
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((done) => { resolve = done }))
  const pending = firstTab.confirmLibraryEpoch().catch((error: unknown) => error)
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  await otherTab.reconcileLibraryEpoch("new")
  await otherTab.writeCache("new-entry", { title: "New library" })
  await otherTab.enqueueStateMutation({ mutationID: "new-edit", entryID: "e1", patch: { is_read: true }, deviceTime: "2026-11-05T00:00:00Z", createdAt: 1, libraryEpoch: "new" })
  expect(firstTab.getGeneration()).toBe(firstGeneration)
  resolve(new Response(JSON.stringify({ database_ready: true, library_epoch: "old" })))
  expect(await pending).toBeInstanceOf(Error)
  expect(await firstTab.getKnownLibraryEpoch()).toBe("new")
  expect(await otherTab.readCache("new-entry")).toEqual({ title: "New library" })
  expect(await otherTab.listQuarantinedMutations()).toEqual([])
})
