import { useQuery } from "@tanstack/react-query"
import { getJob } from "../api/client"
import type { Job } from "../api/types"

export function jobInProgress(job?: Job) {
  return job?.state === "queued" || job?.state === "running"
}

// An accepted job is busy even before the first poll returns. The server
// decides when it is terminal. All readers of a job share the same query.
export function useJobStatus(id: string | null, interval = 700) {
  const job = useQuery({
    queryKey: ["job", id],
    queryFn: ({ signal }) => getJob(id!, signal),
    enabled: Boolean(id),
    staleTime: (query) => (query.state.data && !jobInProgress(query.state.data) ? Infinity : 0),
    refetchInterval: (query) => (jobInProgress(query.state.data) ? interval : false),
  })
  return { job, active: Boolean(id) && (job.isPending || jobInProgress(job.data)) }
}
