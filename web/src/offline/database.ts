import { getLibraryEpoch, LibraryAccessDeniedError } from "../api/library"
import type { EntryDetail, EntryPage, EntryState } from "../api/types"

const databaseName = "reflow-offline-v1"
const cacheStore = "cache"
const outboxStore = "outbox"
const quarantineStore = "quarantine"
const metadataStore = "metadata"
const maxCacheAge = 7 * 24 * 60 * 60 * 1000

interface LibraryMetadata { key: "library"; epoch: string | null }
interface CacheRecord<T = unknown> {
  key: string
  value: T
  updatedAt: number
  libraryEpoch: string
  firstPageKey?: string
}

export interface StateMutationRecord {
  mutationID: string
  entryID: string
  patch: Partial<Pick<EntryState, "is_read" | "is_starred" | "is_read_later">>
  deviceTime: string
  createdAt: number
  // Pre-epoch edits must never be assigned the current library implicitly.
  libraryEpoch?: string | null
}
export interface QuarantinedMutationRecord extends StateMutationRecord {
  quarantinedAt: number
  reason: "legacy" | "library_changed" | "entry_missing"
}

let generation = 0
let knownEpoch: string | null = null
let epochInitialized = false
const changeListeners = new Set<() => void>()

export function getGeneration(): number { return generation }
export function subscribeOfflineChanges(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}
function notifyOfflineChanges() { for (const listener of changeListeners) listener() }

export async function getKnownLibraryEpoch(): Promise<string | null> {
  const database = await openDatabase()
  if (!database) return knownEpoch
  const metadata = await requestPromise<LibraryMetadata | undefined>(
    database.transaction(metadataStore).objectStore(metadataStore).get("library"),
  )
  return metadata?.epoch ?? null
}

// A status response is usable only if no boundary changed while it was in flight.
export async function confirmLibraryEpoch(): Promise<string> {
  const expectedGeneration = generation
  const storedEpoch = await getKnownLibraryEpoch()
  if (expectedGeneration !== generation) throw new Error("Library changed during status request")
  let epoch: string
  try {
    epoch = await getLibraryEpoch()
  } catch (error) {
    if (error instanceof LibraryAccessDeniedError && expectedGeneration === generation) await forgetOfflineReaderAccess()
    throw error
  }
  if (expectedGeneration !== generation) throw new Error("Library changed during status request")
  await reconcileLibraryEpoch(epoch, storedEpoch)
  return epoch
}

export async function reconcileLibraryEpoch(epoch: string, expectedStoredEpoch?: string | null): Promise<{
  changed: boolean; generation: number; quarantined: number
}> {
  if (!epoch) throw new Error("Library epoch is required")
  // Fence old network completions synchronously, before asynchronous IDB work.
  const localChanged = knownEpoch !== epoch
  if (localChanged) generation++
  knownEpoch = epoch
  epochInitialized = true
  const expectedGeneration = generation
  const isCurrent = () => expectedGeneration === generation && knownEpoch === epoch
  const database = await openDatabase()
  if (!isCurrent()) throw new Error("Library changed during reconciliation")
  if (!database) return { changed: localChanged, generation, quarantined: 0 }
  const transaction = database.transaction(
    [metadataStore, cacheStore, outboxStore, quarantineStore], "readwrite",
  )
  const done = transactionComplete(transaction)
  const abortIfStale = async () => {
    if (isCurrent()) return
    transaction.abort()
    await done.catch(() => undefined)
    throw new Error("Library changed during reconciliation")
  }
  const metadata = transaction.objectStore(metadataStore)
  const previous = await requestPromise<LibraryMetadata | undefined>(metadata.get("library"))
  await abortIfStale()
  if (expectedStoredEpoch !== undefined && (previous?.epoch ?? null) !== expectedStoredEpoch) {
    transaction.abort()
    await done.catch(() => undefined)
    throw new Error("Library changed in another tab during status request")
  }
  const changed = previous?.epoch !== epoch
  if (changed) transaction.objectStore(cacheStore).clear()
  metadata.put({ key: "library", epoch } satisfies LibraryMetadata)
  const records = await requestPromise<StateMutationRecord[]>(transaction.objectStore(outboxStore).getAll())
  await abortIfStale()
  let quarantined = 0
  for (const record of records) {
    if (record.libraryEpoch === epoch) continue
    quarantineInTransaction(transaction, record, record.libraryEpoch ? "library_changed" : "legacy")
    quarantined++
  }
  await done
  if (!isCurrent()) throw new Error("Library changed during reconciliation")
  notifyOfflineChanges()
  return { changed: changed || localChanged, generation, quarantined }
}

