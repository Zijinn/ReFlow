import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { InfiniteData } from "@tanstack/react-query"
import { useCallback, useDeferredValue, useMemo } from "react"

import {
  APIError,
  fetchReadability,
  getEntry,
  listEntries,
  markEntriesRead,
  setEntryTags,
  startOfToday,
  updateEntryState,
} from "../../api/client"
import type {
  Entry,
  EntryPage,
  EntryState,
  LibraryScope,
  ListResponse,
  Subscription,
} from "../../api/types"
import { useLocalDay } from "../../lib/useLocalDay"
import { useTranslation } from "../../lib/i18n"
import {
  enqueueStateMutation,
  getGeneration,
  quarantineStateMutation,
  queueStateMutation,
} from "../../offline/database"
import { useReaderStore } from "../../store/reader"
import { toast } from "../../store/toast"
import { patchReadingPages, readingList } from "../../lib/readingList"

interface ReadingOptions {
  enabled: boolean
  boundEpoch: string | null
  recoverLibrary: () => Promise<void>
  invalidateLibrary: () => Promise<void>
  requestConfirmation: (message: string, action: () => void) => void
}

export function useReading({
  enabled: libraryEnabled,
  boundEpoch,
  recoverLibrary,
  invalidateLibrary,
  requestConfirmation,
}: ReadingOptions) {
  const queryClient = useQueryClient()
  const scope = useReaderStore((state) => state.scope)
  const selectedEntryID = useReaderStore((state) => state.selectedEntryID)
  const search = useReaderStore((state) => state.search)
  const { locale, t } = useTranslation()
  const deferredSearch = useDeferredValue(search)
  const localDay = useLocalDay()
  const aiLanguage = locale === "zh-CN" ? "Chinese" : "English"
  const entriesQuery = useInfiniteQuery({
    queryKey: [
      "entries",
      scope,
      deferredSearch,
      aiLanguage,
      scope.kind === "today" ? localDay : null,
    ],
    queryFn: ({ pageParam, signal }) =>
      listEntries(
        { scope, query: deferredSearch, cursor: pageParam ?? undefined, aiLanguage },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: libraryEnabled,
  })
  const entryDetail = useQuery({
    queryKey: ["entry", selectedEntryID, aiLanguage],
    queryFn: ({ signal }) => getEntry(selectedEntryID!, aiLanguage, signal),
    enabled: libraryEnabled && selectedEntryID !== null,
  })
  const rows = useMemo(
    () => entriesQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [entriesQuery.data],
  )
  const entries = useMemo(
    () =>
      readingList(
        rows,
        scope,
        entryDetail.data?.id === selectedEntryID ? entryDetail.data : undefined,
      ),
    [rows, entryDetail.data, scope, selectedEntryID],
  )
  const selectedIndex = useMemo(
    () => (selectedEntryID === null ? -1 : entries.findIndex((row) => row.id === selectedEntryID)),
    [entries, selectedEntryID],
  )
  const selectedEntry = entries[selectedIndex] ?? null
  // Apply a confirmed state patch directly to the caches instead of refetching
  // the whole library: the entry stays visible in the current list (e.g. the
  // Unread scope) until the next natural refetch, and SSE bursts no longer
  // double-refetch every article open.
  const applyEntryStateToCache = useCallback(
    (entry: Entry, state: EntryState) => {
      let cachedState: EntryState | undefined
      queryClient.setQueriesData<InfiniteData<EntryPage>>({ queryKey: ["entries"] }, (current) => {
        if (!current) return current
        const update = patchReadingPages(current.pages, entry, state)
        if (!update) return undefined
        cachedState ??= update.previous
        return { ...current, pages: update.pages }
      })
      queryClient.setQueriesData<Entry>({ queryKey: ["entry", entry.id] }, (current) => {
        if (!current) return current
        cachedState ??= current.state
        return { ...current, state }
      })
      const previousState = cachedState ?? entry.state
      if (state.is_read !== previousState.is_read) {
        const delta = state.is_read ? -1 : 1
        queryClient.setQueriesData<ListResponse<Subscription>>(
          { queryKey: ["subscriptions"] },
          (current) =>
            current
              ? {
                  ...current,
                  items: current.items.map((subscription) =>
                    subscription.feed_id === entry.feed_id
                      ? {
                          ...subscription,
                          unread_count: Math.max(0, subscription.unread_count + delta),
                        }
                      : subscription,
                  ),
                }
              : current,
        )
      }
    },
    [queryClient],
  )
  const stateMutationFn = useCallback(
    async ({ entry, patch }: { entry: Entry; patch: Partial<EntryState> }) => {
      const mutationID = crypto.randomUUID()
      const deviceTime = new Date().toISOString()
      const operationGeneration = getGeneration()
      const libraryEpoch = boundEpoch
      const record = {
        mutationID,
        entryID: entry.id,
        patch,
        deviceTime,
        createdAt: Date.now(),
        libraryEpoch,
      }
      try {
        const state = await queueStateMutation(async () => {
          if (!libraryEpoch || operationGeneration !== getGeneration())
            throw new Error("Library changed before mutation")
          return updateEntryState(entry.id, patch, mutationID, deviceTime, libraryEpoch)
        })
        return { state, generation: operationGeneration, record }
      } catch (error) {
        if (
          (error instanceof APIError && error.code === "library_changed") ||
          operationGeneration !== getGeneration()
        ) {
          await quarantineStateMutation(record)
          void recoverLibrary().catch(() => toast(t("offlineRecoveryFailed")))
          throw error
        }
        if (error instanceof APIError) throw error
        await enqueueStateMutation(record)
        if (!libraryEpoch || operationGeneration !== getGeneration()) throw error
        return {
          state: { ...entry.state, ...patch, updated_at: deviceTime },
          generation: operationGeneration,
          record,
        }
      }
    },
    [boundEpoch, recoverLibrary, t],
  )

  // Manual changes and auto-read share one epoch fence. Only manual actions
  // should disable toolbar buttons and report interactive failures.
  const writeOptions = {
    mutationFn: stateMutationFn,
    onSuccess: (
      result: Awaited<ReturnType<typeof stateMutationFn>>,
      { entry }: { entry: Entry },
    ) => {
      if (result.generation !== getGeneration()) return quarantineStateMutation(result.record)
      applyEntryStateToCache(entry, result.state)
    },
  }
  const stateMutation = useMutation({
    ...writeOptions,
    onError: () => toast(t("stateUpdateFailed")),
  })
  const autoReadMutation = useMutation(writeOptions)
  const tagMutation = useMutation({
    mutationFn: ({ entryID, tagIDs }: { entryID: string; tagIDs: string[] }) =>
      setEntryTags(entryID, tagIDs),
    onSuccess: invalidateLibrary,
    onError: () => toast(t("tagUpdateFailed")),
  })
  const mutateEntryState = stateMutation.mutate
  const mutateAutoRead = autoReadMutation.mutate
  const markReadMutation = useMutation({
    mutationFn: ({ target, query }: { target: LibraryScope; query?: string }) =>
      markEntriesRead(target, query),
    onSuccess: ({ updated }) => {
      toast(t("markedReadCount").replace("{count}", String(updated)))
      return invalidateLibrary()
    },
    onError: () => toast(t("stateUpdateFailed")),
  })
  const sourceCounts = entriesQuery.data?.pages[0]?.source_counts
  const unreadTotal = sourceCounts?.reduce((sum, source) => sum + source.unread, 0)
  const canMarkRead =
    entries.length > 0 &&
    !entriesQuery.isError &&
    search === deferredSearch &&
    (unreadTotal !== undefined
      ? unreadTotal > 0
      : entriesQuery.hasNextPage || entries.some((item) => !item.state.is_read))
  function markCurrentViewRead() {
    if (!canMarkRead || markReadMutation.isPending) return
    const action = () => {
      if (scope.kind === "today" && startOfToday().getTime() !== localDay) {
        toast(t("markReadDateChanged"))
        return
      }
      markReadMutation.mutate({ target: scope, query: deferredSearch })
    }
    if (!entriesQuery.hasNextPage) return action()
    const message =
      scope.kind !== "today" || unreadTotal === undefined
        ? t("markAcrossPages")
        : t("markTodayAcrossPages").replace("{count}", String(unreadTotal))
    requestConfirmation(message, action)
  }
  const readabilityMutation = useMutation({
    mutationFn: (entryID: string) => fetchReadability(entryID),
  })
  const mutateState = useCallback(
    (entry: Entry, patch: Partial<EntryState>) => {
      mutateEntryState({ entry, patch })
    },
    [mutateEntryState],
  )
  // Must stay referentially stable: ReaderPane's auto-mark-read effect lists
  // this prop in its deps, and a fresh closure per render makes the effect
  // re-fire on every mutation state change, looping until React aborts.
  const autoMarkRead = useCallback(
    (entry: Entry) => {
      mutateAutoRead({ entry, patch: { is_read: true } })
    },
    [mutateAutoRead],
  )

  return {
    entries,
    entriesQuery,
    entryDetail,
    selectedEntry,
    selectedIndex,
    aiLanguage,
    deferredSearch,
    sourceCounts,
    canMarkRead,
    markCurrentViewRead,
    markReadMutation,
    tagMutation,
    readabilityMutation,
    mutationPending: stateMutation.isPending || tagMutation.isPending,
    mutateState,
    autoMarkRead,
  }
}
