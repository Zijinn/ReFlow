import type {
  AIChatSession,
  AIOperation,
  AIProfile,
  AIProvider,
  AIProviderID,
  AIResearchStartResponse,
  AIResult,
  AIUsage,
  EntryDetail,
  EntryPage,
  EntryState,
  Device,
  Feed,
  Folder,
  Job,
  LibraryScope,
  ListResponse,
  ServerStatus,
  Subscription,
  SyncAccount,
  SyncCredentials,
  SyncProvider,
  SyncProviderID,
  Rule,
  SavedFilter,
  Tag,
  ViewMode,
  ZoteroSaveResult,
  ZoteroStatus,
  EntryZoteroStatus,
  ResearchKind,
  ResearchPaper,
  ResearchPaperPatch,
  ResearchTag,
  TaskAssignment,
  TaskItem,
  TaskLayer,
  TaskStep,
  TaskThread,
  QuickTask,
  DidaSyncResult,
  DidaSyncStatus,
  RemindersSyncResult,
  RemindersSyncStatus,
  RemindersSyncDirection,
} from "./types"
import { entryDetailCacheKey, entryPageCacheKey, getGeneration, readCache, writeCache } from "../offline/database"
import { desktopPlatform } from "../lib/desktop"
import type { ReaderAnnotation } from "../lib/annotations"
import type { TaskOutline } from "../lib/taskOutline"

interface Problem {
  title?: string
  detail?: string
  code?: string
  request_id?: string
}

export class APIError extends Error {
  readonly status: number
  readonly code?: string
  readonly requestID?: string

  constructor(status: number, message: string, problem?: Problem) {
    super(message)
    this.name = "APIError"
    this.status = status
    this.code = problem?.code
    this.requestID = problem?.request_id
  }
}