export async function writeCache<T>(
  key: string, value: T, expectedGeneration = getGeneration(), firstPageKey?: string,
): Promise<void> {
  const database = await openDatabase()
  if (!database || expectedGeneration !== generation || !knownEpoch) return
  const epoch = knownEpoch
  const transaction = database.transaction([cacheStore, metadataStore], "readwrite")
  const done = transactionComplete(transaction)
  const metadata = await requestPromise<LibraryMetadata | undefined>(transaction.objectStore(metadataStore).get("library"))
  // The metadata guard and put are atomic even with another tab restoring.
  if (expectedGeneration === generation && metadata?.epoch === epoch) {
    transaction.objectStore(cacheStore).put({ key, value, updatedAt: Date.now(), libraryEpoch: epoch, firstPageKey } satisfies CacheRecord<T>)
  }
  await done
}

export async function readCache<T>(key: string): Promise<T | undefined> {
  const expectedGeneration = generation
  const database = await openDatabase()
  if (!database) return undefined
  const transaction = database.transaction([cacheStore, metadataStore])
  const [record, metadata] = await Promise.all([
    requestPromise<CacheRecord<T> | undefined>(transaction.objectStore(cacheStore).get(key)),
    requestPromise<LibraryMetadata | undefined>(transaction.objectStore(metadataStore).get("library")),
  ])
  if (expectedGeneration !== generation || !record || !metadata?.epoch ||
    record.libraryEpoch !== metadata.epoch || metadata.epoch !== knownEpoch ||
    Date.now() - record.updatedAt > maxCacheAge) return undefined
  return record.value
}

// Cold offline reads verify persisted metadata in the same transaction as the
// cached content. They never bind an epoch for writes or replay the outbox.
export interface OfflineArticle {
  key: string
  epoch: string
  title: string
  feedTitle: string
  updatedAt: number
}

export async function listOfflineArticles(): Promise<OfflineArticle[]> {
  const database = await openDatabase()
  if (!database) return []
  const startGeneration = generation
  const tx = database.transaction([metadataStore, cacheStore])
  const metadata = await requestPromise<LibraryMetadata | undefined>(tx.objectStore(metadataStore).get("library"))
  if (!metadata?.epoch) return []
  const articles = new Map<string, OfflineArticle>()
  const cursor = tx.objectStore(cacheStore).openCursor(IDBKeyRange.bound("entry:", "entry;", false, true))
  await new Promise<void>((resolve, reject) => {
    cursor.onerror = () => reject(cursor.error ?? new Error("Could not list cached articles"))
    cursor.onsuccess = () => {
      const current = cursor.result
      if (!current) { resolve(); return }
      const record = current.value as CacheRecord<EntryDetail>
      const entry = record.value
      if (record.libraryEpoch === metadata.epoch && Date.now() - record.updatedAt <= maxCacheAge &&
          record.updatedAt >= (articles.get(entry.id)?.updatedAt ?? 0)) {
        articles.set(entry.id, { key: record.key, epoch: record.libraryEpoch, title: entry.title,
          feedTitle: entry.feed_title, updatedAt: record.updatedAt })
      }
      current.continue()
    }
  })
  return startGeneration === generation ? [...articles.values()].sort((a,b) => b.updatedAt - a.updatedAt) : []
}

export async function readOfflineArticle(article: OfflineArticle): Promise<EntryDetail | undefined> {
  const database = await openDatabase()
  if (!database) return undefined
  const startGeneration = generation
  const tx = database.transaction([metadataStore, cacheStore])
  const [metadata, record] = await Promise.all([
    requestPromise<LibraryMetadata | undefined>(tx.objectStore(metadataStore).get("library")),
    requestPromise<CacheRecord<EntryDetail> | undefined>(tx.objectStore(cacheStore).get(article.key)),
  ])
  if (startGeneration !== generation || metadata?.epoch !== article.epoch || record?.libraryEpoch !== article.epoch ||
      Date.now() - record.updatedAt > maxCacheAge) return undefined
  return record.value
}

// Keep pending edits for a subsequent authorized session. Clear the persistent
// epoch as well, so another tab cannot re-populate this cache with a late reply.
export async function forgetOfflineReaderAccess(): Promise<void> {
  generation++
  knownEpoch = null
  epochInitialized = true
  const database = await openDatabase()
  if (database) {
    const tx = database.transaction([metadataStore, cacheStore], "readwrite")
    const done = transactionComplete(tx)
    tx.objectStore(metadataStore).delete("library")
    tx.objectStore(cacheStore).clear()
    await done
  }
  notifyOfflineChanges()
}

