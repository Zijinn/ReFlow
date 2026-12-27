import type {
  EntryDetail,
  EntryPage,
  EntryState,
  Feed,
  Folder,
  Job,
  LibraryScope,
  ListResponse,
  ServerStatus,
  Subscription,
  Rule,
  SavedFilter,
  Tag,
  ViewMode,
  ZoteroSaveResult,
  ZoteroStatus,
  EntryZoteroStatus,
} from "./types"
import {
  entryDetailCacheKey,
  entryPageCacheKey,
  getGeneration,
  readCache,
  writeCache,
} from "../offline/database"
import { desktopPlatform } from "../lib/desktop"
import type { ReaderAnnotation } from "../lib/annotations"

import { APIError, checkedResponse, request } from "./http"

// Keep the public client imports stable for the reader, desktop and tests.
export { APIError } from "./http"
export * from "./sync"
export * from "./ai"
export * from "./research"
export * from "./tasks"

export function getZoteroStatus(signal?: AbortSignal): Promise<ZoteroStatus> {
  return request<ZoteroStatus>("/api/v1/integrations/zotero/status", { signal })
}

export function getEntryZoteroStatus(
  entryID: string,
  signal?: AbortSignal,
): Promise<EntryZoteroStatus> {
  return request<EntryZoteroStatus>(`/api/v1/entries/${encodeURIComponent(entryID)}/zotero`, {
    signal,
  })
}

export function saveEntryToZotero(entryID: string): Promise<ZoteroSaveResult> {
  return request<ZoteroSaveResult>(`/api/v1/entries/${encodeURIComponent(entryID)}/zotero`, {
    method: "POST",
  })
}

export function getJob(jobID: string, signal?: AbortSignal): Promise<Job> {
  return request<Job>(`/api/v1/jobs/${encodeURIComponent(jobID)}`, { signal })
}

export function cancelJob(jobID: string): Promise<Job> {
  return request<Job>(`/api/v1/jobs/${encodeURIComponent(jobID)}/cancel`, { method: "POST" })
}

export function getServerStatus(signal?: AbortSignal): Promise<ServerStatus> {
  return request<ServerStatus>("/api/v1/status", { signal, cache: "no-store" })
}

export function listSubscriptions(signal?: AbortSignal): Promise<ListResponse<Subscription>> {
  return request<ListResponse<Subscription>>("/api/v1/subscriptions", { signal })
}

export function listFolders(signal?: AbortSignal): Promise<ListResponse<Folder>> {
  return request<ListResponse<Folder>>("/api/v1/folders", { signal })
}

export function createFolder(input: { name: string; parent_id?: string | null }): Promise<Folder> {
  return request<Folder>("/api/v1/folders", { method: "POST", body: JSON.stringify(input) })
}

