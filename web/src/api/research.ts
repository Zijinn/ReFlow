import type {
  ListResponse,
  ResearchKind,
  ResearchPaper,
  ResearchPaperPatch,
  ResearchTag,
} from "./types"

import { request } from "./http"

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

export function listRecords(signal?: AbortSignal) {
  return request<ListResponse<ResearchRecord>>("/api/v1/research/records", { signal })
}

export function addRecord(record: Omit<ResearchRecord, "id" | "created_at">) {
  return request<ResearchRecord>("/api/v1/research/records", {
    method: "POST",
    body: JSON.stringify(record),
  })
}

export function deleteRecord(id: string) {
  return request<void>(`/api/v1/research/records/${encodeURIComponent(id)}`, { method: "DELETE" })
}

export function listTrash(signal?: AbortSignal) {
  return request<ListResponse<TrashItem>>("/api/v1/research/trash", { signal })
}

export function resolveTrash(id: string, restore: boolean) {
  return request<void>(
    `/api/v1/research/trash/${encodeURIComponent(id)}${restore ? "/restore" : ""}`,
    { method: restore ? "POST" : "DELETE" },
  )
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
  return request<ResearchPaper>(`/api/v1/research/papers/${encodeURIComponent(paperID)}/citation`, {
    method: "POST",
  })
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
export function reorderResearchTags(tagIDs: string[], signal?: AbortSignal): Promise<void> {
  return request<void>("/api/v1/research/tags/reorder", {
    method: "POST",
    body: JSON.stringify({ tag_ids: tagIDs }),
    signal,
  })
}
