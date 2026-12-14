import type { QueryClient } from "@tanstack/react-query"

import { QUICK_TASK_QUERY_KEY, TASK_QUERY_KEY } from "../components/workbench/taskQueryKeys"
import { beginLibraryRefresh, confirmLibraryEpoch, getGeneration, type LibraryRefreshReason } from "../offline/database"

// Restore/reconnect can have lost events in every domain, not just entries.
export async function refreshLibraryBoundary(queryClient: QueryClient, reason: LibraryRefreshReason = "restore"): Promise<string> {
  const clearing = beginLibraryRefresh(reason) // Fence old returns before awaiting.
  const generation = getGeneration()
  await queryClient.cancelQueries()
  await clearing
  if (generation !== getGeneration()) throw new Error("Library recovery was superseded")
  const epoch = await confirmLibraryEpoch()
  const boundGeneration = getGeneration()
  await queryClient.resetQueries()
  if (boundGeneration !== getGeneration()) throw new Error("Library recovery was superseded")
  return epoch
}

export function listenLibraryEvents(
  source: EventSource,
  queryClient: QueryClient,
  boundary: (reason: LibraryRefreshReason) => void,
  setSSEState: (state: "live" | "reconnecting") => void,
): () => void {
  let hasOpened = false
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const listeners: Array<[string, EventListener]> = []
  const on = (name: string, listener: EventListener) => {
    listeners.push([name, listener])
    source.addEventListener(name, listener)
  }
  const schedule = (queryKey: string[]) => {
    const id = queryKey.join("\uE000")
    clearTimeout(timers.get(id))
    timers.set(id, setTimeout(() => {
      timers.delete(id)
      void queryClient.invalidateQueries({ queryKey })
    }, 300))
  }
  const refresh = () => {
    schedule(["entries"]); schedule(["entry"]); schedule(["subscriptions"])
  }
  for (const name of ["feed.updated", "entry.updated", "entry.state", "entry.bulk_state", "job.succeeded"]) on(name, refresh)
  on("library.restored", () => boundary("restore"))
  on("research.updated", () => {
    schedule(["research"])
    schedule(["research-tags"])
  })
  on("tasks.updated", () => {
    schedule(TASK_QUERY_KEY)
    schedule(QUICK_TASK_QUERY_KEY)
  })
  on("subscriptions.updated", () => {
    schedule(["subscriptions"]); schedule(["folders"]); schedule(["entries"])
  })
  on("entry.annotations", () => schedule(["annotations"]))
  on("job.failed", () => { schedule(["subscriptions"]); schedule(["job"]) })
  on("sync.completed", () => schedule(["sync-accounts"]))
  const aiRefresh = () => {
    for (const key of ["ai-results", "entries", "entry", "ai-chat", "ai-profiles", "ai-usage", "tags"]) schedule([key])
  }
  on("ai.result", aiRefresh)
  on("ai.chat", aiRefresh)
  on("open", () => {
    setSSEState("live")
    if (hasOpened) boundary("reconnect")
    hasOpened = true
  })
  on("error", () => {
    if (source.readyState !== EventSource.CLOSED) setSSEState("reconnecting")
  })
  return () => {
    for (const [name, listener] of listeners) source.removeEventListener(name, listener)
    for (const timer of timers.values()) clearTimeout(timer)
    source.close()
  }
}
