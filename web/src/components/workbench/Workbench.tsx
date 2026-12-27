import { usePaperActions } from "./usePaperActions"
import { useWorkbenchData } from "./useWorkbenchData"
import { useQuery } from "@tanstack/react-query"
import { Sparkle } from "@phosphor-icons/react"
import type { PanelPage } from "./ResearchPanel"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { AI_CONTEXT_CAP, listPreferences, listResearchTags } from "../../api/client"
import type { AIProfile, ResearchPaper } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { useLocalDay } from "../../lib/useLocalDay"
import { useOnlineState } from "../../lib/online"
import { useReaderStore, type WorkbenchModule, type WorkbenchTab } from "../../store/reader"
import { AIWorkbench } from "../AIWorkbench"
import { ConfirmDialog } from "../ConfirmDialog"
import { CalendarPage } from "./CalendarPage"
import { Dashboard } from "./Dashboard"
import { PublishedPage } from "./PublishedPage"
import { ResearchPage } from "./ResearchPage"
import { SubmittedPage } from "./SubmittedPage"
import { RESEARCH_TABS } from "./researchTabs"
import { TaskManagement } from "./TaskManagement"
import { formatDeadline, parseDeadline } from "./utils"

// 个人工作台的三个一级模块：任务管理、日历、科研工作台。日历从科研子标签
// 升上来之后，科研工作台只剩四张表；选中任务或日历时不再渲染科研标签条。
const MODULES: Array<{ id: WorkbenchModule; labelKey: string }> = [
  { id: "calendar", labelKey: "moduleCalendar" },
  { id: "tasks", labelKey: "moduleTasks" },
  { id: "research", labelKey: "moduleResearch" },
]

// `/ai/paper-chat` accepts 1..20 ids; anything longer is a 400. The cap lives in
// the api layer because the panel has to print it when it bites (see contextTotal).

function truncateTitle(title: string): string {
  const trimmed = title.trim()
  if (trimmed.length === 0) return "—"
  return trimmed.length > 36 ? `${trimmed.slice(0, 36)}…` : trimmed
}

function aiContextKey(tab: WorkbenchTab): string {
  if (tab === "research") return "aiContextResearch"
  if (tab === "submitted") return "aiContextSubmitted"
  if (tab === "published") return "aiContextPublished"
  return "aiContextOverview"
}

const pageLabels = {
  dashboard: ["researchOverview", "researchOverviewSubtitle"],
  research: ["workingPapers", "workingPapersSubtitle"],
  submitted: ["submissions", "submissionsSubtitle"],
  published: ["publications", "publicationsSubtitle"],
  tasks: ["moduleTasks", "tasksModuleSubtitle"],
  calendar: ["calendar", "calendarSubtitle"],
} as const

export interface WorkbenchProps {
  onPanel?: (page: PanelPage, paperID?: string) => void
  initialPaperID?: string
  initialMessage?: string
  onJumpConsumed?: () => void
  /** The shell owns the AI toggle so one button drives reader and workbench. */
  aiOpen?: boolean
  aiProfiles?: AIProfile[]
  aiPanelWidth?: number
  onAIPanelWidthChange?: (width: number) => void
  onAskAI?: () => void
  onCloseAI?: () => void
  onConfigureAI?: () => void
  onOpenPreferences?: () => void
  onOpenReader?: () => void
}