export async function quarantineStateMutation(record: StateMutationRecord): Promise<void> {
  const database = await openDatabase()
  if (!database) throw new Error("Offline storage is unavailable")
  const transaction = database.transaction([outboxStore, quarantineStore], "readwrite")
  const done = transactionComplete(transaction)
  quarantineInTransaction(transaction, record, record.libraryEpoch ? "library_changed" : "legacy")
  await done
  notifyOfflineChanges()
}

export async function enqueueStateMutation(record: StateMutationRecord): Promise<void> {
  const database = await openDatabase()
  if (!database) throw new Error("Offline storage is unavailable")
  const transaction = database.transaction([metadataStore, outboxStore, quarantineStore, cacheStore], "readwrite")
  const done = transactionComplete(transaction)
  const metadata = await requestPromise<LibraryMetadata | undefined>(transaction.objectStore(metadataStore).get("library"))
  if (!record.libraryEpoch || record.libraryEpoch !== metadata?.epoch) {
    quarantineInTransaction(transaction, record, record.libraryEpoch ? "library_changed" : "legacy")
  } else {
    transaction.objectStore(outboxStore).put(record)
    await updateCachedEntryState(transaction, record)
  }
  await done
  notifyOfflineChanges()
}

// Live PATCH and replay share a queue to preserve the user's action order.
let mutationQueue: Promise<unknown> = Promise.resolve()
export function queueStateMutation<T>(task: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(task, task)
  mutationQueue = run.then(() => undefined, () => undefined)
  return run
}
let activeFlush: Promise<number> | null = null
export function flushMutationOutbox(): Promise<number> {
  activeFlush ??= flushMutationOutboxInner().finally(() => { activeFlush = null })
  return activeFlush
}
async function flushMutationOutboxInner(): Promise<number> {
  const database = await openDatabase()
  if (!database) return 0
  const records = await requestPromise<StateMutationRecord[]>(database.transaction(outboxStore).objectStore(outboxStore).getAll())
  records.sort((left, right) => left.createdAt - right.createdAt)
  let completed = 0
  for (const record of records) {
    const result = await queueStateMutation(() => replayStateMutation(database, record))
    if (result === "stop") break
    if (result === "completed") completed++
  }
  return completed
}
async function replayStateMutation(database: IDBDatabase, record: StateMutationRecord): Promise<"completed" | "skip" | "stop"> {
  // Check real, uncached status inside the queue, after any live PATCH finishes.
  let epoch: string
  try {
    epoch = await confirmLibraryEpoch()
  } catch { return "stop" }
  const pending = await requestPromise<StateMutationRecord | undefined>(database.transaction(outboxStore).objectStore(outboxStore).get(record.mutationID))
  if (!pending || pending.libraryEpoch !== epoch) return "skip"
  const expectedGeneration = generation
  let response: Response
  try {
    response = await fetch(`/api/v1/entries/${encodeURIComponent(pending.entryID)}/state`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ mutation_id: pending.mutationID, device_time: pending.deviceTime, ...pending.patch, library_epoch: epoch }),
    })
  } catch { return "stop" }
  // A restore during PATCH must not remove its quarantined copy on completion.
  if (expectedGeneration !== generation) return "stop"
  if (response.ok) {
    const transaction = database.transaction([outboxStore, metadataStore], "readwrite")
    const done = transactionComplete(transaction)
    const metadata = await requestPromise<LibraryMetadata | undefined>(transaction.objectStore(metadataStore).get("library"))
    const confirmed = metadata?.epoch === epoch && expectedGeneration === generation
    if (confirmed) transaction.objectStore(outboxStore).delete(pending.mutationID)
    await done
    return confirmed ? "completed" : "stop"
  }
  if (response.status === 404 || response.status === 410) {
    await quarantineMutation(database, pending, "entry_missing")
    return "skip"
  }
  if (response.status === 409) {
    try {
      const problem = await response.json() as { code?: string }
      if (problem.code === "library_changed") {
        // Preserve even when the next status request is temporarily unavailable.
        await quarantineMutation(database, pending, "library_changed")
        await confirmLibraryEpoch()
      }
    } catch { /* The pending/quarantined record remains durable. */ }
  }
  return "stop"
}