// Device auth travels in the HttpOnly `reflow_device` cookie. Remove the old
// readable copy so an XSS cannot lift a long-lived bearer token from localStorage.
try {
  if (typeof localStorage !== "undefined") localStorage.removeItem("reflow-device-token")
} catch {
  // Storage can be blocked for opaque origins; the cookie still authenticates.
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set("Accept", "application/json")
  if (init.body && typeof init.body === "string") headers.set("Content-Type", "application/json")
  const response = await fetch(path, { ...init, headers, credentials: "same-origin" })
  if (!response.ok) {
    let problem: Problem | undefined
    try {
      problem = (await response.json()) as Problem
    } catch {
      problem = undefined
    }
    throw new APIError(
      response.status,
      problem?.detail ?? problem?.title ?? `Request failed with status ${response.status}`,
      problem,
    )
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export async function pairDevice(input: {
  code: string
  name: string
  platform: Device["platform"]
}): Promise<Device> {
  const response = await request<{ device: Device; token: string }>("/api/v1/devices/pair", {
    method: "POST",
    body: JSON.stringify(input),
  })
  return response.device
}

export function listDevices(signal?: AbortSignal): Promise<ListResponse<Device>> {
  return request<ListResponse<Device>>("/api/v1/devices", { signal })
}

export function createPairingCode(): Promise<{ code: string; expires_at: string }> {
  return request<{ code: string; expires_at: string }>("/api/v1/devices/pairing-code", {
    method: "POST",
  })
}

export function revokeDevice(deviceID: string): Promise<void> {
  return request<void>(`/api/v1/devices/${encodeURIComponent(deviceID)}`, { method: "DELETE" })
}

export interface CreateSyncAccountInput {
  provider: SyncProviderID
  name: string
  endpoint: string
  credentials: SyncCredentials
  enabled?: boolean
  allow_private_network: boolean
  sync_interval_minutes: number
}

export type UpdateSyncAccountInput = Partial<
  Pick<
    SyncAccount,
    "name" | "endpoint" | "enabled" | "allow_private_network" | "sync_interval_minutes"
  >
> & { credentials?: SyncCredentials }

export interface TestSyncConnectionInput {
  account_id?: string
  provider: SyncProviderID
  endpoint: string
  credentials: SyncCredentials
  allow_private_network: boolean
}

export interface SyncConnectionTestResult {
  ok: boolean
  endpoint: string
}

export function listSyncProviders(signal?: AbortSignal): Promise<ListResponse<SyncProvider>> {
  return request<ListResponse<SyncProvider>>("/api/v1/sync/providers", { signal })
}

export function listSyncAccounts(signal?: AbortSignal): Promise<ListResponse<SyncAccount>> {
  return request<ListResponse<SyncAccount>>("/api/v1/sync/accounts", { signal })
}

export function createSyncAccount(input: CreateSyncAccountInput): Promise<SyncAccount> {
  return request<SyncAccount>("/api/v1/sync/accounts", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateSyncAccount(
  accountID: string,
  patch: UpdateSyncAccountInput,
): Promise<SyncAccount> {
  return request<SyncAccount>(`/api/v1/sync/accounts/${encodeURIComponent(accountID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function testSyncConnection(
  input: TestSyncConnectionInput,
): Promise<SyncConnectionTestResult> {
  return request<SyncConnectionTestResult>("/api/v1/sync/accounts/test", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function deleteSyncAccount(accountID: string): Promise<void> {
  return request<void>(`/api/v1/sync/accounts/${encodeURIComponent(accountID)}`, {
    method: "DELETE",
  })
}

export function runSyncAccount(
  accountID: string,
  mode: "auto" | "push" | "pull" = "auto",
): Promise<Job> {
  return request<Job>(`/api/v1/sync/accounts/${encodeURIComponent(accountID)}/sync?mode=${mode}`, {
    method: "POST",
  })
}

export interface CreateAIProfileInput {
  provider: AIProviderID
  name: string
  endpoint: string
  model: string
  api_key: string
  settings: { temperature?: number }
  allow_private_network: boolean
  remote_content_approved: boolean
  is_default: boolean
}

export interface AIStartResponse {
  cached: boolean
  result?: AIResult
  job?: Job
}

export function listAIProviders(signal?: AbortSignal): Promise<ListResponse<AIProvider>> {
  return request<ListResponse<AIProvider>>("/api/v1/ai/providers", { signal })
}

export function listAIModels(
  input: Pick<CreateAIProfileInput, "provider" | "endpoint" | "allow_private_network"> & { profile_id?: string; api_key?: string },
  signal: AbortSignal,
): Promise<{ items: string[] }> {
  return request("/api/v1/ai/models", { method: "POST", body: JSON.stringify(input), signal })
}

export function listAIProfiles(signal?: AbortSignal): Promise<ListResponse<AIProfile>> {
  return request<ListResponse<AIProfile>>("/api/v1/ai/profiles", { signal })
}

export function createAIProfile(input: CreateAIProfileInput): Promise<AIProfile> {
  return request<AIProfile>("/api/v1/ai/profiles", { method: "POST", body: JSON.stringify(input) })
}

export function updateAIProfile(
  profileID: string,
  patch: Partial<
    Pick<
      AIProfile,
      | "name"
      | "endpoint"
      | "model"
      | "enabled"
      | "allow_private_network"
      | "remote_content_approved"
      | "is_default"
    >
  > & { api_key?: string; settings?: { temperature?: number } },
): Promise<AIProfile> {
  return request<AIProfile>(`/api/v1/ai/profiles/${encodeURIComponent(profileID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteAIProfile(profileID: string): Promise<void> {
  return request<void>(`/api/v1/ai/profiles/${encodeURIComponent(profileID)}`, { method: "DELETE" })
}

export function getAIUsage(signal?: AbortSignal): Promise<AIUsage> {
  return request<AIUsage>("/api/v1/ai/usage", { signal })
}

export function listAIResults(
  entryID: string,
  signal?: AbortSignal,
): Promise<ListResponse<AIResult>> {
  return request<ListResponse<AIResult>>(
    `/api/v1/entries/${encodeURIComponent(entryID)}/ai-results`,
    { signal },
  )
}

export function runAIOperation(
  entryID: string,
  operation: AIOperation,
  profileID: string,
  language: string,
): Promise<AIStartResponse> {
  const pathOperation = operation === "key_points" ? "key-points" : operation
  return request<AIStartResponse>(
    `/api/v1/entries/${encodeURIComponent(entryID)}/ai/${pathOperation}`,
    {
      method: "POST",
      body: JSON.stringify({ profile_id: profileID, language }),
    },
  )
}

export function startAIChat(
  entryID: string,
  profileID: string,
  sessionID: string | undefined,
  message: string,
): Promise<{ job: Job; session: AIChatSession }> {
  return request<{ job: Job; session: AIChatSession }>(
    `/api/v1/entries/${encodeURIComponent(entryID)}/ai-chat`,
    {
      method: "POST",
      body: JSON.stringify({ profile_id: profileID, session_id: sessionID, message }),
    },
  )
}

export function startAILibraryChat(
  entryIDs: string[],
  profileID: string,
  sessionID: string | undefined,
  message: string,
): Promise<{ job: Job; session: AIChatSession }> {
  return request<{ job: Job; session: AIChatSession }>("/api/v1/ai/library-chat", {
    method: "POST",
    body: JSON.stringify({
      entry_ids: entryIDs,
      profile_id: profileID,
      session_id: sessionID,
      message,
    }),
  })
}

/**
 * How many ids the AI chat endpoints accept. The server takes 1..20 and dedupes,
 * so a longer selection is capped here rather than sent and rejected — which
 * means "N 条在上下文" can read as "everything is in context" when it isn't.
 * Exported so the panel can say so out loud when the cap is what's being shown.
 */
export const AI_CONTEXT_CAP = 20

/**
 * The workbench asks questions about research papers, not RSS entries, so it
 * cannot go through `startAILibraryChat` (which validates against entry
 * content). Async like the other chat endpoints: 202 -> poll `getJob` -> read
 * the answer from `getAIChat(session.id)`.
 */
export function startAIPaperChat(input: {
  paperIDs: string[]
  profileID?: string
  sessionID?: string
  message: string
}): Promise<AIResearchStartResponse> {
  return request<AIResearchStartResponse>("/api/v1/ai/paper-chat", {
    method: "POST",
    body: JSON.stringify({
      // The endpoint takes 1..20 ids and dedupes server-side; cap here so a
      // long tab list never turns into a 400.
      paper_ids: input.paperIDs.slice(0, AI_CONTEXT_CAP),
      ...(input.profileID ? { profile_id: input.profileID } : {}),
      ...(input.sessionID ? { session_id: input.sessionID } : {}),
      message: input.message,
    }),
  })
}

/**
 * One-shot daily progress briefing over the whole workspace. Each call opens a
 * fresh session holding exactly one assistant message, so its session id must
 * never be fed back into a chat.
 */
export function startAIDailyDigest(input: {
  profileID?: string
  language?: string
}): Promise<AIResearchStartResponse> {
  return request<AIResearchStartResponse>("/api/v1/ai/daily-digest", {
    method: "POST",
    body: JSON.stringify({
      ...(input.profileID ? { profile_id: input.profileID } : {}),
      ...(input.language ? { language: input.language } : {}),
    }),
  })
}

/**
 * Synchronous bibliographic metadata extraction for one pasted reference
 * (e.g. a GB/T 7714 citation). Not a job: the server answers inline and only
 * returns whitelisted fields — anything the model could not ground in the raw
 * text is omitted. An unusable model answer surfaces as a 422 APIError with
 * code `ai_metadata_unparseable`.
 */
export interface AIMetadataFill {
  title?: string
  authors?: string[]
  journal?: string
  year?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
}

export function fillMetadataWithAI(profileID: string, raw: string): Promise<AIMetadataFill> {
  return request<AIMetadataFill>("/api/v1/ai/metadata-fill", {
    method: "POST",
    body: JSON.stringify({ profile_id: profileID, raw }),
  })
}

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

export function getAIChat(sessionID: string, signal?: AbortSignal): Promise<AIChatSession> {
  return request<AIChatSession>(`/api/v1/ai/chats/${encodeURIComponent(sessionID)}`, { signal })
}

export interface ResearchRecord {
  id: string
  paper_id: string
  kind: "idea" | "source" | "version" | "submission" | "review"
  title: string
  body: string
  reference: string
  entry_id: string
  created_at: string
}

interface TrashItem {
  id: string
  title: string
  kind: string
  deleted_at: string
}

interface Difference { table: string; local: number; remote: number; changed: number }

export function previewDifferences(account: string, signal?: AbortSignal) {
  return request<ListResponse<Difference>>(`/api/v1/sync/accounts/${encodeURIComponent(account)}/differences`, { signal, cache: "no-store" })
}

export function listRecords(signal?: AbortSignal) {
  return request<ListResponse<ResearchRecord>>("/api/v1/research/records", { signal })
}

export function addRecord(record: Omit<ResearchRecord, "id" | "created_at">) {
  return request<ResearchRecord>("/api/v1/research/records", { method: "POST", body: JSON.stringify(record) })
}

export function deleteRecord(id: string) {
  return request<void>(`/api/v1/research/records/${encodeURIComponent(id)}`, { method: "DELETE" })
}

export function listTrash(signal?: AbortSignal) {
  return request<ListResponse<TrashItem>>("/api/v1/research/trash", { signal })
}

export function resolveTrash(id: string, restore: boolean) {
  return request<void>(`/api/v1/research/trash/${encodeURIComponent(id)}${restore ? "/restore" : ""}`, { method: restore ? "POST" : "DELETE" })
}

export function listResearchPapers(
  kind: ResearchKind,
  signal?: AbortSignal,
): Promise<ListResponse<ResearchPaper>> {
  return request<ListResponse<ResearchPaper>>(
    `/api/v1/research/papers?kind=${encodeURIComponent(kind)}`,
    { signal },
  )
}

export function createResearchPaper(input: {
  kind: ResearchKind
  title?: string
  authors?: string[]
}): Promise<ResearchPaper> {
  return request<ResearchPaper>("/api/v1/research/papers", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateResearchPaper(
  paperID: string,
  patch: ResearchPaperPatch,
): Promise<ResearchPaper> {
  return request<ResearchPaper>(`/api/v1/research/papers/${encodeURIComponent(paperID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteResearchPaper(paperID: string): Promise<void> {
  return request<void>(`/api/v1/research/papers/${encodeURIComponent(paperID)}`, {
    method: "DELETE",
  })
}

export function reorderResearchPapers(kind: ResearchKind, paperIDs: string[]): Promise<void> {
  return request<void>("/api/v1/research/papers/reorder", {
    method: "POST",
    body: JSON.stringify({ kind, paper_ids: paperIDs }),
  })
}

export function moveResearchPaper(paperID: string, kind: ResearchKind): Promise<ResearchPaper> {
  return request<ResearchPaper>(`/api/v1/research/papers/${encodeURIComponent(paperID)}/move`, {
    method: "POST",
    body: JSON.stringify({ kind }),
  })
}

export function fetchResearchCitation(paperID: string): Promise<ResearchPaper> {
  return request<ResearchPaper>(
    `/api/v1/research/papers/${encodeURIComponent(paperID)}/citation`,
    { method: "POST" },
  )
}

/** Research tag palette, ordered by position ascending. */
export function listResearchTags(signal?: AbortSignal): Promise<{ tags: ResearchTag[] }> {
  return request<{ tags: ResearchTag[] }>("/api/v1/research/tags", { signal })
}

/**
 * 400 when the name is empty or over 40 chars; 409 on a duplicate name.
 * `color` is one of the eight badge tints and it is left out of the body
 * entirely unless the caller picked one, so a plain create stores the server's
 * `""` default ("auto" = tint derived from the palette index).
 */
export async function createResearchTag(name: string, color?: string): Promise<ResearchTag> {
  const response = await request<{ tag: ResearchTag }>("/api/v1/research/tags", {
    method: "POST",
    body: JSON.stringify(color === undefined ? { name } : { name, color }),
  })
  return response.tag
}

/**
 * 404 for an unknown id; 409 on a duplicate name. Every field follows the PATCH
 * contract: omitted leaves the stored value alone. `color: ""` puts the tag back
 * on the index-derived tint; `color_enabled` is the row-head switch. The server's
 * duplicate check excludes the tag itself, so a colour-only write that re-sends
 * the current name is a no-op rename.
 */
export async function updateResearchTag(
  tagID: string,
  patch: { name?: string; color?: string; color_enabled?: boolean },
): Promise<ResearchTag> {
  const response = await request<{ tag: ResearchTag }>(
    `/api/v1/research/tags/${encodeURIComponent(tagID)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  )
  return response.tag
}

/** Deleting a tag only unlinks it from every paper; the papers survive. */
export function deleteResearchTag(tagID: string): Promise<void> {
  return request<void>(`/api/v1/research/tags/${encodeURIComponent(tagID)}`, {
    method: "DELETE",
  })
}

/**
 * Palette order IS priority order, so the whole palette goes up every time: the
 * server assigns `position` from the array index and skips unknown ids while
 * still counting their slot. 204 with an empty body; more than 500 ids is a 400.
 */
export function reorderResearchTags(
  tagIDs: string[],
  signal?: AbortSignal,
): Promise<void> {
  return request<void>("/api/v1/research/tags/reorder", {
    method: "POST",
    body: JSON.stringify({ tag_ids: tagIDs }),
    signal,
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

export interface EntryQuery {
  scope: LibraryScope
  query: string
  cursor?: string
  limit?: number
  aiLanguage?: string
}

export function listEntries(input: EntryQuery, signal?: AbortSignal): Promise<EntryPage> {
  const generation = getGeneration()
  const params = new URLSearchParams({ limit: String(input.limit ?? 30) })
  if (input.cursor) params.set("cursor", input.cursor)
  const scopeFilters = libraryScopeFilters(input.scope)
  for (const [key, value] of Object.entries(scopeFilters)) params.set(key, value)
  if (input.query.trim()) params.set("query", input.query.trim())
  if (input.aiLanguage) params.set("ai_language", input.aiLanguage)
  const scopeKey = JSON.stringify(scopeFilters.since ? [input.scope, scopeFilters.since] : input.scope)
  const cacheKey = entryPageCacheKey(scopeKey, input.query, input.cursor, input.aiLanguage)
  const firstPageKey = scopeFilters.since && input.cursor
    ? entryPageCacheKey(scopeKey, input.query, undefined, input.aiLanguage)
    : undefined
  return request<EntryPage>(`/api/v1/entries?${params.toString()}`, { signal })
    .then((page) => {
      void writeCache(cacheKey, page, generation, firstPageKey)
      return page
    })
    .catch(async (error: unknown) => {
      if (error instanceof APIError) throw error
      const cached = await readCache<EntryPage>(cacheKey)
      if (cached) return cached
      throw error
    })
}

export async function getEntry(
  entryID: string,
  aiLanguage: string,
  signal?: AbortSignal,
): Promise<EntryDetail> {
  const generation = getGeneration()
  const cacheKey = entryDetailCacheKey(entryID, aiLanguage)
  try {
    const params = new URLSearchParams({ ai_language: aiLanguage })
    const entry = await request<EntryDetail>(
      `/api/v1/entries/${encodeURIComponent(entryID)}?${params.toString()}`,
      { signal },
    )
    void writeCache(cacheKey, entry, generation)
    return entry
  } catch (error) {
    if (error instanceof APIError) throw error
    const cached = await readCache<EntryDetail>(cacheKey)
    if (cached) return cached
    throw error
  }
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
      return { feed_id: scope.id }
    case "folder":
      return { folder_id: scope.id }
    case "tag":
      return { tag_id: scope.id }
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
  const response = await fetch("/api/v1/imports/opml", {
    method: "POST",
    headers,
    credentials: "same-origin",
    body,
  })
  if (!response.ok) {
    const problem = (await response.json().catch(() => undefined)) as Problem | undefined
    throw new APIError(response.status, problem?.detail ?? "OPML import failed", problem)
  }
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
  const response = await fetch("/api/v1/restore", {
    method: "POST",
    headers,
    credentials: "same-origin",
    body,
  })
  if (!response.ok) {
    const problem = (await response.json().catch(() => undefined)) as Problem | undefined
    throw new APIError(response.status, problem?.detail ?? "Backup restore failed", problem)
  }
}

export async function downloadFile(path: string, filename: string): Promise<void> {
  const headers = new Headers()
  const response = await fetch(path, { headers, credentials: "same-origin" })
  if (!response.ok) {
    const problem = (await response.json().catch(() => undefined)) as Problem | undefined
    throw new APIError(response.status, problem?.detail ?? "Download failed", problem)
  }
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

/* ── 长任务（/api/v1/tasks）────────────────────────────────────────────
   读只有一把：`listTaskThreads` 一次返回整棵嵌套树，每个派生字段（层的
   `unlocked`、任务的 `progress`/`status`、五档 `stats`）都在服务端算好。
   写之后一律让 ["task-threads"] 失效重取，不在前端拼这棵树——派生口径只有
   一份才不会漂。 */

/** 整棵长任务树：每条主线带着它的层、任务（含全部指派与步）和统计。 */
export function listTaskThreads(signal?: AbortSignal): Promise<ListResponse<TaskThread>> {
  return request<ListResponse<TaskThread>>("/api/v1/tasks/threads", { signal })
}

export function importTaskOutline(input: {
  import_id: string
  outline: TaskOutline
  map_markdown: string
}): Promise<TaskThread> {
  return request<TaskThread>("/api/v1/tasks/import", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function createTaskThread(input: { name: string }): Promise<TaskThread> {
  return request<TaskThread>("/api/v1/tasks/threads", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateTaskThread(
  threadID: string,
  patch: { name?: string; position?: number; archived?: boolean; map_markdown?: string },
): Promise<void> {
  return request<void>(`/api/v1/tasks/threads/${encodeURIComponent(threadID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteTaskThread(threadID: string): Promise<void> {
  return request<void>(`/api/v1/tasks/threads/${encodeURIComponent(threadID)}`, {
    method: "DELETE",
  })
}

/** 新建层：名字可以不给，服务端按第几层落默认名。 */
export function createTaskLayer(threadID: string, name?: string): Promise<TaskLayer> {
  return request<TaskLayer>(`/api/v1/tasks/threads/${encodeURIComponent(threadID)}/layers`, {
    method: "POST",
    body: JSON.stringify(name === undefined ? {} : { name }),
  })
}

export function updateTaskLayer(
  layerID: string,
  patch: { name?: string; position?: number; forced_unlock?: boolean },
): Promise<void> {
  return request<void>(`/api/v1/tasks/layers/${encodeURIComponent(layerID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteTaskLayer(layerID: string): Promise<void> {
  return request<void>(`/api/v1/tasks/layers/${encodeURIComponent(layerID)}`, { method: "DELETE" })
}

/** 收口这一层：这一层的每颗卡一并收口，并解开下一层。 */
export function closeTaskLayer(layerID: string): Promise<TaskLayer> {
  return request<TaskLayer>(`/api/v1/tasks/layers/${encodeURIComponent(layerID)}/close`, {
    method: "POST",
  })
}

/** 新建任务：`layer_id` 决定它先落在哪一层；不给由服务端挑第一个未锁的层。 */
export function createTaskItem(
  threadID: string,
  input: { title?: string; layer_id?: string },
): Promise<TaskItem> {
  return request<TaskItem>(`/api/v1/tasks/threads/${encodeURIComponent(threadID)}/items`, {
    method: "POST",
    body: JSON.stringify(input),
  })
}

/**
 * `paper_id: null` 是显式取消关联，必须原样发出去（省略字段才是"不碰它"），
 * 所以调用方传 `null` 时这里不能过滤掉。
 */
export function updateTaskItem(
  itemID: string,
  patch: { title?: string; notes?: string; position?: number; paper_id?: string | null },
): Promise<void> {
  return request<void>(`/api/v1/tasks/items/${encodeURIComponent(itemID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteTaskItem(itemID: string): Promise<void> {
  return request<void>(`/api/v1/tasks/items/${encodeURIComponent(itemID)}`, { method: "DELETE" })
}

/** 主线内任务顺序：数组下标就是新的 position。 */
export function reorderTaskItems(threadID: string, itemIDs: string[]): Promise<void> {
  return request<void>(
    `/api/v1/tasks/threads/${encodeURIComponent(threadID)}/items/reorder`,
    { method: "POST", body: JSON.stringify({ item_ids: itemIDs }) },
  )
}

/** 把一条已有任务再放进一层——这就是卡上那颗「跨 N 层」药丸的来源。 */
export function createTaskAssignment(
  itemID: string,
  input: { layer_id: string; start_date?: string; due_date?: string },
): Promise<TaskAssignment> {
  return request<TaskAssignment>(`/api/v1/tasks/items/${encodeURIComponent(itemID)}/assignments`, {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateTaskAssignment(
  assignmentID: string,
  patch: { start_date?: string; due_date?: string; position?: number },
): Promise<void> {
  return request<void>(`/api/v1/tasks/assignments/${encodeURIComponent(assignmentID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

/** 删掉一条指派＝把这一颗卡从这一层摘走；任务本身还在别的层里。 */
export function deleteTaskAssignment(assignmentID: string): Promise<void> {
  return request<void>(`/api/v1/tasks/assignments/${encodeURIComponent(assignmentID)}`, {
    method: "DELETE",
  })
}

/** 一键收口这一颗卡：本层指派的步全部完成。 */
export function completeTaskAssignment(assignmentID: string): Promise<TaskAssignment> {
  return request<TaskAssignment>(
    `/api/v1/tasks/assignments/${encodeURIComponent(assignmentID)}/complete`,
    { method: "POST" },
  )
}

export function createTaskStep(assignmentID: string, name: string): Promise<TaskStep> {
  return request<TaskStep>(`/api/v1/tasks/assignments/${encodeURIComponent(assignmentID)}/steps`, {
    method: "POST",
    body: JSON.stringify({ name }),
  })
}

export function updateTaskStep(
  stepID: string,
  patch: { name?: string; done?: boolean; position?: number },
): Promise<void> {
  return request<void>(`/api/v1/tasks/steps/${encodeURIComponent(stepID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteTaskStep(stepID: string): Promise<void> {
  return request<void>(`/api/v1/tasks/steps/${encodeURIComponent(stepID)}`, { method: "DELETE" })
}


/* ── 即时任务（/api/v1/tasks/quick）────────────────────────────────────
   扁平任务：只有标题、备注、日期窗口和完成时间，没有层与步。时间线和
   即时任务列表共用这一份读模型。 */

export function listQuickTasks(signal?: AbortSignal, archived = false): Promise<ListResponse<QuickTask>> {
  return request<ListResponse<QuickTask>>(`/api/v1/tasks/quick${archived ? "?archived=true" : ""}`, { signal })
}

export function createQuickTask(input: {
  title: string
  notes?: string
  tags?: string[]
  start_date?: string
  due_date?: string
  paper_id?: string | null
}): Promise<QuickTask> {
  return request<QuickTask>("/api/v1/tasks/quick", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateQuickTask(
  quickTaskID: string,
  patch: {
    title?: string
    notes?: string
    tags?: string[]
    start_date?: string
    due_date?: string
    paper_id?: string | null
    completed?: boolean
    archived?: false
    position?: number
  },
): Promise<QuickTask> {
  return request<QuickTask>(`/api/v1/tasks/quick/${encodeURIComponent(quickTaskID)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteQuickTask(quickTaskID: string): Promise<void> {
  return request<void>(`/api/v1/tasks/quick/${encodeURIComponent(quickTaskID)}`, {
    method: "DELETE",
  })
}

export function getDidaSyncStatus(): Promise<DidaSyncStatus> {
  return request<DidaSyncStatus>("/api/v1/tasks/dida")
}

export function pushTasksToDida(): Promise<DidaSyncResult> {
  return request<DidaSyncResult>("/api/v1/tasks/dida/push", { method: "POST" })
}

export function pullTasksFromDida(): Promise<DidaSyncResult> {
  return request<DidaSyncResult>("/api/v1/tasks/dida/pull", { method: "POST" })
}

export function getRemindersSyncStatus(): Promise<RemindersSyncStatus> {
  return request<RemindersSyncStatus>("/api/v1/tasks/reminders")
}

export function syncTasksWithReminders(
  direction: RemindersSyncDirection,
  dryRun = false,
): Promise<RemindersSyncResult> {
  const query = new URLSearchParams({ direction })
  if (dryRun) query.set("dry_run", "true")
  return request<RemindersSyncResult>(`/api/v1/tasks/reminders/sync?${query.toString()}`, {
    method: "POST",
  })
}
