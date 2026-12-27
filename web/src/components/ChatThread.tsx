import { memo, useEffect, useMemo, useRef, useState } from "react"
import type { AIChatMessage } from "../api/types"
import { useTranslation } from "../lib/i18n"

interface ThreadProps {
  messages: AIChatMessage[]
  profileName: string
  started: number | null
  failure: string | null
}

// Keep the live clock local. Typing a draft or ticking another second must
// not format every previous answer or scan back through the conversation.
export const ChatThread = memo(function ChatThread({
  messages,
  profileName,
  started,
  failure,
}: ThreadProps) {
  const { t, locale } = useTranslation()
  const threadRef = useRef<HTMLDivElement>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const history = useMemo(() => {
    const numbers = new Intl.NumberFormat(locale)
    let questionTime = Number.NaN
    return messages.map((item) => {
      const segments: string[] = []
      if (item.role === "user") questionTime = Date.parse(item.created_at)
      if (item.role === "assistant") {
        const tokens = item.usage.total_tokens ?? 0
        if (tokens > 0) segments.push(`${numbers.format(tokens)} ${t("tokens")}`)
        const seconds = Math.round((Date.parse(item.created_at) - questionTime) / 1000)
        if (seconds >= 0 && seconds < 3600) segments.push(`${seconds} ${t("aiElapsedSeconds")}`)
        if (item.metadata?.model) segments.push(item.metadata.model)
      }
      return (
        <div className={`ai-chat__message ai-chat__message--${item.role}`} key={item.id}>
          <strong>{item.role === "user" ? t("you") : profileName}</strong>
          <p>{item.content}</p>
          {segments.length > 0 && <p className="ai-chat__receipt">{segments.join(" · ")}</p>}
        </div>
      )
    })
  }, [locale, t, messages, profileName])
  // The one liveness signal while a turn is in flight: a seconds counter. It
  // ticks from the click, not from the job's own timestamps, because the queue
  // stamp and this clock are not the same machine's guarantee.
  useEffect(() => {
    if (started === null) return
    const tick = () => setElapsedSeconds(Math.max(0, Math.round((Date.now() - started) / 1000)))
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [started])

  // Text arrives by the poll, so the thread follows it downward — but only while
  // a run is in flight, so scrolling back to read an older answer is never
  // yanked forward by the next tick.
  const runInFlight = started !== null
  useEffect(() => {
    if (!runInFlight) return
    const thread = threadRef.current
    if (thread) thread.scrollTop = thread.scrollHeight
  }, [runInFlight, messages.length, elapsedSeconds])

  return (
    <div className="ai-chat__messages" aria-live="polite" ref={threadRef}>
      {history}
      {runInFlight && (
        <div className="ai-chat__message ai-chat__message--assistant ai-chat__message--pending">
          <strong>{profileName}</strong>
          {/* One liveness signal: the dot and the clock. The count is
                          aria-hidden so a polite region does not read a number out
                          every second; the line under it says it once. */}
          <p className="ai-chat__live" aria-hidden="true">
            <i className="ai-chat__pulse" />
            <span className="ai-chat__elapsed">
              {elapsedSeconds} {t("aiElapsedSeconds")}
            </span>
          </p>
          <span className="sr-only">{t("aiChatGenerating")}</span>
        </div>
      )}
      {failure && (
        <div
          className="ai-chat__message ai-chat__message--assistant ai-chat__message--failed"
          role="alert"
        >
          <strong>{t("aiTaskFailed")}</strong>
          <p>{failure}</p>
        </div>
      )}
    </div>
  )
})
