import { useMutation, useQueryClient } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useState } from "react"

import { addFeed, importOPML } from "../../api/client"
import type { Folder } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"
import { useJobStatus } from "../../lib/useJobStatus"
import { toast } from "../../store/toast"

const AddFeedDialog = lazy(() =>
  import("../AddFeedDialog").then((module) => ({ default: module.AddFeedDialog })),
)

// Stay mounted while the dialog is closed so an OPML import can finish.
export function AddSubscription({
  open,
  onOpenChange: setAddOpen,
  folders,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  folders: Folder[]
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const setScope = useReaderStore((state) => state.setScope)
  const [importJobID, setImportJobID] = useState<string | null>(null)
  const { job: importJob, active: pending } = useJobStatus(importJobID, 1000)
  const addMutation = useMutation({
    mutationFn: ({ url, folderID }: { url: string; folderID?: string }) =>
      addFeed({ url, folder_id: folderID ?? null }),
    onSuccess: async (feed) => {
      setAddOpen(false)
      setScope({ kind: "feed", id: feed.id, title: feed.title })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["subscriptions"] }),
        queryClient.invalidateQueries({ queryKey: ["folders"] }),
        queryClient.invalidateQueries({ queryKey: ["entries"] }),
      ])
    },
  })
  const importMutation = useMutation({
    mutationFn: importOPML,
    onSuccess: (job) => {
      setImportJobID(job.id)
    },
    onError: () => toast(t("opmlImportFailed")),
  })
  useEffect(() => {
    const state = importJob.data?.state
    if (!state || pending) return
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ["subscriptions"] }),
      queryClient.invalidateQueries({ queryKey: ["folders"] }),
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
    ])
    if (state === "succeeded") {
      const closeTimer = window.setTimeout(() => {
        setAddOpen(false)
        setImportJobID(null)
      }, 0)
      return () => window.clearTimeout(closeTimer)
    }
  }, [importJob.data?.state, pending, queryClient, setAddOpen])

  if (!open) return null
  const state = importJob.data?.state
  const failure =
    state === "failed" ? new Error(importJob.data?.error_message ?? t("opmlImportFailed")) : null
  return (
    <Suspense fallback={null}>
      <AddFeedDialog
        open
        folders={folders}
        addPending={addMutation.isPending}
        importPending={importMutation.isPending || pending}
        error={addMutation.error ?? importMutation.error ?? importJob.error ?? failure}
        onOpenChange={(value) => {
          setAddOpen(value)
          if (!value && !pending) setImportJobID(null)
        }}
        onAdd={(url, folderID) => addMutation.mutate({ url, folderID })}
        onImport={(file) => importMutation.mutate(file)}
      />
    </Suspense>
  )
}