export function updateFolder(
  folderID: string,
  patch: { name?: string; parent_id?: string | null; position?: number },
): Promise<Folder> {
  return request<Folder>(`/api/v1/folders/${encodeURIComponent(folderID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteFolder(folderID: string): Promise<void> {
  return request<void>(`/api/v1/folders/${encodeURIComponent(folderID)}`, { method: "DELETE" })
}

export function listTags(signal?: AbortSignal): Promise<ListResponse<Tag>> {
  return request<ListResponse<Tag>>("/api/v1/tags", { signal })
}

export function createTag(input: { name: string; color?: string | null }): Promise<Tag> {
  return request<Tag>("/api/v1/tags", { method: "POST", body: JSON.stringify(input) })
}

export function deleteTag(tagID: string): Promise<void> {
  return request<void>(`/api/v1/tags/${encodeURIComponent(tagID)}`, { method: "DELETE" })
}

export function listRules(signal?: AbortSignal): Promise<ListResponse<Rule>> {
  return request<ListResponse<Rule>>("/api/v1/rules", { signal })
}

export function createRule(input: {
  name: string
  enabled?: boolean
  priority?: number
  conditions: Record<string, unknown>
  actions: Record<string, unknown>
}): Promise<Rule> {
  return request<Rule>("/api/v1/rules", { method: "POST", body: JSON.stringify(input) })
}

export function deleteRule(ruleID: string): Promise<void> {
  return request<void>(`/api/v1/rules/${encodeURIComponent(ruleID)}`, { method: "DELETE" })
}

export function listSavedFilters(signal?: AbortSignal): Promise<ListResponse<SavedFilter>> {
  return request<ListResponse<SavedFilter>>("/api/v1/saved-filters", { signal })
}

export function createSavedFilter(input: {
  name: string
  query: Record<string, unknown>
}): Promise<SavedFilter> {
  return request<SavedFilter>("/api/v1/saved-filters", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function deleteSavedFilter(filterID: string): Promise<void> {
  return request<void>(`/api/v1/saved-filters/${encodeURIComponent(filterID)}`, {
    method: "DELETE",
  })
}

// Network failures can use a local copy from the same library. A cancelled
// selection, a malformed response or an HTTP error must never resurrect it.
async function cachedEntry<T extends EntryDetail | EntryPage>(
  path: string,
  key: string,
  signal?: AbortSignal,
  firstPageKey?: string,
): Promise<T> {
  const generation = getGeneration()
  try {
    const value = await request<T>(path, { signal })
    void writeCache(key, value, generation, firstPageKey)
    return value
  } catch (error) {
    // Errors from the native fetch implementation may belong to a different realm.
    const name = (error as { name?: unknown } | null)?.name
    if (
      error instanceof APIError ||
      name === "SyntaxError" ||
      name === "AbortError" ||
      signal?.aborted ||
      generation !== getGeneration()
    ) {
      throw error
    }
    const cached = await readCache<T>(key)
    if (!cached || signal?.aborted || generation !== getGeneration()) throw error
    return cached
  }
}

export interface EntryQuery {
  scope: LibraryScope
  query: string
  cursor?: string
  limit?: number
  aiLanguage?: string
}

export function listEntries(input: EntryQuery, signal?: AbortSignal): Promise<EntryPage> {
  const params = new URLSearchParams({ limit: String(input.limit ?? 30) })
  if (input.cursor) params.set("cursor", input.cursor)
  const scopeFilters = libraryScopeFilters(input.scope)
  for (const [key, value] of Object.entries(scopeFilters)) params.set(key, value)
  if (input.query.trim()) params.set("query", input.query.trim())
  if (input.aiLanguage) params.set("ai_language", input.aiLanguage)
  const scopeKey = JSON.stringify(
    scopeFilters.since ? [input.scope, scopeFilters.since] : input.scope,
  )
  const cacheKey = entryPageCacheKey(scopeKey, input.query, input.cursor, input.aiLanguage)
  const firstPageKey =
    scopeFilters.since && input.cursor
      ? entryPageCacheKey(scopeKey, input.query, undefined, input.aiLanguage)
      : undefined
  return cachedEntry<EntryPage>(
    `/api/v1/entries?${params.toString()}`,
    cacheKey,
    signal,
    firstPageKey,
  )
}

export function getEntry(
  entryID: string,
  aiLanguage: string,
  signal?: AbortSignal,
): Promise<EntryDetail> {
  const params = new URLSearchParams({ ai_language: aiLanguage })
  return cachedEntry<EntryDetail>(
    `/api/v1/entries/${encodeURIComponent(entryID)}?${params.toString()}`,
    entryDetailCacheKey(entryID, aiLanguage),
    signal,
  )
}

export function updateEntryState(
  entryID: string,
  patch: Partial<Pick<EntryState, "is_read" | "is_starred" | "is_read_later">>,
  mutationID: string = crypto.randomUUID(),
  deviceTime = new Date().toISOString(),
  libraryEpoch?: string,
): Promise<EntryState> {
  return request<EntryState>(`/api/v1/entries/${encodeURIComponent(entryID)}/state`, {
    method: "PATCH",
    body: JSON.stringify({
      mutation_id: mutationID,
      device_time: deviceTime,
      library_epoch: libraryEpoch,
      ...patch,
    }),
  })
}

export function setEntryTags(entryID: string, tagIDs: string[]): Promise<{ tag_ids: string[] }> {
  return request<{ tag_ids: string[] }>(`/api/v1/entries/${encodeURIComponent(entryID)}/tags`, {
    method: "PUT",
    body: JSON.stringify({ tag_ids: tagIDs }),
  })
}

interface ServerAnnotation {
  id: string
  entry_id: string
  style: ReaderAnnotation["style"]
  quote: string
  prefix: string
  suffix: string
  note: string
  created_at: string
  updated_at: string
}

function toReaderAnnotation(annotation: ServerAnnotation): ReaderAnnotation {
  return {
    id: annotation.id,
    entryID: annotation.entry_id,
    style: annotation.style,
    quote: annotation.quote,
    prefix: annotation.prefix,
    suffix: annotation.suffix,
    note: annotation.note,
    createdAt: annotation.created_at,
  }
}

export async function listEntryAnnotations(
  entryID: string,
  signal?: AbortSignal,
): Promise<ReaderAnnotation[]> {
  const response = await request<ListResponse<ServerAnnotation>>(
    `/api/v1/entries/${encodeURIComponent(entryID)}/annotations`,
    { signal },
  )
  return response.items.map(toReaderAnnotation)
}

export async function createEntryAnnotation(
  entryID: string,
  input: {
    style: ReaderAnnotation["style"]
    quote: string
    prefix: string
    suffix: string
    note?: string
  },
): Promise<ReaderAnnotation> {
  const created = await request<ServerAnnotation>(
    `/api/v1/entries/${encodeURIComponent(entryID)}/annotations`,
    { method: "POST", body: JSON.stringify(input) },
  )
  return toReaderAnnotation(created)
}

export async function updateEntryAnnotation(
  entryID: string,
  annotationID: string,
  patch: { style?: ReaderAnnotation["style"]; note?: string },
): Promise<ReaderAnnotation> {
  const updated = await request<ServerAnnotation>(
    `/api/v1/entries/${encodeURIComponent(entryID)}/annotations/${encodeURIComponent(annotationID)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
  )
  return toReaderAnnotation(updated)
}

export function deleteEntryAnnotation(entryID: string, annotationID: string): Promise<void> {
  return request<void>(
    `/api/v1/entries/${encodeURIComponent(entryID)}/annotations/${encodeURIComponent(annotationID)}`,
    { method: "DELETE" },
  )
}

export function listPreferences(signal?: AbortSignal): Promise<{ items: Record<string, unknown> }> {
  return request<{ items: Record<string, unknown> }>("/api/v1/preferences", { signal })
}

export function putPreference(key: string, value: unknown): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`/api/v1/preferences/${encodeURIComponent(key)}`, {
    method: "PUT",
    body: JSON.stringify(value),
  })
}

