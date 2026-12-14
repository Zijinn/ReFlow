import * as DropdownMenu from "@radix-ui/react-dropdown-menu"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  ArrowsClockwise,
  BellSimple,
  CalendarBlank,
  CaretDown,
  Check,
  CloudArrowDown,
  CloudArrowUp,
  GearSix,
  Lightning,
  Plus,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"

import {
  APIError,
  createQuickTask,
  deleteQuickTask,
  getDidaSyncStatus,
  getRemindersSyncStatus,
  listQuickTasks,
  pullTasksFromDida,
  pushTasksToDida,
  syncTasksWithReminders,
  updateQuickTask,
} from "../../api/client"
import type { QuickTask, RemindersSyncDirection, RemindersSyncResult } from "../../api/types"
import { openAutomationSettings } from "../../lib/desktop"
import { useTranslation } from "../../lib/i18n"
import { useOnlineState } from "../../lib/online"
import { toast } from "../../store/toast"
import type { TaskFocus } from "../../store/reader"
import { ConfirmDialog } from "../ConfirmDialog"
import { GanttDays, GanttToolbar } from "./gantt"
import { ganttBar, useGanttWindow } from "./ganttUtils"
import { DatePickerCell, EmptyState, InlineText } from "./shared"
import { QUICK_TASK_QUERY_KEY } from "./taskQueryKeys"
import "./gantt.css"
import { daysUntil, parseDeadline, taskUrgency } from "./utils"

function isOverdue(task: QuickTask): boolean {
  if (task.completed) return false
  const due = parseDeadline(task.due_date)
  return due !== null && daysUntil(due) < 0
}

type QuickTaskGroup = "overdue" | "today" | "next7" | "later" | "unscheduled"

const quickTaskGroups: QuickTaskGroup[] = ["overdue", "today", "next7", "later", "unscheduled"]

function quickTaskGroup(task: QuickTask, now: Date): QuickTaskGroup {
  const due = parseDeadline(task.due_date)
  if (!due) return "unscheduled"
  const days = daysUntil(due, now)
  if (days < 0) return "overdue"
  if (days === 0) return "today"
  if (days <= 7) return "next7"
  return "later"
}