export async function listQuarantinedMutations(): Promise<QuarantinedMutationRecord[]> {
  const database = await openDatabase()
  if (!database) return []
  const records = await requestPromise<QuarantinedMutationRecord[]>(database.transaction(quarantineStore).objectStore(quarantineStore).getAll())
  return records.sort((left, right) => left.createdAt - right.createdAt)
}

// UI must explicitly confirm. A fresh epoch must match the one shown when the
// user chose recovery; another restore must not silently retarget the decision.
export async function restoreQuarantinedMutations(mutationIDs: string[], expectedEpoch: string): Promise<void> {
  await queueStateMutation(async () => {
    const epoch = await confirmLibraryEpoch()
    if (epoch !== expectedEpoch) throw new Error("Library changed during confirmation")
    const database = await openDatabase()
    if (!database) throw new Error("Offline storage is unavailable")
    const transaction = database.transaction([quarantineStore, outboxStore, metadataStore], "readwrite")
    const done = transactionComplete(transaction)
    const metadata = await requestPromise<LibraryMetadata | undefined>(transaction.objectStore(metadataStore).get("library"))
    if (metadata?.epoch !== expectedEpoch) {
      await done
      throw new Error("Library changed during confirmation")
    }
    const quarantine = transaction.objectStore(quarantineStore)
    for (const id of mutationIDs) {
      const record = await requestPromise<QuarantinedMutationRecord | undefined>(quarantine.get(id))
      if (!record) continue
      // New IDs avoid a restored server's old idempotency receipts.
      transaction.objectStore(outboxStore).put({
        mutationID: crypto.randomUUID(), entryID: record.entryID, patch: record.patch,
        deviceTime: record.deviceTime, createdAt: record.createdAt, libraryEpoch: epoch,
      } satisfies StateMutationRecord)
      quarantine.delete(id)
    }
    await done
    notifyOfflineChanges()
  })
}
export async function discardQuarantinedMutations(mutationIDs: string[]): Promise<void> {
  const database = await openDatabase()
  if (!database) throw new Error("Offline storage is unavailable")
  const transaction = database.transaction(quarantineStore, "readwrite")
  const done = transactionComplete(transaction)
  for (const id of mutationIDs) transaction.objectStore(quarantineStore).delete(id)
  await done
  notifyOfflineChanges()
}

export type LibraryRefreshReason = "reconnect" | "restore"

export async function beginLibraryRefresh(reason: LibraryRefreshReason): Promise<void> {
  if (reason === "reconnect") {
    // Fence in-flight responses; reconcileLibraryEpoch clears persisted articles
    // only if the server confirms that a different library is now active.
    generation++
    return
  }
  await forgetOfflineReaderAccess()
  if (typeof caches !== "undefined") await caches.delete("reflow-entry-api")
}
// Pairing is a deliberate account/device switch, unlike a library restore.
export async function clearOfflineStorage(): Promise<void> {
  generation++
  knownEpoch = null
  epochInitialized = true
  const database = await openDatabase()
  if (database) {
    const transaction = database.transaction([cacheStore, outboxStore, quarantineStore, metadataStore], "readwrite")
    const done = transactionComplete(transaction)
    for (const storeName of [cacheStore, outboxStore, quarantineStore, metadataStore]) transaction.objectStore(storeName).clear()
    await done
  }
  notifyOfflineChanges()
  if (typeof caches !== "undefined") await caches.delete("reflow-entry-api")
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem("reflow-device-token")
      localStorage.removeItem("reflow-daily-digest")
    }
  } catch { /* Blocked storage; the server-side device token is already revoked. */ }
}

