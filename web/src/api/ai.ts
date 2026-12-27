import type {
  AIChatSession,
  AIOperation,
  AIProfile,
  AIProvider,
  AIProviderID,
  AIResearchStartResponse,
  AIResult,
  AIUsage,
  Job,
  ListResponse,
} from "./types"

import { request } from "./http"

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
  input: Pick<CreateAIProfileInput, "provider" | "endpoint" | "allow_private_network"> & {
    profile_id?: string
    api_key?: string
  },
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

export function getAIChat(sessionID: string, signal?: AbortSignal): Promise<AIChatSession> {
  return request<AIChatSession>(`/api/v1/ai/chats/${encodeURIComponent(sessionID)}`, { signal })
}