function compareQuickTasks(left: QuickTask, right: QuickTask): number {
  const leftDue = parseDeadline(left.due_date)
  const rightDue = parseDeadline(right.due_date)
  if (leftDue && rightDue && leftDue.getTime() !== rightDue.getTime()) {
    return leftDue.getTime() - rightDue.getTime()
  }
  if (leftDue && !rightDue) return -1
  if (!leftDue && rightDue) return 1
  const leftStart = parseDeadline(left.start_date)
  const rightStart = parseDeadline(right.start_date)
  if (leftStart && rightStart && leftStart.getTime() !== rightStart.getTime()) {
    return leftStart.getTime() - rightStart.getTime()
  }
  if (leftStart && !rightStart) return -1
  if (!leftStart && rightStart) return 1
  return left.position - right.position
}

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
  const [remindersBusy, setRemindersBusy] = useState(false)
  const [remindersPreview, setRemindersPreview] = useState<{
    direction: RemindersSyncDirection
    result: RemindersSyncResult
  } | null>(null)
  const gantt = useGanttWindow()
  const didaStatus = useQuery({
    queryKey: ["dida-sync-status"],
    queryFn: getDidaSyncStatus,
    staleTime: 60_000,
  })
  const remindersStatus = useQuery({
    queryKey: ["reminders-sync-status"],
    queryFn: getRemindersSyncStatus,
    staleTime: 60_000,
  })

  const tasksQuery = useQuery({
    queryKey: QUICK_TASK_QUERY_KEY,
    queryFn: ({ signal }: { signal: AbortSignal }) => listQuickTasks(signal),
  })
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
  const didaMutation = useMutation({
    mutationFn: (direction: "push" | "pull") =>
      direction === "push" ? pushTasksToDida() : pullTasksFromDida(),
    onSuccess: (result, direction) => {
      invalidate()
      const count =
        direction === "push"
          ? result.created_in_dida + result.updated_in_dida
          : result.created_in_reflow + result.updated_in_reflow
      toast(
        t(direction === "push" ? "taskDidaPushDone" : "taskDidaPullDone").replace(
          "{count}",
          String(count),
        ),
      )
    },
    onError: (error) => {
      if (error instanceof APIError && error.code === "dida_sync_busy") toast(t("taskDidaBusy"))
      else if (error instanceof APIError && error.status === 503) toast(t("taskDidaUnavailable"))
      else toast(t("taskDidaFailed"))
    },
  })

  const remindersError = (error: unknown) => {
    if (error instanceof APIError) {
      if (error.code === "reminders_permission_denied") toast(t("taskRemindersPermission"))
      else if (error.code === "reminders_sync_busy") toast(t("taskRemindersBusy"))
      else if (error.code === "reminders_unavailable") toast(t("taskRemindersUnavailable"))
      else toast(t("taskRemindersFailed"))
      return
    }
    toast(t("taskRemindersFailed"))
  }

  const remindersSummary = (result: RemindersSyncResult) => {
    const count =
      result.created_in_reminders +
      result.created_in_reflow +
      result.updated_in_reminders +
      result.updated_in_reflow
    const conflicts = result.conflicts?.length ?? 0
    return (
      t("taskRemindersDone").replace("{count}", String(count)) +
      (conflicts > 0 ? t("taskRemindersConflictSuffix").replace("{count}", String(conflicts)) : "")
    )
  }

  const executeRemindersSync = async (
    direction: RemindersSyncDirection,
    dryRun: boolean,
  ): Promise<void> => {
    if (remindersBusy) return
    setRemindersBusy(true)
    try {
      let result = await syncTasksWithReminders(direction, dryRun)
      if (dryRun) {
        const total =
          result.created_in_reminders +
          result.created_in_reflow +
          result.updated_in_reminders +
          result.updated_in_reflow
        if (total > 0) {
          setRemindersPreview({ direction, result })
          return
        }
        result = await syncTasksWithReminders(direction, false)
      }
      invalidate()
      void queryClient.invalidateQueries({ queryKey: ["reminders-sync-status"] })
      void remindersStatus.refetch()
      toast(remindersSummary(result))
      const dueKept = result.skipped?.length ?? 0
      if (dueKept > 0) {
        toast(t("taskRemindersDueKept").replace("{count}", String(dueKept)))
      }
    } catch (error) {
      remindersError(error)
    } finally {
      setRemindersBusy(false)
    }
  }

  const requestRemindersSync = (direction: RemindersSyncDirection) => {
    if (remindersBusy) return
    const status = remindersStatus.data
    if (!status?.available) {
      toast(
        status?.permission_required ? t("taskRemindersPermission") : t("taskRemindersUnavailable"),
      )
      return
    }
    if (direction === "merge" && !status.last_sync) {
      void executeRemindersSync(direction, true)
      return
    }
    void executeRemindersSync(direction, false)
  }

  const remindersVisible = Boolean(
    remindersStatus.data?.available || remindersStatus.data?.permission_required,
  )
  const remindersState = remindersStatus.data?.permission_required
    ? "warning"
    : remindersStatus.data?.available
      ? remindersStatus.data.last_sync
        ? "ok"
        : "idle"
      : "off"
  const remindersTitle = remindersStatus.data?.available
    ? `${t("taskRemindersSync")} · ${remindersStatus.data.list_name}`
    : (remindersStatus.data?.reason ?? t("taskRemindersUnavailable"))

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
  const open = tasks.filter((task) => !task.completed)
  const completed = tasks.filter((task) => task.completed)
  const overdueCount = open.filter(isOverdue).length
  const datedCount = tasks.filter((task) => task.start_date || task.due_date).length
  const now = new Date()
  const groupLabels: Record<QuickTaskGroup, string> = {
    overdue: t("taskQuickGroupOverdue"),
    today: t("taskQuickGroupToday"),
    next7: t("taskQuickGroupNext7"),
    later: t("taskQuickGroupLater"),
    unscheduled: t("taskQuickGroupUnscheduled"),
  }
  const groupedOpen = quickTaskGroups
    .map((key) => ({
      key,
      tasks: open.filter((task) => quickTaskGroup(task, now) === key).sort(compareQuickTasks),
    }))
    .filter((group) => group.tasks.length > 0)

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
  const syncDida = (direction: "push" | "pull") => {
    if (!requireOnline() || !didaStatus.data?.available || didaMutation.isPending) return
    didaMutation.mutate(direction)
  }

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
              <ul className="wb-tm-quick-list">
                {group.tasks.map((task) => (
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
                    checkAnimation={
                      checkAnimation?.id === task.id ? checkAnimation.kind : undefined
                    }
                    onDelete={() => setConfirm(task.id)}
                  />
                ))}
              </ul>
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
              {showCompleted && (
                <ul className="wb-tm-quick-list">
                  {completed.map((task) => (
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
                      checkAnimation={
                        checkAnimation?.id === task.id ? checkAnimation.kind : undefined
                      }
                      onDelete={() => setConfirm(task.id)}
                    />
                  ))}
                </ul>
              )}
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
          <button className="wb-btn" onClick={() => setFinishedPaper(null)}>{t("close")}</button>
        </div>
      )}
      <div className="wb-tm-quick-head">
        <div>
          <h2>{t("taskQuickTitle")}</h2>
          <p>{t("taskQuickSubtitle")}</p>
        </div>
        <div className="wb-tm-quick-meta">
          <span>
            {open.length} {t("taskQuickOpenUnit")}
          </span>
          {overdueCount > 0 && (
            <span className="wb-tm-overdue-text">
              <WarningCircle size={13} weight="fill" aria-hidden="true" />
              {overdueCount} {t("taskTimelineStatOverdue")}
            </span>
          )}
          <div className="wb-tm-dida-actions">
            <button
              type="button"
              className="wb-btn"
              disabled={!online || !didaStatus.data?.available || didaMutation.isPending}
              title={
                didaStatus.data?.available
                  ? `${t("taskDidaPush")} · ${didaStatus.data.project}`
                  : t("taskDidaUnavailable")
              }
              onClick={() => syncDida("push")}
            >
              <CloudArrowUp size={14} weight="bold" aria-hidden="true" />
              {t("taskDidaPush")}
            </button>
            <button
              type="button"
              className="wb-btn"
              disabled={!online || !didaStatus.data?.available || didaMutation.isPending}
              title={
                didaStatus.data?.available
                  ? `${t("taskDidaPull")} · ${didaStatus.data.project}`
                  : t("taskDidaUnavailable")
              }
              onClick={() => syncDida("pull")}
            >
              <CloudArrowDown size={14} weight="bold" aria-hidden="true" />
              {t("taskDidaPull")}
            </button>
          </div>
          {remindersVisible && (
            <div className="wb-tm-reminders" data-state={remindersState}>
              <button
                type="button"
                className="wb-btn wb-tm-reminders-main"
                disabled={remindersBusy || !remindersStatus.data?.available}
                title={remindersTitle}
                onClick={() => requestRemindersSync("merge")}
              >
                <span
                  className="wb-tm-reminders-dot"
                  data-state={remindersState}
                  aria-hidden="true"
                />
                <BellSimple size={14} aria-hidden="true" />
                {t("taskRemindersSync")}
              </button>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    className="wb-btn wb-tm-reminders-more"
                    aria-label={t("taskRemindersMore")}
                    title={t("taskRemindersMore")}
                    disabled={remindersBusy}
                  >
                    <CaretDown size={12} weight="bold" aria-hidden="true" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="wb-tm-reminders-menu" align="end" sideOffset={6}>
                    {remindersStatus.data?.available ? (
                      <>
                        <DropdownMenu.Item
                          className="wb-tm-reminders-item"
                          onSelect={() => requestRemindersSync("merge")}
                        >
                          <ArrowsClockwise size={14} aria-hidden="true" />
                          {t("taskRemindersSyncNow")}
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="wb-tm-reminders-item"
                          onSelect={() => requestRemindersSync("push")}
                        >
                          <CloudArrowUp size={14} aria-hidden="true" />
                          {t("taskRemindersPush")}
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="wb-tm-reminders-item"
                          onSelect={() => requestRemindersSync("pull")}
                        >
                          <CloudArrowDown size={14} aria-hidden="true" />
                          {t("taskRemindersPull")}
                        </DropdownMenu.Item>
                        <DropdownMenu.Separator className="wb-tm-reminders-separator" />
                        <DropdownMenu.Item
                          className="wb-tm-reminders-item wb-tm-reminders-status"
                          disabled
                        >
                          {t("taskRemindersLastSync")}:{" "}
                          {remindersStatus.data.last_sync
                            ? new Date(remindersStatus.data.last_sync).toLocaleString()
                            : t("taskRemindersNeverSynced")}
                        </DropdownMenu.Item>
                      </>
                    ) : (
                      <DropdownMenu.Item
                        className="wb-tm-reminders-item wb-tm-reminders-status"
                        disabled
                      >
                        {remindersTitle}
                      </DropdownMenu.Item>
                    )}
                    {remindersStatus.data?.permission_required && (
                      <DropdownMenu.Item
                        className="wb-tm-reminders-item"
                        onSelect={() => void openAutomationSettings()}
                      >
                        <GearSix size={14} aria-hidden="true" />
                        {t("taskRemindersOpenSettings")}
                      </DropdownMenu.Item>
                    )}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          )}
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
          onClick={() => setShowArchived(current => !current)}
        >
          <Archive size={14} aria-hidden="true" />
          {t("taskQuickArchived")}
        </button>
        {showArchived && (archiveQuery.isError ? (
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
            {archiveQuery.data.items.map(task => (
              <li key={task.id} className="wb-tm-archive-row">
                <span>{task.title} · <time dateTime={task.completed_at}>{new Date(task.completed_at).toLocaleDateString()}</time></span>
                <button
                  className="wb-btn"
                  type="button"
                  aria-label={`${t("taskRestoreCompleted")} · ${task.title}`}
                  disabled={!online || updateMutation.isPending}
                  onClick={() => updateMutation.mutate(
                    { id: task.id, patch: { archived: false } },
                    { onSuccess: () => setShowCompleted(true) },
                  )}
                >
                  {t("taskRestoreCompleted")}
                </button>
              </li>
            ))}
          </ul>
        ))}
      </section>
      <ConfirmDialog
        open={remindersPreview !== null}
        message={
          remindersPreview
            ? t("taskRemindersPreview")
                .replace(
                  "{push}",
                  String(
                    remindersPreview.result.created_in_reminders +
                      remindersPreview.result.updated_in_reminders,
                  ),
                )
                .replace("{pull}", String(remindersPreview.result.created_in_reflow))
                .replace("{update}", String(remindersPreview.result.updated_in_reflow))
            : ""
        }
        onOpenChange={(openState) => {
          if (!openState) setRemindersPreview(null)
        }}
        onConfirm={() => {
          const direction = remindersPreview?.direction ?? "merge"
          setRemindersPreview(null)
          void executeRemindersSync(direction, false)
        }}
      />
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
  const bar = ganttBar(task.start_date, task.due_date, window.windowStart, window.dayCount)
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
          <button className="rf-link" type="button" onClick={() => props.onOpenPaper?.(task.paper_id!)}>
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
      <div className="wb-gantt-track" style={{ "--gantt-days": window.dayCount } as CSSProperties}>
        {bar ? (
          <span
            className={`wb-gantt-bar wb-gantt-bar--${
              task.completed ? "closed" : (urgency ?? "future")
            }`}
            style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
            role="img"
            aria-label={`${task.start_date || "—"} – ${task.due_date || "—"}`}
          />
        ) : !task.start_date && !task.due_date ? (
          <span className="wb-gantt-empty">{t("taskTimelineUnscheduled")}</span>
        ) : null}
      </div>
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
