import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Brain,
  ChatCircle,
  CircleNotch,
  ListBullets,
  Stop,
  Tag,
  TextAlignLeft,
  Translate,
  X,
} from "@phosphor-icons/react"
import { type FormEvent, type PointerEvent, type ReactNode, useEffect, useState } from "react"

// 对话区的样式单独一份，走本模块引入：模块图里 main.tsx 那串 styles.css /
// phase*.css 都先于本模块求值，所以它仍排在最后，同特异度靠文件顺序取胜。
import "./ai-chat.css"

import {
  cancelJob,
  getAIChat,
  listAIResults,
  runAIOperation,
  startAIChat,
  startAILibraryChat,
  startAIPaperChat,
} from "../api/client"
import type { AIChatSession, AIOperation, AIProfile, AIResult } from "../api/types"
import { cacheAIResult, formatAIResult, preferredAIProfile } from "../lib/ai"
import { useTranslation } from "../lib/i18n"
import { useJobStatus } from "../lib/useJobStatus"
import { ChatThread } from "./ChatThread"
import { AIIcon } from "./AIIcon"

interface AIWorkbenchProps {
  entryID?: string
  entryIDs?: string[]
  /**
   * Research paper ids for the workbench context. When present the panel chats
   * through `/ai/paper-chat` instead of the library endpoint, which validates
   * against RSS content and structurally cannot take paper ids.
   */
  paperIDs?: string[]
  profiles: AIProfile[]
  width: number
  contextLabel: string
  /**
   * How many items the caller actually has in view, when that is more than the
   * ids it passed. `contextCount` is capped by the endpoint, so without this the
   * panel can print "20 条在上下文" over a 200-entry list and read as if nothing
   * was left behind.
   */
  contextTotal?: number
  initialMode?: AIOperation | "chat"
  initialMessage?: string
  onWidthChange: (width: number) => void
  onClose: () => void
  onConfigure: () => void
}

const operations: Array<{ id: AIOperation; labelKey: string; icon: typeof Brain }> = [
  { id: "summary", labelKey: "summary", icon: TextAlignLeft },
  { id: "translation", labelKey: "translate", icon: Translate },
  { id: "key_points", labelKey: "keyPoints", icon: ListBullets },
  { id: "academic_tags", labelKey: "automaticTags", icon: Tag },
]

/**
 * Openers the paper endpoint can actually answer: `/ai/paper-chat` receives one
 * block per paper with title, authors, keywords, status, journals, tags, stage
 * completion, deadline + proximity, next action, notes, submission count and
 * idle days — never the PDF text and no change log. Every prompt below is
 * answerable from that envelope alone and promises no per-paper action.
 */
const paperOpeners = [
  { labelKey: "compareEvidence", promptKey: "compareEvidencePrompt" },
  { labelKey: "contribution", promptKey: "contributionPrompt" },
  { labelKey: "reviewer", promptKey: "reviewerPrompt" },
  { labelKey: "aiChatAskPush", promptKey: "aiChatAskPushPrompt" },
  { labelKey: "aiChatAskDeadlines", promptKey: "aiChatAskDeadlinesPrompt" },
  { labelKey: "aiChatAskIdle", promptKey: "aiChatAskIdlePrompt" },
]

const libraryOpeners = [
  { labelKey: "summarizeLatest", promptKey: "summarizeLatestPrompt" },
  { labelKey: "politicalBrief", promptKey: "politicalBriefPrompt" },
]

// The provider answers in one shot, so a run is polled rather than streamed;
// 1.2s is fast enough to feel live without a second request per second.
const CHAT_POLL_MS = 1200