export function Workbench(props: WorkbenchProps) {
  const { t } = useTranslation()
  const online = useOnlineState()
  const tab = useReaderStore((state) => state.workbenchTab)
  const setTab = useReaderStore((state) => state.setWorkbenchTab)
  const digestRunRef = useRef<(() => void) | null>(null)
  const [digestState, handleDigestState] = useState({ running: false, hasText: false })
  const registerDigestRun = useCallback((run: (() => void) | null) => {
    digestRunRef.current = run
  }, [])
  const aiProfiles = props.aiProfiles ?? []
  const aiReady = aiProfiles.some((profile) => profile.enabled)
  const todayLabel = formatDeadline(new Date(useLocalDay())).replaceAll("-", ".")
  // 模块选择存在 reader store 里（和 appView、栏宽同一条 persist 通道）：
  // 这是"用户上次在看哪一块"，重开应用该回到同一块，而不是每次都回科研。
  const workbenchModule = useReaderStore((state) => state.workbenchModule)
  const setWorkbenchModule = useReaderStore((state) => state.setWorkbenchModule)
  const setTaskView = useReaderStore((state) => state.setTaskView)
  const setTaskFocus = useReaderStore((state) => state.setTaskFocus)
  const taskFocus = useReaderStore((state) => state.taskFocus)
  const clearTaskFocus = useReaderStore((state) => state.clearTaskFocus)
  const [focusPaperID, setFocusPaperID] = useState<string | null>(props.initialPaperID ?? null)
  const shellRef = useRef<HTMLDivElement>(null)
  const [openRowID, setOpenRowID] = useState<string | null>(props.initialPaperID ?? null)
  const { onJumpConsumed } = props
  useEffect(() => {
    onJumpConsumed?.()
  }, [onJumpConsumed])
  // Stable so the submissions page's jump effect does not re-run every render.
  const clearFocus = useCallback(() => setFocusPaperID(null), [])

  const {
    queries: results,
    research,
    submitted,
    published,
    calendarPapers,
    papers,
    quickTasks,
    taskThreads,
  } = useWorkbenchData()
  const isLoading = results.some((result) => result.isPending)
  const hasError = results.some((result) => result.isError)
  const retryAll = () => {
    for (const result of results) void result.refetch()
  }

  // The assistant answers about the rows the owner is looking at. Expansion
  // state lives inside each page component, which the shell does not own, so it
  // is read back from the markup the pages already produce: a row is
  // `tr[data-paper-id]` and its toggle carries `aria-expanded`. Changing tab
  // drops the focus here (an event handler, not an effect) because the new tab
  // has no expanded row yet.
  const selectTab = useCallback(
    (next: WorkbenchTab) => {
      setOpenRowID(null)
      setTab(next)
    },
    [setTab],
  )

  useEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    let frame = 0
    const read = () => {
      const toggle = shell.querySelector<HTMLElement>('[data-paper-id] [aria-expanded="true"]')
      // Read the attribute, not `dataset.paperID`: the camelCase key for
      // `data-paper-id` is `paperId`, so the dataset form silently returned
      // undefined and the context never narrowed.
      const id = toggle?.closest("[data-paper-id]")?.getAttribute("data-paper-id") ?? null
      setOpenRowID((current) => (current === id ? current : id))
    }
    // React attaches its handlers at the root container, i.e. above this
    // bubble-phase listener, so the state update it schedules has to be given a
    // frame before the DOM reflects the new expanded row.
    const onClick = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(read)
    }
    shell.addEventListener("click", onClick)
    return () => {
      shell.removeEventListener("click", onClick)
      window.cancelAnimationFrame(frame)
    }
  }, [tab])

  // Paper set per tab: the calendar shows the deadlines that actually exist on
  // either table — an internal due date on a 在研 paper counts just as much as a
  // submission date — so it scopes to papers carrying one and the overview spans
  // the whole workspace. An expanded row narrows the context to that single paper.
  const tabPapers = useMemo<ResearchPaper[]>(() => {
    if (workbenchModule === "calendar") {
      return calendarPapers
        .flatMap((paper) => {
          const date = parseDeadline(paper.deadline)
          return date ? [{ paper, deadline: date.getTime() }] : []
        })
        .sort((a, b) => a.deadline - b.deadline)
        .map((row) => row.paper)
    }
    if (tab === "research") return research
    if (tab === "submitted") return submitted
    if (tab === "published") return published
    return papers
  }, [calendarPapers, papers, published, research, submitted, tab, workbenchModule])

  const focusedPaper = openRowID
    ? (tabPapers.find((paper) => paper.id === openRowID) ?? null)
    : null
  const aiPaperIDs = useMemo(
    () =>
      (focusedPaper ? [focusedPaper] : tabPapers.slice(0, AI_CONTEXT_CAP)).map((paper) => paper.id),
    [focusedPaper, tabPapers],
  )
  const aiContextLabel = focusedPaper
    ? `${t("aiContextFocusedPaper")} · ${truncateTitle(focusedPaper.title)}`
    : `${t(workbenchModule === "calendar" ? "aiContextCalendar" : aiContextKey(tab))} · ${tabPapers.length}`
  // Calendar, digest and overview drill-downs all open the identified paper in its own table.
  const openPaperFromDigest = useCallback(
    (paperID: string) => {
      const found = papers.find((paper) => paper.id === paperID)
      if (!found) return
      setWorkbenchModule("research")
      setFocusPaperID(paperID)
      selectTab(found.kind)
      setOpenRowID(paperID)
    },
    [papers, selectTab, setWorkbenchModule],
  )
  const preferences = useQuery({
    queryKey: ["preferences"],
    queryFn: ({ signal }) => listPreferences(signal),
  })
  const crossrefEmail = useMemo(() => {
    const raw = preferences.data?.items?.["crossref_email"]
    return typeof raw === "string" ? raw : ""
  }, [preferences.data])

  // 标签调色板：服务端按 position 升序返回，前端直接按下标取色/排序。
  const tagsQuery = useQuery({
    queryKey: ["research-tags"],
    queryFn: ({ signal }: { signal: AbortSignal }) => listResearchTags(signal),
  })
  const tagItems = tagsQuery.data?.tags
  const tags = useMemo(() => tagItems ?? [], [tagItems])

  const openTaskFromCalendar = useCallback(
    (kind: "quick" | "assignment", taskID: string) => {
      setWorkbenchModule("tasks")
      setTaskView(kind === "quick" ? "quick" : "long")
      setTaskFocus({ kind, id: taskID })
    },
    [setTaskFocus, setTaskView, setWorkbenchModule],
  )
  const actions = usePaperActions({
    online,
    papers,
    published,
    quickTasks,
    crossrefEmail,
    openTaskFromCalendar,
  })

  const runOverviewDigest = () => (aiReady ? digestRunRef.current?.() : props.onConfigureAI?.())

  const isTasks = workbenchModule === "tasks"
  const isCalendar = workbenchModule === "calendar"
  const isResearch = workbenchModule === "research"
  const view = isResearch ? tab : workbenchModule
  const [heading, subheading] = pageLabels[view]

  return (
    <div className="wb-shell" ref={shellRef}>
      <div className="wb-main" data-wb-tab={view}>
        {/* 模块切换条。它是 role="group" 而不是第二条 <nav>：这一屏本来就有一条
            导航（下面那五格），多一条同级 landmark 会让"这页有几条导航"变得读不出
            来，而这一排只是在一块板子和五张表之间二选一。 */}
        <div className="wb-nav wb-task-module-nav" role="group" aria-label={t("workbench")}>
          {MODULES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`wb-nav-item ${workbenchModule === entry.id ? "wb-nav-item--active" : ""}`}
              aria-current={workbenchModule === entry.id ? "page" : undefined}
              onClick={() => setWorkbenchModule(entry.id)}
            >
              <span>{t(entry.labelKey)}</span>
            </button>
          ))}
        </div>
        {isResearch && (
          <nav className="wb-nav wb-research-nav" aria-label={t("moduleResearch")}>
            {RESEARCH_TABS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`wb-nav-item ${tab === entry.id ? "wb-nav-item--active" : ""}`}
                aria-current={tab === entry.id ? "page" : undefined}
                onClick={() => selectTab(entry.id)}
              >
                <entry.Icon size={15} weight={tab === entry.id ? "fill" : "regular"} />
                <span>{t(entry.labelKey)}</span>
              </button>
            ))}
          </nav>
        )}
        {!online && (
          <div className="offline-banner" role="status">
            {t("workbenchOfflineHint")}
          </div>
        )}
        <header className="wb-header">
          <div>
            <div className="wb-eyebrow">{t("eyebrowPersonalManagement")}</div>
            <h1>{t(heading)}</h1>
            <p>{t(subheading)}</p>
          </div>
          {isTasks && (
            <button
              type="button"
              className="wb-date-link"
              onClick={() => setWorkbenchModule("calendar")}
            >
              {t("calendar")} · {todayLabel}
            </button>
          )}
          {isResearch &&
            (tab === "dashboard" ? (
              <div className="wb-overview-actionbar">
                <button
                  type="button"
                  className="wb-overview-date wb-overview-link"
                  aria-label={t("calendar") + " · " + todayLabel}
                  onClick={() => setWorkbenchModule("calendar")}
                >
                  {todayLabel}
                </button>
                <button
                  type="button"
                  className="wb-btn wb-btn--primary"
                  disabled={
                    digestState.running ||
                    (!aiReady && !props.onConfigureAI) ||
                    isLoading ||
                    hasError
                  }
                  onClick={runOverviewDigest}
                >
                  <Sparkle size={14} weight="fill" aria-hidden="true" />
                  {digestState.running
                    ? t("overviewGenerating")
                    : !aiReady
                      ? t("configureAI")
                      : digestState.hasText
                        ? t("overviewRegenerate")
                        : t("overviewGenerate")}
                </button>
              </div>
            ) : (
              <div className="wb-status-bar" role="group" aria-label={t("moduleResearch")}>
                {(
                  [
                    ["research", research.length, t("researchCount")],
                    ["submitted", submitted.length, t("submittedCount")],
                    ["published", published.length, t("publishedCount")],
                  ] as const
                ).map(([key, count, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="wb-status-item"
                    aria-current={tab === key ? "page" : undefined}
                    onClick={() => selectTab(key)}
                  >
                    <strong>{count}</strong>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            ))}
        </header>
        {props.onPanel && (
          <div className="rf-tools" role="group" aria-label={t("workbench")}>
            {(
              [
                "globalSearch",
                "dailyFocus",
                "researchArchive",
                "ideaBook",
                "weeklyReport",
                "localTrash",
              ] as const
            ).map((page) => (
              <button
                type="button"
                key={page}
                onClick={() => props.onPanel?.(page, openRowID ?? undefined)}
              >
                {t(page)}
              </button>
            ))}
          </div>
        )}
        <section className="wb-content">
          {isTasks ? (
            <TaskManagement
              onOpenPaper={openPaperFromDigest}
              offline={!online}
              focus={taskFocus}
              onFocusConsumed={clearTaskFocus}
            />
          ) : hasError ? (
            <div className="wb-empty" role="alert">
              <p>{t("papersLoadFailed")}</p>
              <button type="button" className="wb-btn" onClick={retryAll}>
                {t("retry")}
              </button>
            </div>
          ) : isLoading ? (
            <div className="wb-empty">{t("loading")}</div>
          ) : isCalendar ? (
            <CalendarPage
              papers={calendarPapers}
              aiProfiles={aiProfiles}
              onConfigureAI={props.onConfigureAI}
              onAskAI={props.onAskAI}
              onSelectPaper={openPaperFromDigest}
              quickTasks={quickTasks}
              taskThreads={taskThreads}
              onSelectTask={openTaskFromCalendar}
            />
          ) : (
            <>
              {tab === "dashboard" && (
                <Dashboard
                  research={research}
                  submitted={submitted}
                  published={published}
                  tags={tags}
                  aiProfiles={aiProfiles}
                  onConfigureAI={props.onConfigureAI}
                  onAskAI={props.onAskAI}
                  onOpenPaper={openPaperFromDigest}
                  onNavigate={(next) => {
                    if (next === "calendar") {
                      setWorkbenchModule("calendar")
                      return
                    }
                    selectTab(next)
                  }}
                  onRunDigest={aiReady || props.onConfigureAI ? runOverviewDigest : undefined}
                  digestRunning={digestState.running}
                  onOpenTasks={() => setWorkbenchModule("tasks")}
                  onOpenPreferences={props.onOpenPreferences}
                  onOpenReader={props.onOpenReader}
                  onRegisterDigestRun={registerDigestRun}
                  onDigestStateChange={handleDigestState}
                />
              )}
              {tab === "research" && (
                <ResearchPage
                  {...actions.page("research")}
                  {...actions.nextActions}
                  focusPaperID={focusPaperID}
                  onFocusConsumed={clearFocus}
                  papers={research}
                  tags={tags}
                  onMove={(id) => actions.move(id, "submitted")}
                  onCreateTag={actions.createTag}
                />
              )}
              {tab === "submitted" && (
                <SubmittedPage
                  {...actions.page("submitted")}
                  {...actions.nextActions}
                  papers={submitted}
                  focusPaperID={focusPaperID}
                  onFocusConsumed={clearFocus}
                  onMove={(id) => actions.move(id, "published")}
                  onMoveBack={(id) => actions.move(id, "research")}
                />
              )}
              {tab === "published" && (
                <PublishedPage
                  {...actions.page("published")}
                  {...actions.citations}
                  focusPaperID={focusPaperID}
                  onFocusConsumed={clearFocus}
                  papers={published}
                  aiProfiles={aiProfiles}
                />
              )}
            </>
          )}
        </section>
      </div>
      {props.aiOpen && (
        <AIWorkbench
          paperIDs={aiPaperIDs}
          initialMessage={props.initialMessage}
          contextTotal={focusedPaper ? aiPaperIDs.length : tabPapers.length}
          profiles={aiProfiles}
          width={props.aiPanelWidth ?? 380}
          contextLabel={aiContextLabel}
          initialMode="chat"
          onWidthChange={props.onAIPanelWidthChange ?? (() => {})}
          onClose={props.onCloseAI ?? (() => {})}
          onConfigure={props.onConfigureAI ?? (() => {})}
        />
      )}
      <ConfirmDialog {...actions.confirmation} />
    </div>
  )
}
