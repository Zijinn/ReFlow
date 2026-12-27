import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"

import {
  createFolder,
  deleteFolder,
  deleteFeed,
  refreshFeed,
  updateFeed,
  updateFolder,
} from "../../api/client"
import type { Subscription } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"
import { toast } from "../../store/toast"
import { reorderedSiblings, type LibraryIndex } from "../../lib/folders"

interface Options {
  index: LibraryIndex
  invalidateLibrary: () => Promise<void>
  requestConfirmation: (message: string, action: () => void) => void
}
export function useSubscriptions({ index, invalidateLibrary, requestConfirmation }: Options) {
  const queryClient = useQueryClient()
  const { folders, subscriptions, byID, byFeed } = index
  const { t } = useTranslation()
  const scope = useReaderStore((state) => state.scope)
  const setScope = useReaderStore((state) => state.setScope)
  const refreshMutation = useMutation({
    mutationFn: (feedID: string) => refreshFeed(feedID),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["subscriptions"] }),
    onError: () => toast(t("feedActionFailed")),
  })
  const reportFeedError = () => toast(t("feedActionFailed"))
  const reportFolderError = () => toast(t("folderActionFailed"))

  const feedUpdateMutation = useMutation({
    mutationFn: ({ feedID, patch }: { feedID: string; patch: Parameters<typeof updateFeed>[1] }) =>
      updateFeed(feedID, patch),
    onError: reportFeedError,
    onSuccess: invalidateLibrary,
  })
  const feedDeleteMutation = useMutation({
    mutationFn: deleteFeed,
    onError: reportFeedError,
    onSuccess: async (_result, feedID) => {
      if (scope.kind === "feed" && scope.id === feedID) {
        setScope({ kind: "today", title: "Today" })
      }
      await invalidateLibrary()
    },
  })
  const createFolderMutation = useMutation({
    mutationFn: createFolder,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["folders"] }),
  })
  const deleteFolderMutation = useMutation({
    mutationFn: deleteFolder,
    onSuccess: async (_result, folderID) => {
      if (scope.kind === "folder" && scope.id === folderID) {
        setScope({ kind: "today", title: "Today" })
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["folders"] }),
        queryClient.invalidateQueries({ queryKey: ["subscriptions"] }),
      ])
    },
  })
  const renameFolderMutation = useMutation({
    mutationFn: ({ folderID, name }: { folderID: string; name: string }) =>
      updateFolder(folderID, { name }),
    onError: reportFolderError,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["folders"] }),
  })
  const moveFolderMutation = useMutation({
    mutationFn: ({ folderID, parentID }: { folderID: string; parentID: string | null }) =>
      updateFolder(folderID, { parent_id: parentID }),
    onError: reportFolderError,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["folders"] }),
  })

  async function reorderFolder(id: string, targetID: string, before: boolean) {
    const source = byID.get(id)
    const target = byID.get(targetID)
    if (!source || !target || source.parent_id !== target.parent_id) return
    const changes = reorderedSiblings(
      folders,
      source,
      target,
      before,
      (row) => row.parent_id,
      (row) => row.name,
    )
    if (!changes.length) return
    const results = await Promise.allSettled(
      changes.map(({ item, position }) => updateFolder(item.id, { position })),
    )
    if (results.some((result) => result.status === "rejected")) reportFolderError()
    await queryClient.invalidateQueries({ queryKey: ["folders"] })
  }

  async function reorderFeed(id: string, targetID: string, before: boolean) {
    const source = byFeed.get(id)
    const target = byFeed.get(targetID)
    if (!source || !target) return
    const changes = reorderedSiblings(
      subscriptions,
      source,
      target,
      before,
      (row) => row.folder_id,
      (row) => row.title,
    )
    if (!changes.length) return
    const results = await Promise.allSettled(
      changes.map(({ item, position }) =>
        updateFeed(item.feed_id, {
          position,
          ...(item === source ? { folder_id: target.folder_id } : {}),
        }),
      ),
    )
    if (results.some((result) => result.status === "rejected")) reportFeedError()
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["subscriptions"] }),
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
    ])
  }
  const mergeSubscriptions = useCallback(
    async (feedID: string, targetFeedID: string) => {
      if (feedID === targetFeedID) return
      const source = byFeed.get(feedID)
      const target = byFeed.get(targetFeedID)
      if (!source || !target) return
      let folderID = target.folder_id
      if (!folderID) {
        const folder = await createFolderMutation.mutateAsync({
          name: target.title,
          parent_id: null,
        })
        folderID = folder.id
      }
      const changes = [source, target].filter((item) => item.folder_id !== folderID)
      if (!changes.length) return
      const results = await Promise.allSettled(
        changes.map((item) => updateFeed(item.feed_id, { folder_id: folderID })),
      )
      if (results.some((result) => result.status === "rejected")) toast(t("feedActionFailed"))
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["entries"] }),
        queryClient.invalidateQueries({ queryKey: ["folders"] }),
        queryClient.invalidateQueries({ queryKey: ["subscriptions"] }),
      ])
    },
    [createFolderMutation, queryClient, byFeed, t],
  )

  const update = (feedID: string, patch: Parameters<typeof updateFeed>[1]) =>
    feedUpdateMutation.mutate({ feedID, patch })
  const actions = {
    onRefreshFeed: (id: string) => refreshMutation.mutate(id),
    onMoveFeed: (id: string, folder_id: string | null) => update(id, { folder_id }),
    onRenameFeed: (id: string, title_override: string) => update(id, { title_override }),
    onRenameFolder: (folderID: string, name: string) =>
      renameFolderMutation.mutate({ folderID, name }),
    onCreateSubfolder: (parent_id: string, name: string) =>
      createFolderMutation.mutate({ name, parent_id }, { onError: reportFolderError }),
    onDeleteFolder: (id: string) =>
      requestConfirmation(t("deleteFolderConfirmation"), () =>
        deleteFolderMutation.mutate(id, { onError: reportFolderError }),
      ),
    onMoveFolder: (folderID: string, parentID: string | null) =>
      moveFolderMutation.mutate({ folderID, parentID }),
    onMergeFeeds: (id: string, target: string) =>
      void mergeSubscriptions(id, target).catch(reportFolderError),
    onReorderFolder: reorderFolder,
    onReorderFeed: reorderFeed,
    onDeleteFeed: (id: string) =>
      requestConfirmation(t("unsubscribeConfirmation"), () => feedDeleteMutation.mutate(id)),
    onChangeFeedView: (id: string, view_mode: Subscription["view_mode"]) =>
      update(id, { view_mode }),
    onChangeFeedRefresh: (
      id: string,
      refresh_policy: Subscription["refresh_policy"],
      refresh_interval_minutes: number,
    ) => update(id, { refresh_policy, refresh_interval_minutes }),
  }
  return {
    actions,
    refreshPending: refreshMutation.isPending,
    createFolderMutation,
    deleteFolderMutation,
  }
}