export function addFeed(input: { url: string; folder_id?: string | null }): Promise<Feed> {
  return request<Feed>("/api/v1/feeds", { method: "POST", body: JSON.stringify(input) })
}

export function deleteFeed(feedID: string): Promise<void> {
  return request<void>(`/api/v1/feeds/${encodeURIComponent(feedID)}`, { method: "DELETE" })
}

export function refreshFeed(feedID: string): Promise<Job> {
  return request<Job>(`/api/v1/feeds/${encodeURIComponent(feedID)}/refresh`, { method: "POST" })
}

export function fetchReadability(entryID: string): Promise<Job> {
  return request<Job>(`/api/v1/entries/${encodeURIComponent(entryID)}/readability`, {
    method: "POST",
  })
}

export function updateFeed(
  feedID: string,
  patch: {
    folder_id?: string | null
    title_override?: string | null
    view_mode?: ViewMode
    refresh_policy?: Subscription["refresh_policy"]
    refresh_interval_minutes?: number
    supplement_enabled?: boolean
    position?: number
  },
): Promise<Subscription> {
  return request<Subscription>(`/api/v1/feeds/${encodeURIComponent(feedID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function markEntriesRead(scope: LibraryScope, query = ""): Promise<{ updated: number }> {
  const filters = libraryScopeFilters(scope)
  if (query.trim()) filters.query = query.trim()
  return request<{ updated: number }>("/api/v1/entries/mark-read", {
    method: "POST",
    body: JSON.stringify(filters),
  })
}

function libraryScopeFilters(scope: LibraryScope): Record<string, string> {
  switch (scope.kind) {
    case "today":
      return { since: startOfToday().toISOString() }
    case "unread":
      return { state: "unread" }
    case "literature":
      return { content_kind: "literature" }
    case "saved":
      return { state: "starred" }
    case "feed":
      return { feed_id: scope.id, ...(scope.state ? { state: scope.state } : {}) }
    case "folder":
      return { folder_id: scope.id, ...(scope.state ? { state: scope.state } : {}) }
    case "tag":
      return { tag_id: scope.id, ...(scope.state ? { state: scope.state } : {}) }
    case "filter": {
      const filters: Record<string, string> = {}
      for (const key of ["feed_id", "folder_id", "tag_id", "query", "since"] as const) {
        const value = scope.query[key]
        if (typeof value === "string" && value.trim()) filters[key] = value.trim()
      }
      const state = scope.query.state
      if (state === "all" || state === "unread" || state === "starred" || state === "read_later")
        filters.state = state
      return filters
    }
    case "all":
      return {}
  }
}

export async function importOPML(file: File): Promise<Job> {
  const headers = new Headers({ "Content-Type": "application/xml; charset=utf-8" })
  const body = await file.text()
  const response = await checkedResponse(
    "/api/v1/imports/opml",
    { method: "POST", headers, body },
    "OPML import failed",
  )
  return (await response.json()) as Job
}

export const MAX_BACKUP_BYTES = 500 * 1024 * 1024

export async function restoreBackup(file: File): Promise<void> {
  if (file.size > MAX_BACKUP_BYTES) {
    throw new APIError(413, "Backup file is larger than 500 MiB")
  }
  const headers = new Headers({ "Content-Type": "application/json" })
  // Wails' native scheme bridge requires text; ordinary browsers upload the File directly.
  const body = desktopPlatform() || location.protocol === "wails:" ? await file.text() : file
  await checkedResponse(
    "/api/v1/restore",
    { method: "POST", headers, body },
    "Backup restore failed",
  )
}

export async function downloadFile(path: string, filename: string): Promise<void> {
  const response = await checkedResponse(path, { headers: new Headers() }, "Download failed")
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function startOfToday(): Date {
  const value = new Date()
  value.setHours(0, 0, 0, 0)
  return value
}
