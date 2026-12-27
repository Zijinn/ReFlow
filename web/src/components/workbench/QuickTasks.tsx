import { useQuickTasks } from "./useWorkbenchData"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  CalendarBlank,
  Check,
  Lightning,
  Plus,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import { createQuickTask, deleteQuickTask, listQuickTasks, updateQuickTask } from "../../api/client"
import type { QuickTask } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { useOnlineState } from "../../lib/online"
import { toast } from "../../store/toast"
import type { TaskFocus } from "../../store/reader"
import { ConfirmDialog } from "../ConfirmDialog"
import { GanttDays, GanttToolbar, GanttTrack } from "./gantt"
import { useGanttWindow } from "./ganttUtils"
import { DatePickerCell, EmptyState, InlineText } from "./shared"
import { QUICK_TASK_QUERY_KEY } from "./taskQueryKeys"
import "./gantt.css"
import { taskUrgency } from "./utils"

import { groupQuickTasks, type QuickTaskGroup } from "./quickTaskGroups"
import { QuickTaskSync } from "./QuickTaskSync"
import { useLocalDay } from "../../lib/useLocalDay"

export function QuickTasks(props: {
  onOpenPaper?: (id: string) => void
  offline?: boolean
  onOpenTimeline?: () => void
  focus?: TaskFocus | null
  onFocusConsumed?: () => void
}) {
  const { t } = useTranslation()
  const { focus, onFocusConsumed } = props
  const queryClient = useQueryClient()
  const detected = useOnlineState()
  const online = props.offline === undefined ? detected : !props.offline
  const [title, setTitle] = useState("")
  const [startDate, setStartDate] = useState("")
  const [dueDate, setDueDate] = useState("")
  const [showCompleted, setShowCompleted] = useState(props.focus?.kind === "quick")
  const [finishedPaper, setFinishedPaper] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [checkAnimation, setCheckAnimation] = useState<{
    id: string
    kind: "complete" | "reopen"
  } | null>(null)
  const [toggleBusy, setToggleBusy] = useState(false)
  const pendingLayout = useRef<{
    before: Map<string, DOMRect>
    id: string
    direction: "complete" | "reopen"
    hadFocus: boolean
  } | null>(null)
  const gantt = useGanttWindow()
  const tasksQuery = useQuickTasks()
  const [showArchived, setShowArchived] = useState(false)
  const archiveQuery = useQuery({
    queryKey: [...QUICK_TASK_QUERY_KEY, "archived"],
    queryFn: ({ signal }) => listQuickTasks(signal, true),
    enabled: showArchived,
  })
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: QUICK_TASK_QUERY_KEY })
  }
  const requireOnline = (): boolean => {
    if (online) return true
    toast(t("workbenchOfflineHint"))
    return false
  }

  const createMutation = useMutation({
    mutationFn: () =>
      createQuickTask({
        title: title.trim(),
        start_date: startDate,
        due_date: dueDate,
      }),
    onSuccess: () => {
      setTitle("")
      setStartDate("")
      setDueDate("")
      invalidate()
    },
    onError: () => toast(t("taskCreateFailed")),
  })
  const updateMutation = useMutation({
    mutationFn: (input: { id: string; patch: Parameters<typeof updateQuickTask>[1] }) =>
      updateQuickTask(input.id, input.patch),
    onSuccess: invalidate,
    onError: () => toast(t("taskUpdateFailed")),
  })
  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteQuickTask(id),
    onSuccess: invalidate,
    onError: () => toast(t("taskDeleteFailed")),
  })
  const tasks = useMemo(() => tasksQuery.data?.items ?? [], [tasksQuery.data?.items])
  useLayoutEffect(() => {
    const pending = pendingLayout.current
    if (!pending) return
    pendingLayout.current = null
    for (const row of document.querySelectorAll<HTMLElement>("[data-quick-task-id]")) {
      const id = row.dataset.quickTaskId
      if (!id) continue
      const before = pending.before.get(id)
      if (!before) continue
      const after = row.getBoundingClientRect()
      const dx = before.left - after.left
      const dy = before.top - after.top
      const moving = id === pending.id
      if (!moving && Math.abs(dx) < 1 && Math.abs(dy) < 1) continue
      row.style.transition = "none"
      row.style.transform = `translate(${dx}px, ${dy}px)`
      if (moving) {
        row.style.opacity = pending.direction === "complete" ? "1" : "0.66"
      }
      // Force the starting transform to paint before enabling the transition.
      void row.offsetHeight
      window.requestAnimationFrame(() => {
        row.style.transition = "transform 300ms cubic-bezier(0.2, 0.75, 0.2, 1), opacity 300ms ease"
        row.style.transform = "translate(0, 0)"
        if (moving) row.style.opacity = ""
      })
      window.setTimeout(() => {
        row.style.transition = ""
        row.style.transform = ""
        row.style.opacity = ""
      }, 360)
    }
    if (pending.hadFocus) {
      document
        .querySelector<HTMLElement>(`[data-quick-task-id="${pending.id}"] .wb-tm-check`)
        ?.focus({ preventScroll: true })
    }
  }, [tasksQuery.data])
  useEffect(() => {
    if (!focus || focus.kind !== "quick") return
    const row = document.querySelector(`[data-quick-task-id="${focus.id}"]`)
    if (!row) return
    row.scrollIntoView?.({ block: "center", behavior: "smooth" })
    row.classList.add("wb-row--flash")
    const timer = window.setTimeout(() => row.classList.remove("wb-row--flash"), 1600)
    onFocusConsumed?.()
    return () => window.clearTimeout(timer)
  }, [focus, onFocusConsumed, tasks])
  const today = useLocalDay()
  const { groupedOpen, openCount, completed, overdueCount, datedCount } = useMemo(
    () => groupQuickTasks(tasks, new Date(today)),
    [tasks, today],
  )
  const groupLabels: Record<QuickTaskGroup, string> = {
    overdue: t("taskQuickGroupOverdue"),
    today: t("taskQuickGroupToday"),
    next7: t("taskQuickGroupNext7"),
    later: t("taskQuickGroupLater"),
    unscheduled: t("taskQuickGroupUnscheduled"),
  }

  const add = () => {
    if (!title.trim() || !requireOnline()) return
    createMutation.mutate()
  }

  const update = (id: string, patch: Parameters<typeof updateQuickTask>[1]) => {
    if (!requireOnline()) return
    updateMutation.mutate({ id, patch })
  }
  const captureRowRects = () => {
    const rects = new Map<string, DOMRect>()
    for (const row of document.querySelectorAll<HTMLElement>("[data-quick-task-id]")) {
      const id = row.dataset.quickTaskId
      if (id) rects.set(id, row.getBoundingClientRect())
    }
    return rects
  }
  const toggleTask = async (task: QuickTask, hadFocus: boolean) => {
    if (toggleBusy || !requireOnline()) return
    const next = !task.completed
    const direction = next ? "complete" : "reopen"
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false
    const before = reduced ? null : captureRowRects()
    setToggleBusy(true)
    if (!reduced) {
      setCheckAnimation({ id: task.id, kind: direction })
      await new Promise((resolve) =>
        window.setTimeout(resolve, direction === "complete" ? 280 : 230),
      )
    }
    try {
      const updated = await updateQuickTask(task.id, { completed: next })
      setFinishedPaper(next ? updated.paper_id : null)
      if (next) setShowCompleted(true)
      if (!reduced && before) {
        if (next) {
          // Let the expanded completed section commit before the row moves into it.
          await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
        }
        pendingLayout.current = { before, id: task.id, direction, hadFocus }
      }
      queryClient.setQueryData(
        QUICK_TASK_QUERY_KEY,
        (current: { items: QuickTask[] } | undefined) =>
          current
            ? {
                ...current,
                items: current.items.map((item) => (item.id === task.id ? updated : item)),
              }
            : current,
      )
      setCheckAnimation(null)
      if (reduced) {
        setToggleBusy(false)
        if (hadFocus) {
          window.setTimeout(() => {
            document
              .querySelector<HTMLElement>(`[data-quick-task-id="${task.id}"] .wb-tm-check`)
              ?.focus({ preventScroll: true })
          }, 0)
        }
      } else {
        window.setTimeout(() => setToggleBusy(false), 380)
      }
    } catch {
      setCheckAnimation(null)
      setToggleBusy(false)
      toast(t("taskUpdateFailed"))
    }
  }
  const renderRow = (task: QuickTask) => (
    <QuickRow
      onOpenPaper={props.onOpenPaper}
      key={task.id}
      task={task}
      window={gantt}
      onUpdate={update}
      onToggle={(task, hadFocus) => {
        void toggleTask(task, hadFocus)
      }}
      toggleBusy={toggleBusy}
      checkAnimation={checkAnimation?.id === task.id ? checkAnimation.kind : undefined}
      onDelete={() => setConfirm(task.id)}
    />
  )

  let body
  if (tasksQuery.isError) {
    body = (
      <div className="wb-empty" role="alert">
        <p>{t("taskLoadFailed")}</p>
        <button type="button" className="wb-btn" onClick={() => void tasksQuery.refetch()}>
          {t("retry")}
        </button>
      </div>
    )
  } else if (tasksQuery.isPending) {
    body = <div className="wb-empty">{t("loading")}</div>
  } else if (tasks.length === 0) {
    body = (
      <EmptyState
        icon={<Lightning weight="duotone" aria-hidden="true" />}
        title={t("taskQuickEmptyTitle")}
        hint={t("taskQuickEmptyHint")}
        actionLabel={t("taskQuickAdd")}
        onAction={() => document.getElementById("wb-quick-title")?.focus()}
      />
    )
  } else {
    body = (
      <div className="wb-tm-quick-table-scroll">
        <div className="wb-tm-quick-table">
          <div className="wb-tm-quick-table-head">
            <span />
            <span>{t("taskTableTask")}</span>
            <span>{t("taskQuickTags")}</span>
            <span>{t("taskTableTime")}</span>
            <span>{t("taskQuickNotes")}</span>
            <div className="wb-tm-quick-axis" aria-label={t("taskTableAxis")}>
              <GanttDays window={gantt} />
            </div>
            <span />
          </div>
          {groupedOpen.map((group) => (
            <section
              key={group.key}
              className="wb-tm-quick-group"
              aria-labelledby={`wb-quick-group-${group.key}`}
            >
              <h3
                id={`wb-quick-group-${group.key}`}
                className={`wb-tm-quick-group-head ${
                  group.key === "overdue"
                    ? "wb-tm-quick-group-head--warn"
                    : group.key === "today" || group.key === "next7"
                      ? "wb-tm-quick-group-head--soon"
                      : group.key === "later"
                        ? "wb-tm-quick-group-head--future"
                        : ""
                }`}
              >
                <span>{groupLabels[group.key]}</span>
                <b>{group.tasks.length}</b>
              </h3>
              <ul className="wb-tm-quick-list">{group.tasks.map(renderRow)}</ul>
            </section>
          ))}
          {completed.length > 0 && (
            <div className="wb-tm-quick-done">
              <button
                type="button"
                className="wb-tm-quick-done-toggle"
                aria-expanded={showCompleted}
                onClick={() => setShowCompleted((current) => !current)}
              >
                <Check size={13} weight="bold" aria-hidden="true" />
                {t("taskQuickCompleted")}
                <b>{completed.length}</b>
              </button>
              {showCompleted && <ul className="wb-tm-quick-list">{completed.map(renderRow)}</ul>}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="wb-tm-quick">
      {finishedPaper && props.onOpenPaper && (
        <div className="rf-followup" role="status">
          <button className="wb-btn" onClick={() => props.onOpenPaper?.(finishedPaper)}>
            {t("reviewNextAction")}
          </button>
          <button className="wb-btn" onClick={() => setFinishedPaper(null)}>
            {t("close")}
          </button>
        </div>
      )}
      <div className="wb-tm-quick-head">
        <div>
          <h2>{t("taskQuickTitle")}</h2>
          <p>{t("taskQuickSubtitle")}</p>
        </div>
        <div className="wb-tm-quick-meta">
          <span>
            {openCount} {t("taskQuickOpenUnit")}
          </span>
          {overdueCount > 0 && (
            <span className="wb-tm-overdue-text">
              <WarningCircle size={13} weight="fill" aria-hidden="true" />
              {overdueCount} {t("taskTimelineStatOverdue")}
            </span>
          )}
          <QuickTaskSync online={online} invalidate={invalidate} />
          {props.onOpenTimeline && (
            <button type="button" className="wb-btn" onClick={props.onOpenTimeline}>
              <CalendarBlank size={14} aria-hidden="true" />
              {t("taskViewTimeline")}
            </button>
          )}
        </div>
      </div>

      <form
        className="wb-tm-quick-add"
        onSubmit={(event) => {
          event.preventDefault()
          add()
        }}
      >
        <div className="wb-tm-quick-add-title">
          <Lightning size={16} weight="fill" aria-hidden="true" />
          <input
            id="wb-quick-title"
            className="text-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("taskQuickPlaceholder")}
            aria-label={t("taskQuickPlaceholder")}
          />
        </div>
        <DatePickerCell
          value={startDate}
          placeholder={t("taskStartDate")}
          ariaLabel={t("taskStartDate")}
          onCommit={setStartDate}
        />
        <DatePickerCell
          value={dueDate}
          placeholder={t("deadlineLabel")}
          ariaLabel={t("deadlineLabel")}
          onCommit={setDueDate}
        />
        <button
          type="submit"
          className="wb-btn wb-btn--primary"
          disabled={!title.trim() || createMutation.isPending}
        >
          <Plus size={14} weight="bold" aria-hidden="true" />
          {t("taskQuickAdd")}
        </button>
      </form>

      <div className="wb-tm-quick-summary">
        <span>{t("taskQuickDated").replace("{count}", String(datedCount))}</span>
        <span>{t("taskQuickHint")}</span>
      </div>
      <GanttToolbar window={gantt} />

      {body}
      <section className="wb-tm-quick-done">
        <button
          type="button"
          className="wb-tm-quick-done-toggle"
          aria-expanded={showArchived}
          onClick={() => setShowArchived((current) => !current)}
        >
          <Archive size={14} aria-hidden="true" />
          {t("taskQuickArchived")}
        </button>
        {showArchived &&
          (archiveQuery.isError ? (
            <div role="alert">
              {t("taskLoadFailed")}
              <button type="button" className="wb-btn" onClick={() => void archiveQuery.refetch()}>
                {t("retry")}
              </button>
            </div>
          ) : archiveQuery.isPending ? (
            <span role="status">{t("loading")}</span>
          ) : archiveQuery.data.items.length === 0 ? (
            <span className="field-hint">{t("taskArchiveEmpty")}</span>
          ) : (
            <ul className="wb-tm-quick-list">
              {archiveQuery.data.items.map((task) => (
                <li key={task.id} className="wb-tm-archive-row">
                  <span>
                    {task.title} ·{" "}
                    <time dateTime={task.completed_at}>
                      {new Date(task.completed_at).toLocaleDateString()}
                    </time>
                  </span>
                  <button
                    className="wb-btn"
                    type="button"
                    aria-label={`${t("taskRestoreCompleted")} · ${task.title}`}
                    disabled={!online || updateMutation.isPending}
                    onClick={() =>
                      updateMutation.mutate(
                        { id: task.id, patch: { archived: false } },
                        { onSuccess: () => setShowCompleted(true) },
                      )
                    }
                  >
                    {t("taskRestoreCompleted")}
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </section>
      <ConfirmDialog
        open={confirm !== null}
        message={t("taskQuickDeleteConfirm")}
        onOpenChange={(openState) => {
          if (!openState) setConfirm(null)
        }}
        onConfirm={() => {
          const id = confirm
          setConfirm(null)
          if (id && requireOnline()) deleteMutation.mutate(id)
        }}
      />
    </div>
  )
}

function QuickTagEditor(props: { tags: string[]; onChange: (tags: string[]) => void }) {
  const { t } = useTranslation()
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState("")
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (adding) inputRef.current?.focus()
  }, [adding])

  const commit = () => {
    const next = [...props.tags]
    for (const raw of draft.split(/[,，]/)) {
      const tag = raw.trim()
      if (!tag || next.length >= 12) continue
      if (!next.some((entry) => entry.toLowerCase() === tag.toLowerCase())) next.push(tag)
    }
    setDraft("")
    setAdding(false)
    if (next.length !== props.tags.length) props.onChange(next)
  }

  return (
    <div className="wb-tm-quick-tags" aria-label={t("taskQuickTags")}>
      {props.tags.map((tag) => (
        <span className="wb-tm-tag" key={tag}>
          {tag}
          <button
            type="button"
            className="wb-tm-tag-remove"
            aria-label={`${t("taskQuickTagRemove")}: ${tag}`}
            title={t("taskQuickTagRemove")}
            onClick={() => props.onChange(props.tags.filter((entry) => entry !== tag))}
          >
            ×
          </button>
        </span>
      ))}
      {props.tags.length >= 12 ? null : adding ? (
        <input
          ref={inputRef}
          className="wb-tm-tag-input"
          value={draft}
          maxLength={200}
          placeholder={t("taskQuickTagPlaceholder")}
          aria-label={t("taskQuickTagPlaceholder")}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              commit()
            } else if (event.key === "Escape") {
              setDraft("")
              setAdding(false)
            }
          }}
        />
      ) : (
        <button type="button" className="wb-tm-tag-add" onClick={() => setAdding(true)}>
          + {t("taskQuickTags")}
        </button>
      )}
    </div>
  )
}

function QuickRow(props: {
  onOpenPaper?: (id: string) => void
  task: QuickTask
  window: ReturnType<typeof useGanttWindow>
  onUpdate: (id: string, patch: Parameters<typeof updateQuickTask>[1]) => void
  onToggle: (task: QuickTask, hadFocus: boolean) => void
  toggleBusy: boolean
  checkAnimation?: "complete" | "reopen"
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const { task, window, onUpdate, onToggle, toggleBusy, checkAnimation, onDelete } = props
  const urgency = task.completed ? null : taskUrgency(task.due_date)
  return (
    <li
      className={`wb-tm-quick-row ${task.completed ? "wb-tm-quick-row--done" : ""}`}
      data-quick-task-id={task.id}
    >
      <button
        type="button"
        className="wb-tm-check"
        aria-pressed={task.completed}
        aria-label={task.completed ? t("taskQuickReopen") : t("taskQuickComplete")}
        aria-busy={checkAnimation ? true : undefined}
        aria-disabled={toggleBusy || undefined}
        data-anim={checkAnimation}
        onClick={(event) => {
          if (!toggleBusy) onToggle(task, document.activeElement === event.currentTarget)
        }}
      >
        <svg className="wb-tm-check-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path className="wb-tm-check-path" d="M3.2 8.4 6.6 11.8 12.8 4.6" />
        </svg>
      </button>
      <div className="wb-tm-quick-name">
        <InlineText
          value={task.title}
          placeholder={t("taskQuickPlaceholder")}
          onCommit={(value) => onUpdate(task.id, { title: value })}
        />
        {task.paper_id && props.onOpenPaper && (
          <button
            className="rf-link"
            type="button"
            onClick={() => props.onOpenPaper?.(task.paper_id!)}
          >
            {t("sourceManuscript")} ↗
          </button>
        )}
      </div>
      <QuickTagEditor tags={task.tags} onChange={(tags) => onUpdate(task.id, { tags })} />
      <div className="wb-tm-quick-dates" data-urgency={urgency ?? undefined}>
        <DatePickerCell
          value={task.start_date}
          placeholder={t("taskStartDate")}
          ariaLabel={`${t("taskStartDate")}: ${task.title}`}
          onCommit={(value) => onUpdate(task.id, { start_date: value })}
        />
        <span aria-hidden="true">–</span>
        <DatePickerCell
          value={task.due_date}
          placeholder={t("deadlineLabel")}
          ariaLabel={`${t("deadlineLabel")}: ${task.title}`}
          onCommit={(value) => onUpdate(task.id, { due_date: value })}
        />
      </div>
      <InlineText
        value={task.notes}
        placeholder={t("taskQuickNotes")}
        className="wb-tm-quick-notes"
        multiline
        onCommit={(value) => onUpdate(task.id, { notes: value })}
      />
      <GanttTrack dates={task} window={window} state={task.completed ? "closed" : urgency} />
      <button
        type="button"
        className="wb-icon-btn wb-icon-btn--danger"
        aria-label={t("delete")}
        title={t("delete")}
        onClick={onDelete}
      >
        <Trash size={14} aria-hidden="true" />
      </button>
    </li>
  )
}
