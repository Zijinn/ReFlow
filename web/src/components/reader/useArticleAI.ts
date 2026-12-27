import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useRef, useState } from "react"

import type { AIOperation, AIResult, Entry, ListResponse } from "../../api/types"
import { listAIResults, runAIOperation } from "../../api/client"
import { cacheAIResult, formatAIResult, preferredAIProfile } from "../../lib/ai"
import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"
import { useJobStatus } from "../../lib/useJobStatus"
import type { ReaderPaneProps } from "../ReaderPane"

export function useArticleAI(
  entry: Entry,
  props: Pick<ReaderPaneProps, "aiProfiles" | "onConfigureAI">,
) {
  const { t, locale } = useTranslation()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<{ id: string; operation: AIOperation } | null>(null)
  const [aiFlash, setAIFlash] = useState<string | null>(null)
  const aiFlashTimer = useRef<number | undefined>(undefined)
  const alwaysTranslateContent = useReaderStore((state) => state.alwaysTranslateContent)
  const translationLanguage = locale === "zh-CN" ? "Chinese" : "English"
  // Manual "Translate" runs keep the results query alive for the session even
  // when always-translate is off, so the result actually renders.
  const [manualTranslation, setManualTranslation] = useState(false)
  const aiResults = useQuery({
    queryKey: ["ai-results", entry.id],
    queryFn: ({ signal }) => listAIResults(entry.id, signal),
    enabled: Boolean((alwaysTranslateContent || manualTranslation) && props.aiProfiles.length > 0),
  })

  const activeAIProfile = preferredAIProfile(props.aiProfiles)
  const entryID = entry.id
  const publish = useCallback(
    (operation: AIOperation) => {
      void queryClient.invalidateQueries({ queryKey: ["entries"] })
      void queryClient.invalidateQueries({ queryKey: ["entry", entryID] })
      if (operation === "academic_tags") void queryClient.invalidateQueries({ queryKey: ["tags"] })
      if (operation !== "key_points" && operation !== "academic_tags") return
      const latest = queryClient
        .getQueryData<ListResponse<AIResult>>(["ai-results", entryID])
        ?.items.find((item) => item.operation === operation)
      if (!latest) return
      window.clearTimeout(aiFlashTimer.current)
      setAIFlash(formatAIResult(latest))
      aiFlashTimer.current = window.setTimeout(() => setAIFlash(null), 12000)
    },
    [entryID, queryClient],
  )
  const aiOperationMutation = useMutation({
    mutationFn: (operation: AIOperation) =>
      runAIOperation(entry.id, operation, activeAIProfile?.id ?? "", translationLanguage),
    onSuccess: ({ result, job }, operation) => {
      setPending(job ? { id: job.id, operation } : null)
      if (!result) return
      cacheAIResult(queryClient, entryID, result)
      publish(operation)
    },
  })
  const { job: aiJob, active: aiJobActive } = useJobStatus(pending?.id ?? null)
  const { refetch: fetchResult } = aiResults

  useEffect(() => {
    if (!pending || aiJob.data?.state !== "succeeded") return
    let cancelled = false
    // Results polling is disabled when automatic translation is off. Explicitly
    // fetch the completed action so a queued key point or tag is still visible.
    void fetchResult().then(({ isError }) => {
      if (cancelled) return
      void queryClient.invalidateQueries({ queryKey: ["ai-usage"] })
      if (!isError) publish(pending.operation)
      setPending((current) => (current === pending ? null : current))
    })
    return () => {
      cancelled = true
    }
  }, [pending, aiJob.data?.state, fetchResult, queryClient, publish])
  const aiBusy = aiOperationMutation.isPending || aiJobActive
  const aiError =
    aiOperationMutation.error ??
    aiJob.error ??
    aiResults.error ??
    (aiJob.data?.state === "failed"
      ? new Error(aiJob.data.error_message ?? t("aiTaskFailed"))
      : null)
  const startAIOperation = (operation: AIOperation) => {
    if (!activeAIProfile) {
      props.onConfigureAI()
      return
    }
    if (operation === "translation") setManualTranslation(true)
    aiOperationMutation.mutate(operation)
  }
  useEffect(() => () => window.clearTimeout(aiFlashTimer.current), [])
  const translatedContent =
    alwaysTranslateContent || manualTranslation
      ? aiResults.data?.items.find(
          (result) => result.operation === "translation" && result.language === translationLanguage,
        )?.result_text
      : undefined

  return { translatedContent, aiBusy, aiError, aiFlash, startAIOperation }
}