// A panel uses the same context for its API call, prompts and item count.
function chatContext(props: AIWorkbenchProps) {
  if (props.paperIDs)
    return {
      kind: "paper" as const,
      ids: props.paperIDs,
      count: props.paperIDs.length,
      label: "askAboutPapers",
      lead: "aiChatEmptyPapers",
      scope: "aiChatEmptyPapersCount",
      openers: paperOpeners,
    }
  if (props.entryID)
    return {
      kind: "article" as const,
      id: props.entryID,
      count: 1,
      label: "askAboutArticle",
      lead: "aiChatEmptyArticle",
      scope: "",
      openers: [{ labelKey: "closeRead", promptKey: "closeReadPrompt" }],
    }
  const ids = props.entryIDs ?? []
  return {
    kind: "library" as const,
    ids,
    count: ids.length,
    label: "askAboutLatest",
    lead: "aiChatEmptyLibrary",
    scope: "aiChatEmptyLibraryCount",
    openers: libraryOpeners,
  }
}
type ChatContext = ReturnType<typeof chatContext>
function startChat(context: ChatContext, profileID: string, message: string, sessionID?: string) {
  switch (context.kind) {
    case "paper":
      return startAIPaperChat({ paperIDs: context.ids, profileID, sessionID, message })
    case "article":
      return startAIChat(context.id, profileID, sessionID, message)
    case "library":
      return startAILibraryChat(context.ids, profileID, sessionID, message)
  }
}

