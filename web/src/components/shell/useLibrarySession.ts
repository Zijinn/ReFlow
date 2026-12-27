import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useRef, useState } from "react"

import { APIError, createEntryAnnotation, getServerStatus, pairDevice } from "../../api/client"
import type { ServerStatus } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { useOnlineState } from "../../lib/online"
import { listenLibraryEvents, refreshLibraryBoundary } from "../../lib/libraryEvents"
import {
  clearOfflineStorage,
  forgetOfflineReaderAccess,
  flushMutationOutbox,
  getGeneration,
  getKnownLibraryEpoch,
  beginLibraryRefresh,
  type LibraryRefreshReason,
  reconcileLibraryEpoch,
  subscribeOfflineChanges,
} from "../../offline/database"
import { useReaderStore } from "../../store/reader"
import { toast } from "../../store/toast"

// Guards the legacy-annotation upload against StrictMode's double effect run.
let legacyAnnotationsMigrated = false
export type BootstrapState = "loading" | "error" | "database-unavailable" | "pairing" | "ready"

type StatusQuery = {
  data?: ServerStatus
  error: Error | null
  isPending: boolean
  isSuccess: boolean
}

function getBootstrapState(status: StatusQuery): BootstrapState {
  if (status.isPending) return "loading"
  if (!status.isSuccess || !status.data) return "error"
  if (status.data.status !== "ready" || !status.data.database_ready) {
    return "database-unavailable"
  }
  if (status.data.device_auth_required && !status.data.device_authenticated) return "pairing"
  return "ready"
}

