import { useCallback, useEffect, useRef, useState } from "react"

import { APIError, getAIChat, getJob, startAIDailyDigest } from "../../api/client"
import type { AIProfile, Job, ResearchPaper } from "../../api/types"
import { useLocalDay } from "../../lib/useLocalDay"
import { useTranslation } from "../../lib/i18n"
import { formatDeadline } from "./utils"

import { preferredAIProfile } from "../../lib/ai"
import { jobInProgress } from "../../lib/useJobStatus"

export interface DailyDigestProps {
  papers: ResearchPaper[]
  profiles: AIProfile[]
  onConfigure?: () => void
  /** Opens the AI panel; wired by the workbench shell to the reader's toggle. */
  onAskAI?: () => void
  /** Jump to a paper's own view; only ids that exist in `papers` are honoured. */
  onOpenPaper?: (paperID: string) => void
  /** The overview header owns the single generate action; hide the card's copy. */
  onShowPapers?: (scope: "active" | "due" | "overdue") => void
  hideAction?: boolean
  /** Lets the overview header call the same run as the card would. */
  onRegisterRun?: (run: (() => void) | null) => void
  onStateChange?: (state: { running: boolean; hasText: boolean }) => void
}
// One briefing per local day, cached in localStorage: the dashboard and the
// calendar host the same card, so switching tabs must not spend tokens twice.
const CACHE_KEY = "reflow-daily-digest"
const POLL_INTERVAL_MS = 800

type DigestFailure = { key: string; detail: string | null }

function readCache(): string | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<{ day: string; text: string }>
    if (typeof parsed.text !== "string" || parsed.day !== formatDeadline(new Date())) return null
    return parsed.text
  } catch {
    return null
  }
}

function writeCache(text: string) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ day: formatDeadline(new Date()), text }))
  } catch {
    // Private-mode storage failures only lose the cache, never the answer.
  }
}

// Every degraded path maps to one short, honest line inside the card. Nothing
// here raises a toast: a cold app with no provider must stay quiet.
function digestFailure(error: unknown): DigestFailure {
  if (error instanceof APIError) {
    if (error.status === 428) return { key: "digestPrivacyRequired", detail: error.message }
    if (error.status === 409) return { key: "digestProfileDisabled", detail: error.message }
    if (error.status === 503) return { key: "digestUnavailable", detail: error.message }
    if (error.status === 400) return { key: "digestNoPapers", detail: error.message }
  }
  return { key: "digestFailed", detail: error instanceof Error ? error.message : null }
}

function delay(ms: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

export function useDailyDigest(props: DailyDigestProps) {
  const { locale } = useTranslation()
  const { onRegisterRun, onStateChange } = props
  const dayStart = useLocalDay()
  const [briefing, setBriefing] = useState(() => ({ dayStart, text: readCache() }))
  const text = briefing.dayStart === dayStart ? briefing.text : null
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<DigestFailure | null>(null)
  const runIDRef = useRef(0)
  const autoStartedRef = useRef(false)

  const activeProfile = preferredAIProfile(props.profiles)
  // Same idiom as the operation prompts: an explicit language, never "auto".
  const language = locale === "zh-CN" ? "Simplified Chinese" : "English"

  const run = useCallback(async () => {
    const profileID = activeProfile?.id
    if (!profileID) return
    const runID = runIDRef.current + 1
    runIDRef.current = runID
    setRunning(true)
    setFailure(null)
    try {
      const started = await startAIDailyDigest({ profileID, language })
      let job: Job = started.job
      while (jobInProgress(job)) {
        await delay(POLL_INTERVAL_MS)
        if (runIDRef.current !== runID) return
        job = await getJob(started.job.id)
      }
      if (runIDRef.current !== runID) return
      if (job.state !== "succeeded") {
        setFailure({ key: "digestFailed", detail: job.error_message || null })
        return
      }
      // The digest session holds exactly one assistant message; it must never
      // be reused as a chat session, so it is read here and dropped.
      const session = await getAIChat(started.session.id)
      if (runIDRef.current !== runID) return
      let answer = ""
      for (const message of session.messages) {
        if (message.role === "assistant" && message.content.trim() !== "") answer = message.content
      }
      if (answer === "") {
        setFailure({ key: "digestEmpty", detail: null })
        return
      }
      if (new Date().setHours(0, 0, 0, 0) !== dayStart) return
      setBriefing({ dayStart, text: answer })
      // The raw model string is cached verbatim — JSON or prose — so the
      // cache keeps both render shapes without a second stored form.
      writeCache(answer)
    } catch (error) {
      if (runIDRef.current !== runID) return
      setFailure(digestFailure(error))
    } finally {
      if (runIDRef.current === runID) setRunning(false)
    }
  }, [activeProfile?.id, language, dayStart])

  // A profile list arrives asynchronously, so this can only fire once AI is
  // actually configured — and once per mount at that. The kick is scheduled
  // after paint so a cold app never blocks first render on an AI round trip.
  useEffect(() => {
    if (!activeProfile || autoStartedRef.current) return
    autoStartedRef.current = true
    if (text !== null) return
    const timer = window.setTimeout(() => void run(), 0)
    return () => window.clearTimeout(timer)
  }, [activeProfile, run, text])

  // Unmount (tab switch, view switch) abandons an in-flight poll rather than
  // writing state on a dead component.
  useEffect(
    () => () => {
      runIDRef.current += 1
    },
    [],
  )

  // The overview header is outside this component, so the run function and its
  // state are registered upward instead of duplicating the generation logic.
  useEffect(() => {
    onRegisterRun?.(() => void run())
    return () => onRegisterRun?.(null)
  }, [onRegisterRun, run])

  useEffect(() => {
    onStateChange?.({ running, hasText: text !== null })
  }, [onStateChange, running, text])

  return { dayStart, text, running, failure, activeProfile, run }
}