function OpeningSuggestions({
  context,
  total,
  setMessage,
}: {
  context: ChatContext
  total?: number
  setMessage: (value: string) => void
}) {
  const { t } = useTranslation()
  const { count: contextCount, scope: emptyScopeKey, lead: emptyLeadKey, openers } = context
  return (
    <div className="ai-chat__empty">
      {contextCount > 1 && emptyScopeKey && (
        <p className="ai-chat__empty-scope">
          <strong>{contextCount}</strong>
          <span>{t(emptyScopeKey)}</span>
        </p>
      )}
      {/* 端点只收 20 个 id，调用方在递进来之前就截断了。上一行说"20 条在上下文里"
                        时，列表里其实有 200 条——那句真话读起来像"全都带上了"。差值只有这一行
                        能说清，所以只在真被截断时出现。 */}
      {total !== undefined && total > contextCount && (
        <p className="ai-chat__empty-scope">
          <strong>{total}</strong>
          <span>{t("aiChatContextCap")}</span>
        </p>
      )}
      <p className="ai-chat__empty-lead">{t(emptyLeadKey)}</p>
      {openers.length > 0 && (
        <>
          <p className="ai-chat__openers-label">{t("aiChatSuggestionLead")}</p>
          <div className="ai-chat__suggestions">
            {openers.map((opener) => (
              <button
                type="button"
                key={opener.labelKey}
                onClick={() => setMessage(t(opener.promptKey))}
              >
                {t(opener.labelKey)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// Keep the latest id and derive the visible state directly from its query.
// A terminal response updates related caches once and never restarts the clock.
function useAssistantJob(entryID: string | undefined, sessionID: string) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<{ id: string; operation?: AIOperation } | null>(null)
  const { job, active: jobActive } = useJobStatus(pending?.id ?? null)
  const jobFailure =
    job.error?.message ??
    (job.data?.state === "failed" ? (job.data.error_message ?? t("aiTaskFailed")) : null)
  const cancel = useMutation({
    mutationFn: cancelJob,
    onSuccess: async (result) => {
      const queryKey = ["job", result.id]
      // A poll started before cancellation must not revive a stopped job.
      await queryClient.cancelQueries({ queryKey, exact: true })
      queryClient.setQueryData(queryKey, result)
    },
  })
  useEffect(() => {
    if (!pending || job.data?.state !== "succeeded") return
    const keys: string[][] = [["ai-usage"]]
    if (pending.operation && entryID) {
      keys.push(["ai-results", entryID], ["entries"], ["entry", entryID])
      if (pending.operation === "academic_tags") keys.push(["tags"])
    } else if (sessionID) keys.push(["ai-chat", sessionID])
    for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey })
  }, [job.data?.state, pending, entryID, queryClient, sessionID])
  return { pending, setPending, jobActive, jobFailure, cancel }
}

// One session coordinates article operations and chat turns. They share
// a single pending job and cancellation target, even when the tab changes.
function useAssistantSession(context: ChatContext, initialMessage?: string) {
  const queryClient = useQueryClient()
  const entryID = context.kind === "article" ? context.id : undefined
  const [sessionID, setSessionID] = useState("")
  const [message, setMessage] = useState(initialMessage ?? "")
  const {
    pending,
    setPending,
    jobActive,
    jobFailure,
    cancel: cancelMutation,
  } = useAssistantJob(entryID, sessionID)
  const chat = useQuery({
    queryKey: ["ai-chat", sessionID],
    queryFn: ({ signal }) => getAIChat(sessionID, signal),
    enabled: sessionID !== "",
    // The answer lands in the session, not in the job response, so the thread
    // is only worth polling while that job is still running: the panel polls the
    // session it already has and stops the moment the job settles.
    refetchInterval: () => (jobActive ? CHAT_POLL_MS : false),
  })
  const messages = chat.data?.messages ?? []
  const operationMutation = useMutation({
    mutationFn: ({
      operation,
      profile,
      targetLanguage,
    }: {
      operation: AIOperation
      profile: string
      targetLanguage: string
    }) => runAIOperation(entryID!, operation, profile, targetLanguage),
    onSuccess: (response, variables) => {
      setPending(response.job ? { id: response.job.id, operation: variables.operation } : null)
      if (response.result && entryID) cacheAIResult(queryClient, entryID, response.result)
    },
  })
  const chatMutation = useMutation({
    mutationFn: ({ profile, text }: { profile: string; text: string }) =>
      startChat(context, profile, text, sessionID || undefined),
    onSuccess: (response) => {
      setSessionID(response.session.id)
      setPending({ id: response.job.id })
      setMessage("")
      queryClient.setQueryData<AIChatSession>(["ai-chat", response.session.id], response.session)
    },
  })
  const runInFlight = chatMutation.isPending || (jobActive && !pending?.operation)
  const chatRunStart = runInFlight ? chatMutation.submittedAt : null
  const busy = jobActive || operationMutation.isPending || chatMutation.isPending
  const error = operationMutation.error ?? chatMutation.error ?? cancelMutation.error
  const clearPriorRun = () => {
    setPending(null)
    cancelMutation.reset()
  }
  return {
    jobActive,
    jobFailure,
    busy,
    runInFlight,
    chatRunStart,
    error,
    messages,
    message,
    setMessage,
    running: (mode: AIOperation) =>
      operationMutation.isPending || (jobActive && pending?.operation === mode),
    stop:
      pending && (jobActive || cancelMutation.isPending)
        ? () => cancelMutation.mutate(pending.id)
        : null,
    stopping: cancelMutation.isPending,
    run: (operation: AIOperation, profile: string, targetLanguage: string) => {
      clearPriorRun()
      chatMutation.reset()
      operationMutation.mutate({ operation, profile, targetLanguage })
    },
    send: (profile: string) => {
      clearPriorRun()
      operationMutation.reset()
      chatMutation.mutate({ profile, text: message.trim() })
    },
  }
}

export function AIWorkbench(props: AIWorkbenchProps) {
  const { locale, t } = useTranslation()
  const context = chatContext(props)
  const articleMode = context.kind === "article"
  const contextCount = context.count
  const [mode, setMode] = useState<AIOperation | "chat">(
    props.initialMode ?? (articleMode ? "summary" : "chat"),
  )
  const [profileID, setProfileID] = useState("")
  const [language, setLanguage] = useState(() => (locale === "zh-CN" ? "Chinese" : "English"))
  const activeProfile =
    props.profiles.find((profile) => profile.id === profileID && profile.enabled) ??
    preferredAIProfile(props.profiles)
  const activeProfileID = activeProfile?.id ?? ""

  const session = useAssistantSession(context, props.initialMessage)
  const { jobActive, jobFailure, busy, runInFlight, chatRunStart, messages, message, setMessage } =
    session
  const results = useQuery({
    queryKey: ["ai-results", props.entryID],
    queryFn: ({ signal }) => listAIResults(props.entryID!, signal),
    enabled: articleMode && props.profiles.length > 0,
  })
  const chatVisible = mode === "chat" || !articleMode
  const noConversation = messages.length === 0
  // A failed answer has no assistant row to carry it, so the job's own error is
  // the only copy of what went wrong: it belongs in the thread, next to the
  // question it failed to answer, not in a footnote under the composer.
  const answerFailure = chatVisible && !jobActive ? jobFailure : null
  // Docked = the thread owns the vertical space, so the composer sits at the
  // bottom of the panel and never moves when an answer arrives. Only the chat
  // panel docks; the article-mode operation results keep the scrolling body.
  const docked = chatVisible && Boolean(activeProfile)

  const latestResult = results.data?.items.find((item) => item.operation === mode)
  const error = session.error ?? (!chatVisible && jobFailure ? new Error(jobFailure) : null)
  const askLabel = t(context.label)
  const startOperation = (operation: AIOperation) => {
    if (!activeProfileID) {
      props.onConfigure()
      return
    }
    session.run(operation, activeProfileID, language)
  }
  const canSend = Boolean(message.trim()) && !busy && contextCount > 0
  const submitChat = (event: FormEvent) => {
    event.preventDefault()
    if (!activeProfileID) {
      props.onConfigure()
      return
    }
    if (!canSend) return
    session.send(activeProfileID)
  }
  const startResize = (event: PointerEvent<HTMLButtonElement>) => {
    if (window.innerWidth <= 900) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = props.width
    const move = (moveEvent: globalThis.PointerEvent) =>
      props.onWidthChange(
        Math.round(Math.min(600, Math.max(300, startWidth + startX - moveEvent.clientX))),
      )
    const stop = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", stop)
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", stop, { once: true })
  }

  const stopButton = session.stop && (
    <button
      className="button button--quiet ai-stop-control"
      type="button"
      disabled={session.stopping}
      onClick={session.stop}
    >
      <Stop />
      {t("aiStopGeneration")}
    </button>
  )
  return (
    <aside
      className={
        docked
          ? "ai-workbench ai-workbench--open ai-workbench--dock"
          : "ai-workbench ai-workbench--open"
      }
      style={{ width: props.width }}
      aria-label={t("aiAssistant")}
      aria-busy={jobActive || runInFlight}
    >
      <button
        className="ai-workbench__resize"
        type="button"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("resizeAIPanel")}
        aria-valuemin={300}
        aria-valuemax={600}
        aria-valuenow={props.width}
        onPointerDown={startResize}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") props.onWidthChange(Math.min(600, props.width + 16))
          if (event.key === "ArrowRight") props.onWidthChange(Math.max(300, props.width - 16))
        }}
      />
      <div className="ai-workbench__body" id="ai-workbench-panel">
        <div className="ai-workbench__header">
          <span className="ai-workbench__identity">
            <i>
              <AIIcon />
            </i>
            <span>
              <strong>ReFlow Insight</strong>
              <small>{props.contextLabel}</small>
            </span>
          </span>
          <button
            className="icon-button"
            type="button"
            aria-label={t("close")}
            title={t("close")}
            onClick={props.onClose}
          >
            <X />
          </button>
        </div>
        {!activeProfile ? (
          <section className="ai-setup">
            <h2>{t("aiSetupTitle")}</h2>
            <p>{t("aiSetupHint")}</p>
            <button className="button button--primary" type="button" onClick={props.onConfigure}>
              <Brain />
              {t("configureAI")}
            </button>
          </section>
        ) : (
          <>
            <div className="ai-workbench__controls">
              <select
                className="select-input ai-profile-select"
                aria-label={t("aiProvider")}
                value={activeProfileID}
                onChange={(event) => setProfileID(event.target.value)}
              >
                {props.profiles
                  .filter((profile) => profile.enabled)
                  .map((profile) => (
                    <option value={profile.id} key={profile.id}>
                      {profile.name}
                    </option>
                  ))}
              </select>
              <select
                className="select-input ai-language-select"
                aria-label={t("aiResponseLanguage")}
                value={language}
                onChange={(event) => setLanguage(event.target.value)}
              >
                <option value="English">{t("english")}</option>
                <option value="Chinese">{t("chinese")}</option>
                <option value="Japanese">{t("japanese")}</option>
                <option value="Spanish">{t("spanish")}</option>
                <option value="French">{t("french")}</option>
                <option value="German">{t("german")}</option>
              </select>
            </div>
            {articleMode && (
              <div className="ai-mode-tabs" role="tablist" aria-label={t("aiAssistant")}>
                {operations.map((operation) => {
                  const Icon = operation.icon
                  return (
                    <button
                      className={
                        mode === operation.id ? "ai-mode-tab ai-mode-tab--active" : "ai-mode-tab"
                      }
                      type="button"
                      role="tab"
                      aria-selected={mode === operation.id}
                      key={operation.id}
                      onClick={() => setMode(operation.id)}
                    >
                      <Icon />
                      {t(operation.labelKey)}
                    </button>
                  )
                })}
                <button
                  className={mode === "chat" ? "ai-mode-tab ai-mode-tab--active" : "ai-mode-tab"}
                  type="button"
                  role="tab"
                  aria-selected={mode === "chat"}
                  onClick={() => setMode("chat")}
                >
                  <ChatCircle />
                  {t("chat")}
                </button>
              </div>
            )}
            {chatVisible ? (
              <div
                className={noConversation ? "ai-chat ai-chat--empty" : "ai-chat"}
                id="ai-tool-panel"
                role="tabpanel"
              >
                {noConversation && !runInFlight && (
                  <OpeningSuggestions
                    context={context}
                    total={props.contextTotal}
                    setMessage={setMessage}
                  />
                )}
                <ChatThread
                  messages={messages}
                  profileName={activeProfile.name}
                  started={chatRunStart}
                  failure={answerFailure}
                />
                <form className="ai-chat__form ai-chat__composer" onSubmit={submitChat}>
                  <textarea
                    className="text-input ai-chat__input"
                    aria-label={askLabel}
                    placeholder={askLabel}
                    maxLength={4000}
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                  />
                  {/* row-reverse on purpose: the send button is the first stop for
                      the keyboard and the last one on screen, so `stop` never moves
                      out of the slot to its left. */}
                  <div className="ai-chat__actions">
                    <button
                      className="button button--primary ai-chat__send"
                      type="submit"
                      disabled={!canSend}
                    >
                      <ChatCircle />
                      {t("ask")}
                    </button>
                    {stopButton}
                  </div>
                </form>
              </div>
            ) : (
              <ArticleOperation
                mode={mode}
                result={latestResult}
                onRun={startOperation}
                busy={busy}
                running={session.running(mode)}
              >
                {stopButton}
              </ArticleOperation>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error.message}
              </p>
            )}
          </>
        )}
      </div>
    </aside>
  )
}

function ArticleOperation({
  mode,
  result,
  onRun,
  busy,
  running,
  children,
}: {
  mode: AIOperation
  result?: AIResult
  onRun: (operation: AIOperation) => void
  busy: boolean
  running: boolean
  children: ReactNode
}) {
  const { t, locale } = useTranslation()
  return (
    <div className="ai-operation" id="ai-tool-panel" role="tabpanel">
      <button
        className="button button--primary"
        type="button"
        disabled={busy}
        onClick={() => onRun(mode)}
      >
        {running ? <CircleNotch className="spin" /> : <Brain />}
        {t("run")} {t(operations.find((item) => item.id === mode)?.labelKey ?? "summary")}
      </button>
      {children}
      {result && (
        <div className="ai-result" aria-live="polite">
          <p>{formatAIResult(result)}</p>
          <small>
            {new Intl.NumberFormat(locale).format(result.usage.total_tokens ?? 0)} {t("tokens")}
          </small>
        </div>
      )}
    </div>
  )
}