export function useLibrarySession(onLibraryChanged: () => void) {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const setSSEState = useReaderStore((state) => state.setSSEState)
  const online = useOnlineState()
  const invalidateLibrary = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
      queryClient.invalidateQueries({ queryKey: ["entry"] }),
      queryClient.invalidateQueries({ queryKey: ["subscriptions"] }),
    ])
  }, [queryClient])
  const status = useQuery({
    queryKey: ["server-status"],
    queryFn: async ({ signal }) => {
      const generation = getGeneration()
      const storedEpoch = await getKnownLibraryEpoch()
      let value: ServerStatus
      try {
        value = await getServerStatus(signal)
      } catch (error) {
        if (
          generation === getGeneration() &&
          error instanceof APIError &&
          (error.status === 401 || error.status === 403)
        ) {
          await forgetOfflineReaderAccess()
        }
        throw error
      }
      if (generation !== getGeneration()) throw new Error("Library changed during status request")
      if (value.device_auth_required && !value.device_authenticated && storedEpoch)
        await forgetOfflineReaderAccess()
      return { ...value, generationAtRequest: generation, storedEpochAtRequest: storedEpoch }
    },
    retry: false,
    networkMode: "always",
    refetchOnReconnect: "always",
    refetchInterval: online
      ? (query) => (query.state.error instanceof TypeError ? 5_000 : 30_000)
      : false,
  })
  const bootstrapState = getBootstrapState(status)
  const [boundEpoch, setBoundEpoch] = useState<string | null>(null)
  const [epochError, setEpochError] = useState<Error | null>(null)
  const activeBoundary = useRef<Promise<void> | null>(null)
  const pendingBoundary = useRef<LibraryRefreshReason | null>(null)
  const serverEpoch = status.data?.library_epoch
  // Old mock/legacy servers may render read-only data, but no unbound mutation
  // is replayed. The current server always supplies an epoch before data loads.
  const libraryEnabled = bootstrapState === "ready" && (!serverEpoch || boundEpoch === serverEpoch)
  const recoverLibrary = useCallback(
    (reason: LibraryRefreshReason = "restore"): Promise<void> => {
      if (pendingBoundary.current !== "restore") pendingBoundary.current = reason
      if (activeBoundary.current) {
        void beginLibraryRefresh(reason).catch(() => undefined)
        return activeBoundary.current
      }
      activeBoundary.current = (async () => {
        do {
          const nextReason = pendingBoundary.current ?? reason
          pendingBoundary.current = null
          setBoundEpoch(null)
          try {
            const epoch = await refreshLibraryBoundary(queryClient, nextReason)
            if (pendingBoundary.current) continue
            if (boundEpoch !== epoch) {
              onLibraryChanged()
            }
            setBoundEpoch(epoch)
            setEpochError(null)
            const completed = await flushMutationOutbox()
            if (completed > 0) await queryClient.invalidateQueries()
          } catch (error: unknown) {
            if (pendingBoundary.current) continue
            setEpochError(error instanceof Error ? error : new Error("Library recovery failed"))
            throw error
          }
        } while (pendingBoundary.current)
      })().finally(() => {
        activeBoundary.current = null
      })
      return activeBoundary.current
    },
    [boundEpoch, queryClient, onLibraryChanged],
  )
  useEffect(() => {
    if (bootstrapState !== "ready" || !serverEpoch || activeBoundary.current) return
    const statusGeneration = status.data?.generationAtRequest
    if (statusGeneration !== getGeneration()) return
    let cancelled = false
    void (async () => {
      try {
        const previous = await getKnownLibraryEpoch()
        if (cancelled || statusGeneration !== getGeneration()) return
        const result = await reconcileLibraryEpoch(serverEpoch, status.data?.storedEpochAtRequest)
        if (cancelled) return
        if (result.changed) {
          await queryClient.cancelQueries({
            predicate: (query) => query.queryKey[0] !== "server-status",
          })
          await queryClient.resetQueries({
            predicate: (query) => query.queryKey[0] !== "server-status",
          })
          if (previous && previous !== serverEpoch) {
            onLibraryChanged()
          }
        }
        if (!cancelled && result.generation === getGeneration()) {
          setBoundEpoch(serverEpoch)
          setEpochError(null)
        }
      } catch (error) {
        if (!cancelled)
          setEpochError(error instanceof Error ? error : new Error("Offline storage unavailable"))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [
    bootstrapState,
    queryClient,
    onLibraryChanged,
    serverEpoch,
    status.data?.generationAtRequest,
    status.data?.storedEpochAtRequest,
    status.dataUpdatedAt,
  ])
  useEffect(() => {
    if (!boundEpoch) return
    let mounted = true
    const unsubscribe = subscribeOfflineChanges(() => {
      void getKnownLibraryEpoch()
        .then((epoch) => {
          if (mounted && !activeBoundary.current && epoch && epoch !== boundEpoch) {
            void recoverLibrary().catch(() => toast(t("offlineRecoveryFailed")))
          }
        })
        .catch(() => toast(t("offlineRecoveryFailed")))
    })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [boundEpoch, recoverLibrary, t])

  // One-time migration: highlights used to live in localStorage only. Upload
  // any legacy annotations, then clear the local copy so the server becomes
  // the source of truth and annotations sync across devices.
  useEffect(() => {
    if (!libraryEnabled || legacyAnnotationsMigrated) return
    legacyAnnotationsMigrated = true
    const legacy = useReaderStore.getState().annotations
    if (legacy.length === 0) return
    void (async () => {
      for (const annotation of legacy) {
        try {
          await createEntryAnnotation(annotation.entryID, {
            style: annotation.style,
            quote: annotation.quote,
            prefix: annotation.prefix,
            suffix: annotation.suffix,
            note: annotation.note,
          })
        } catch (error) {
          // Entries pruned since the highlight was made answer 404; drop those
          // but keep the rest queued for the next launch on transient errors.
          if (error instanceof APIError && error.status === 404) continue
          legacyAnnotationsMigrated = false
          return
        }
      }
      useReaderStore.getState().clearAnnotations()
      void queryClient.invalidateQueries({ queryKey: ["annotations"] })
    })()
  }, [libraryEnabled, queryClient])

  const pairMutation = useMutation({
    mutationFn: ({ code, name, platform }: Parameters<typeof pairDevice>[0]) =>
      pairDevice({ code, name, platform }),
    onSuccess: async () => {
      // A different token means a different account/device. Do not let the
      // previous library, highlights or queued mutations survive the switch.
      await clearOfflineStorage()
      queryClient.clear()
      await status.refetch()
    },
  })
  useEffect(() => {
    if (!libraryEnabled || !("EventSource" in window)) return
    const source = new EventSource("/api/v1/events")
    return listenLibraryEvents(
      source,
      queryClient,
      (reason) => {
        void recoverLibrary(reason).catch(() => toast(t("offlineRecoveryFailed")))
      },
      setSSEState,
    )
  }, [libraryEnabled, queryClient, recoverLibrary, setSSEState, t])

  useEffect(() => {
    if (!libraryEnabled || !online) return
    const flush = () => {
      void flushMutationOutbox().then((completed) => {
        if (completed > 0) void invalidateLibrary()
      })
    }
    flush()
    window.addEventListener("focus", flush)
    // Server restarts and flaky networks never fire the browser "online"
    // event; poll on an interval so queued mutations cannot sit forever.
    const interval = window.setInterval(flush, 60_000)
    return () => {
      window.removeEventListener("focus", flush)
      window.clearInterval(interval)
    }
  }, [invalidateLibrary, libraryEnabled, online])

  return {
    status,
    online,
    bootstrapState,
    epochError,
    libraryEnabled,
    boundEpoch,
    pairMutation,
    recoverLibrary,
    invalidateLibrary,
  }
}
