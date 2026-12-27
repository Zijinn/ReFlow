import { useQueries, useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { listQuickTasks, listResearchPapers, listTaskThreads } from "../../api/client"
import type { ResearchPaper, QuickTask, TaskThread } from "../../api/types"
import { QUICK_TASK_QUERY_KEY, TASK_QUERY_KEY } from "./taskQueryKeys"

export const paperKinds = ["research", "submitted", "published"] as const
const emptyPapers: ResearchPaper[] = []
const emptyTasks: QuickTask[] = []
const emptyThreads: TaskThread[] = []

export function useQuickTasks(enabled = true) {
  return useQuery({
    queryKey: QUICK_TASK_QUERY_KEY,
    queryFn: ({ signal }) => listQuickTasks(signal),
    enabled,
  })
}

export function useTaskThreads(enabled = true) {
  return useQuery({
    queryKey: TASK_QUERY_KEY,
    queryFn: ({ signal }) => listTaskThreads(signal),
    enabled,
  })
}

// Share keys, bucket order and stable empty collections between workbench
// views and the research panel. Trash uses an independent local query.
export function usePaperLists(enabled = true) {
  const queries = useQueries({
    queries: paperKinds.map((kind) => ({
      queryKey: ["research", kind],
      queryFn: ({ signal }: { signal: AbortSignal }) => listResearchPapers(kind, signal),
      enabled,
    })),
  })
  const research = queries[0]?.data?.items ?? emptyPapers
  const submitted = queries[1]?.data?.items ?? emptyPapers
  const published = queries[2]?.data?.items ?? emptyPapers
  const calendarPapers = useMemo(() => [...research, ...submitted], [research, submitted])
  const papers = useMemo(() => [...calendarPapers, ...published], [calendarPapers, published])
  return { queries, research, submitted, published, papers, calendarPapers }
}

export function useWorkbenchData(enabled = true) {
  const lists = usePaperLists(enabled)
  const quick = useQuickTasks(enabled)
  const threads = useTaskThreads(enabled)
  return {
    ...lists,
    quick,
    threads,
    quickTasks: quick.data?.items ?? emptyTasks,
    taskThreads: threads.data?.items ?? emptyThreads,
  }
}
