import type { QueryClient } from "@tanstack/react-query"
import type { AIProfile, AIResult, ListResponse } from "../api/types"

export function formatAIResult(result: AIResult) {
  if (result.operation !== "academic_tags") return result.result_text
  try {
    const value = JSON.parse(result.result_text) as unknown
    const tags = Array.isArray(value)
      ? value
      : value && typeof value === "object" && Array.isArray((value as { tags?: unknown }).tags)
        ? (value as { tags: unknown[] }).tags
        : []
    const names = tags.filter((tag): tag is string => typeof tag === "string")
    return names.length > 0 ? names.join(" / ") : result.result_text
  } catch {
    return result.result_text
  }
}

export function preferredAIProfile(profiles: AIProfile[]) {
  return (
    profiles.find((profile) => profile.enabled && profile.is_default) ??
    profiles.find((profile) => profile.enabled)
  )
}

export function cacheAIResult(client: QueryClient, entryID: string, result: AIResult) {
  client.setQueryData<ListResponse<AIResult>>(["ai-results", entryID], (current) => ({
    items: [result, ...(current?.items.filter((item) => item.id !== result.id) ?? [])],
  }))
}