export function entryPageCacheKey(scopeKey: string, query: string, cursor?: string, variant = "") {
  return `entries:${scopeKey}:${query.trim()}:${cursor ?? "first"}:${variant}`
}
export function entryDetailCacheKey(entryID: string, variant = "") {
  return variant ? `entry:${entryID}:${variant}` : `entry:${entryID}`
}
async function updateCachedEntryState(transaction: IDBTransaction, mutation: StateMutationRecord) {
  const store = transaction.objectStore(cacheStore)
  const records = await requestPromise<Array<CacheRecord<EntryPage | Record<string, unknown>>>>(store.getAll())
  const { entryID, patch, deviceTime } = mutation
  const deltas = new Map<string, { feedID: string; delta: number }>()
  for (const record of records) {
    if (record.libraryEpoch !== mutation.libraryEpoch) continue
    if (record.key.startsWith("entries:")) {
      const page = record.value as EntryPage
      let changed = false
      const items = page.items.map((entry) => {
        if (entry.id !== entryID) return entry
        changed = true
        if (patch.is_read !== undefined && patch.is_read !== entry.state.is_read) {
          deltas.set(record.firstPageKey ?? record.key, { feedID: entry.feed_id, delta: patch.is_read ? -1 : 1 })
        }
        return { ...entry, state: { ...entry.state, ...patch, updated_at: deviceTime } }
      })
      if (changed) {
        page.items = items
        store.put({ ...record, updatedAt: Date.now() })
      }
    } else if (record.key === entryDetailCacheKey(entryID) || record.key.startsWith(`${entryDetailCacheKey(entryID)}:`)) {
      const entry = record.value as { state?: EntryState }
      if (entry.state) store.put({ ...record,
        value: { ...entry, state: { ...entry.state, ...patch, updated_at: deviceTime } }, updatedAt: Date.now(),
      })
    }
  }
  // A change on any cached page affects only its own filtered first-page summary.
  for (const record of records) {
    if (record.libraryEpoch !== mutation.libraryEpoch) continue
    const change = deltas.get(record.key)
    if (!change) continue
    const source = (record.value as EntryPage).source_counts?.find(item => item.feed_id === change.feedID)
    if (!source) continue
    source.unread = Math.max(0, Math.min(source.total, source.unread + change.delta))
    store.put({ ...record, updatedAt: Date.now() })
  }
}
function quarantineInTransaction(transaction: IDBTransaction, record: StateMutationRecord, reason: QuarantinedMutationRecord["reason"]) {
  transaction.objectStore(quarantineStore).put({ ...record, reason, quarantinedAt: Date.now() } satisfies QuarantinedMutationRecord)
  transaction.objectStore(outboxStore).delete(record.mutationID)
}
async function quarantineMutation(database: IDBDatabase, record: StateMutationRecord, reason: QuarantinedMutationRecord["reason"]) {
  const transaction = database.transaction([outboxStore, quarantineStore], "readwrite")
  const done = transactionComplete(transaction)
  const pending = await requestPromise<StateMutationRecord | undefined>(transaction.objectStore(outboxStore).get(record.mutationID))
  if (pending) quarantineInTransaction(transaction, pending, reason)
  await done
  notifyOfflineChanges()
}

let databasePromise: Promise<IDBDatabase | null> | undefined
function openDatabase(): Promise<IDBDatabase | null> {
  if (!("indexedDB" in globalThis)) return Promise.resolve(null)
  databasePromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 2)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(cacheStore)) database.createObjectStore(cacheStore, { keyPath: "key" })
      if (!database.objectStoreNames.contains(outboxStore)) {
        const store = database.createObjectStore(outboxStore, { keyPath: "mutationID" })
        store.createIndex("createdAt", "createdAt")
      }
      if (!database.objectStoreNames.contains(quarantineStore)) database.createObjectStore(quarantineStore, { keyPath: "mutationID" })
      if (!database.objectStoreNames.contains(metadataStore)) database.createObjectStore(metadataStore, { keyPath: "key" })
      // Atomically quarantine all unbound v1 edits and remove unbound cache.
      const transaction = request.transaction!
      transaction.objectStore(cacheStore).clear()
      const cursor = transaction.objectStore(outboxStore).openCursor()
      cursor.onsuccess = () => {
        if (!cursor.result) return
        quarantineInTransaction(transaction, cursor.result.value as StateMutationRecord, "legacy")
        cursor.result.continue()
      }
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); databasePromise = undefined }
      resolve(request.result)
    }
    request.onerror = () => reject(request.error ?? new Error("Could not open offline database"))
  }).then(async (database) => {
    const metadata = await requestPromise<LibraryMetadata | undefined>(database.transaction(metadataStore).objectStore(metadataStore).get("library"))
    if (!epochInitialized) {
      knownEpoch = metadata?.epoch ?? null
      epochInitialized = true
    }
    return database
  }).catch((error: unknown) => { databasePromise = undefined; throw error })
  return databasePromise
}
function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error("Offline transaction failed"))
    transaction.onabort = () => reject(transaction.error ?? new Error("Offline transaction aborted"))
  })
}
function requestPromise<T>(request: EventTarget & { readonly result: unknown; readonly error: DOMException | null }): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result as T), { once: true })
    request.addEventListener("error", () => reject(request.error ?? new Error("Offline request failed")), { once: true })
  })
}
