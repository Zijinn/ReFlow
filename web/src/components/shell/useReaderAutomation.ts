import { useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, type RefObject } from "react"

import { listEntries, runAIOperation } from "../../api/client"
import type { AIProfile, Entry } from "../../api/types"
import { preferredAIProfile } from "../../lib/ai"
import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"
import { resolveAutoTagFeedIDs, type LibraryIndex } from "../../lib/folders"

interface AutomationOptions {
  profiles: AIProfile[]
  entries: Entry[]
  selectedEntry: Entry | null
  index: LibraryIndex
  attempts: RefObject<Set<string>>
  aiLanguage: string
}

export function useReaderAutomation({
  profiles,
  entries,
  selectedEntry,
  index,
  attempts,
  aiLanguage,
}: AutomationOptions) {
  const { locale } = useTranslation()
  const queryClient = useQueryClient()
  const alwaysTranslateTitles = useReaderStore((state) => state.alwaysTranslateTitles)
  const alwaysTranslateContent = useReaderStore((state) => state.alwaysTranslateContent)
  const autoAcademicTags = useReaderStore((state) => state.autoAcademicTags)
  const autoAcademicTagFolderIDs = useReaderStore((state) => state.autoAcademicTagFolderIDs)
  const autoAcademicTagFeedIDs = useReaderStore((state) => state.autoAcademicTagFeedIDs)

  const profile = preferredAIProfile(profiles)
  const configured = useMemo(
    () => resolveAutoTagFeedIDs(index, autoAcademicTagFolderIDs, autoAcademicTagFeedIDs),
    [index, autoAcademicTagFolderIDs, autoAcademicTagFeedIDs],
  )

  // All operations share a deduplication key and a limit. Returning null
  // for an empty batch avoids an invalidate-and-refetch loop.
  const submit = useCallback(
    (operation: "academic_tags" | "translation" | "title_translation", items: Entry[]) => {
      if (!profile) return null
      const tasks = []
      for (const item of items) {
        const key = `${profile.id}:${operation}:${aiLanguage}:${item.id}`
        if (attempts.current.has(key)) continue
        attempts.current.add(key)
        tasks.push(runAIOperation(item.id, operation, profile.id, aiLanguage))
        if (tasks.length === 12) break
      }
      return tasks.length ? Promise.allSettled(tasks) : null
    },
    [profile, aiLanguage, attempts],
  )

  useEffect(() => {
    if (!alwaysTranslateTitles || !profile) return
    void submit(
      "title_translation",
      entries.filter((item) => !item.ai_translated_title && shouldTranslateEntry(item, locale)),
    )
  }, [alwaysTranslateTitles, profile, entries, locale, submit])

  useEffect(() => {
    if (alwaysTranslateContent && selectedEntry && shouldTranslateEntry(selectedEntry, locale))
      void submit("translation", [selectedEntry])
  }, [alwaysTranslateContent, selectedEntry, locale, submit])

  useEffect(() => {
    if (!autoAcademicTags || !profile || configured.size === 0) return
    const controller = new AbortController()
    const run = async () => {
      const candidates = await tagCandidates(entries, configured, aiLanguage, controller.signal)
      if (controller.signal.aborted) return
      const batch = submit("academic_tags", candidates)
      if (!batch) return
      await batch
      if (controller.signal.aborted) return
      for (const key of ["entries", "entry", "tags"])
        void queryClient.invalidateQueries({ queryKey: [key] })
    }
    void run()
    return () => controller.abort()
  }, [autoAcademicTags, profile, configured, entries, aiLanguage, submit, queryClient])
}

async function tagCandidates(
  entries: Entry[],
  configured: Set<string>,
  aiLanguage: string,
  signal: AbortSignal,
) {
  const byID = new Map<string, Entry>()
  const collect = (rows: Entry[]) => {
    for (const entry of rows) if (entry.tag_ids.length === 0) byID.set(entry.id, entry)
  }
  collect(entries.filter((item) => configured.has(item.feed_id)))
  const pages = await Promise.allSettled(
    Array.from(configured, (id) =>
      listEntries({ scope: { kind: "feed", id, title: "" }, query: "", aiLanguage }, signal),
    ),
  )
  if (signal.aborted) return []
  for (const page of pages) if (page.status === "fulfilled") collect(page.value.items)
  return Array.from(byID.values()).sort(
    (a, b) => Date.parse(b.discovered_at) - Date.parse(a.discovered_at),
  )
}

function shouldTranslateEntry(entry: Entry, locale: "zh-CN" | "en-US") {
  const language = entry.language?.trim().toLowerCase() ?? ""
  const sample = `${entry.title} ${entry.summary ?? ""}`
  if (locale === "zh-CN") {
    if (language.startsWith("zh")) return false
    if (language) return true
    const cjkCount = (sample.match(/[\u3400-\u9fff]/g) ?? []).length
    const latinCount = (sample.match(/[a-z]/gi) ?? []).length
    return latinCount >= 4 && latinCount > cjkCount
  }
  if (language.startsWith("en")) return false
  if (language) return true
  return /[\u3400-\u9fff]/.test(sample)
}
