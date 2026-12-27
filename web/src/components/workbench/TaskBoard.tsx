import "./tasks.css"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  Check,
  ListChecks,
  LockSimple,
  LockSimpleOpen,
  Plus,
  Trash,
} from "@phosphor-icons/react"
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react"

import {
  closeTaskLayer,
  completeTaskAssignment,
  createTaskAssignment,
  createTaskItem,
  createTaskLayer,
  createTaskStep,
  createTaskThread,
  deleteTaskAssignment,
  deleteTaskItem,
  deleteTaskLayer,
  deleteTaskStep,
  deleteTaskThread,
  reorderTaskItems,
  updateTaskAssignment,
  updateTaskItem,
  updateTaskLayer,
  updateTaskStep,
  updateTaskThread,
} from "../../api/client"
import type { TaskFocus } from "../../store/reader"
import { GanttDays, GanttToolbar } from "./gantt"
import { useGanttWindow } from "./ganttUtils"
import { TASK_QUERY_KEY } from "./taskQueryKeys"
import "./gantt.css"
import type { TaskLayer, TaskStats, TaskThread } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { useOnlineState } from "../../lib/online"
import { toast } from "../../store/toast"
import { ConfirmDialog } from "../ConfirmDialog"
import { EmptyState, InlineText } from "./shared"

import { usePaperLists, useTaskThreads } from "./useWorkbenchData"
import { TaskCard, TaskMenu, type MenuEntry } from "./TaskCard"
import {
  byPosition,
  indexThread,
  patchStep,
  type ThreadView,
  type TaskTree,
  type TaskActions,
  type CardContext,
} from "./taskBoardModel"

// 整棵树只有一个 queryKey：`GET /tasks/threads` 把层、任务、指派、步和全部派生
// 字段（unlocked / progress / status / stats）一次带回来。写之后一律失效重取，
// 不在前端拼这棵树——派生口径只有服务端那一份，客户端补一份迟早和它漂开。
// 唯一的例外是"勾一步"：那一颗的本地结果毫无歧义（见 stepMutation），
// 所以它走快照-恢复那一套乐观更新，和 Workbench 的论文表同一个做法。

/** 一次服务端写：跑什么 + 失败了念哪句话。派生字段交给失效重取。 */
interface TaskWrite {
  run: () => Promise<unknown>
  failKey: string
}

function layerFullyClosed(layer: TaskLayer): boolean {
  return layer.item_count > 0 && layer.closed_count >= layer.item_count
}

// ── 一块层 ─────────────────────────────────────────────────────────────
function LayerBlock(props: {
  thread: ThreadView
  layer: TaskLayer
  index: number
  ctx: CardContext
}) {
  const { t } = useTranslation()
  const { layer, thread, index, ctx } = props
  const cards = thread.cardsByLayer.get(layer.id) ?? []
  const total = layer.item_count
  const closed = layer.closed_count
  // 进度条那根的长度只是把服务端给的两个计数画出来，不产出任何新口径。
  const percent = total > 0 ? Math.round((closed / total) * 100) : 0
  const fullyClosed = layerFullyClosed(layer)

  const stateClass = fullyClosed
    ? "wb-badge--green"
    : layer.unlocked
      ? "wb-badge--blue"
      : "wb-badge--gray"
  const stateLabel = fullyClosed
    ? t("taskLayerStateClosed")
    : layer.unlocked
      ? t("taskLayerStateActive")
      : t("taskLayerStateLocked")

  const entries: MenuEntry[] = [
    {
      key: "close",
      label: t("taskCloseLayer"),
      Icon: Check,
      disabled: fullyClosed,
      onSelect: () => ctx.actions.closeLayer(layer.id),
    },
    {
      key: "add",
      label: t("taskNewInLayer"),
      Icon: Plus,
      onSelect: () => ctx.actions.addItem(thread.id, layer.id),
    },
  ]
  if (layer.forced_unlock) {
    entries.push({
      key: "unforce",
      label: t("taskCancelForceUnlock"),
      Icon: LockSimple,
      onSelect: () => ctx.actions.forceUnlock(layer.id, false),
    })
  } else if (!layer.unlocked) {
    entries.push({
      key: "force",
      label: t("taskForceUnlock"),
      Icon: LockSimpleOpen,
      onSelect: () => ctx.actions.forceUnlock(layer.id, true),
    })
  }
  entries.push({
    key: "delete",
    label: t("delete"),
    Icon: Trash,
    danger: true,
    onSelect: () => ctx.actions.deleteLayer(layer.id),
  })

  return (
    <div className="wb-task-layer">
      <div className="wb-task-layer-head">
        <span className="wb-task-layer-badge" aria-hidden="true">
          {index + 1}
        </span>
        <span className="wb-task-layer-name">
          <InlineText
            value={layer.name}
            placeholder={t("taskUntitledLayer")}
            onCommit={(name) => ctx.actions.renameLayer(layer.id, name)}
          />
        </span>
        <span className={`wb-badge wb-task-layer-state ${stateClass}`}>
          {fullyClosed ? (
            <Check size={12} weight="bold" aria-hidden="true" />
          ) : layer.unlocked ? null : (
            <LockSimple size={12} aria-hidden="true" />
          )}
          {stateLabel}
        </span>
        <div className="wb-task-layer-progress">
          <div className="wb-progress-track" aria-hidden="true">
            <div className="wb-progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <span className="wb-task-layer-count">
            {closed}/{total}
          </span>
        </div>
        <TaskMenu label={t("taskLayerMenu")} entries={entries} />
      </div>
      <div className="wb-task-cards">
        {cards.map(({ item, assignment }) => (
          <TaskCard
            key={assignment.id}
            thread={thread}
            layer={layer}
            item={item}
            assignment={assignment}
            ctx={ctx}
          />
        ))}
        <button
          type="button"
          className="wb-task-add-slot"
          onClick={() => ctx.actions.addItem(thread.id, layer.id)}
        >
          <Plus size={14} weight="bold" aria-hidden="true" />
          {t("taskNewInLayer")}
        </button>
      </div>
    </div>
  )
}

// ── 一条主线：统计 → 抬头 → 逐层块（中间夹解锁泡） ──────────────────────
function StatStrip(props: { stats: TaskStats }) {
  const { t } = useTranslation()
  const cells: Array<{ key: string; label: string; value: number; tone?: "green" | "warning" }> = [
    { key: "active", label: t("taskStatActive"), value: props.stats.active },
    { key: "locked", label: t("taskStatLocked"), value: props.stats.locked },
    { key: "unstarted", label: t("taskStatUnstarted"), value: props.stats.unstarted },
    { key: "overdue", label: t("taskStatOverdue"), value: props.stats.overdue, tone: "warning" },
    { key: "closed", label: t("taskStatClosed"), value: props.stats.closed, tone: "green" },
  ]
  return (
    <div className="wb-task-stats">
      {cells.map((cell) => (
        <div
          key={cell.key}
          className={`wb-task-stat ${cell.value > 0 && cell.tone ? `wb-task-stat--${cell.tone}` : ""}`}
        >
          <b className="wb-task-stat-number">{cell.value}</b>
          <span className="wb-task-stat-label">{cell.label}</span>
        </div>
      ))}
    </div>
  )
}

function ThreadSection(props: { thread: TaskThread; ctx: CardContext }) {
  const { t } = useTranslation()
  const { ctx } = props
  const thread = useMemo(() => indexThread(props.thread), [props.thread])
  const { layers } = thread

  const entries: MenuEntry[] = [
    {
      key: "layer",
      label: t("taskAddLayer"),
      Icon: Plus,
      onSelect: () => ctx.actions.addLayer(thread.id),
    },
    {
      key: "archive",
      label: thread.archived ? t("taskUnarchive") : t("taskArchive"),
      Icon: Archive,
      onSelect: () => ctx.actions.archiveThread(thread.id, !thread.archived),
    },
    {
      key: "delete",
      label: t("delete"),
      Icon: Trash,
      danger: true,
      onSelect: () => ctx.actions.deleteThread(thread.id),
    },
  ]

  return (
    <section className="wb-task-thread">
      <StatStrip stats={thread.stats} />
      <div className="wb-task-thread-head">
        <span className="wb-task-thread-dot" aria-hidden="true" />
        <span className="wb-task-thread-name">
          <InlineText
            value={thread.name}
            placeholder={t("taskUntitledThread")}
            onCommit={(name) => ctx.actions.renameThread(thread.id, name)}
          />
        </span>
        <span className="wb-task-slots" title={t("taskSlotsHint")}>
          {thread.stats.slots_closed}/{thread.stats.slots}
        </span>
        {thread.archived && (
          <span className="wb-badge wb-badge--gray wb-task-chip">{t("taskArchivedChip")}</span>
        )}
        <div className="wb-task-layer-pills">
          {layers.map((layer, index) => {
            const fullyClosed = layerFullyClosed(layer)
            const pillClass = fullyClosed
              ? "wb-badge--green"
              : layer.unlocked
                ? "wb-badge--blue"
                : "wb-badge--gray"
            return (
              <span key={layer.id} className={`wb-badge wb-task-pill ${pillClass}`}>
                {fullyClosed ? (
                  <Check size={12} weight="bold" aria-hidden="true" />
                ) : layer.unlocked ? (
                  <b className="wb-task-pill-count">L{index + 1}</b>
                ) : (
                  <LockSimple size={12} aria-hidden="true" />
                )}
                {layer.name.trim() || t("taskUntitledLayer")}{" "}
                <b className="wb-task-pill-count">
                  {layer.closed_count}/{layer.item_count}
                </b>
              </span>
            )
          })}
        </div>
        <div className="wb-task-head-actions">
          <button type="button" className="wb-btn" onClick={() => ctx.actions.addItem(thread.id)}>
            <Plus size={14} weight="bold" aria-hidden="true" />
            {t("taskAddTask")}
          </button>
          <TaskMenu label={t("taskThreadMenu")} entries={entries} />
        </div>
      </div>
      {layers.map((layer, index) => {
        // 泡只在"上面那一层是靠收口解开这一层"的时候出现：这一层 unlocked 且上一层
        // 真的全部收口了。强制解锁不涂绿泡——那是绕过闸，不是闸自己开的。
        const previous = index > 0 ? layers[index - 1] : undefined
        const unlockedByPrevious =
          previous !== undefined && layer.unlocked && layerFullyClosed(previous)
        return (
          <Fragment key={layer.id}>
            {unlockedByPrevious && (
              <div className="wb-task-unlock">
                <span className="wb-badge wb-badge--green wb-task-unlock-pill">
                  <LockSimpleOpen size={12} aria-hidden="true" />
                  {t("taskUnlockPill")}
                </span>
              </div>
            )}
            <LayerBlock thread={thread} layer={layer} index={index} ctx={ctx} />
          </Fragment>
        )
      })}
      <button
        type="button"
        className="wb-task-add-slot"
        onClick={() => ctx.actions.addLayer(thread.id)}
      >
        <Plus size={14} weight="bold" aria-hidden="true" />
        {t("taskAddLayer")}
      </button>
    </section>
  )
}

// ── 长任务板本体 ───────────────────────────────────────────────────────
export function TaskBoard(props: {
  offline?: boolean
  focus?: TaskFocus | null
  onFocusConsumed?: () => void
}) {
  const { t } = useTranslation()
  const { focus, onFocusConsumed } = props
  const queryClient = useQueryClient()
  const detected = useOnlineState()
  // Workbench 已经把在线状态算好传下来；单独挂这块板子（测试、以后的别的入口）
  // 时用它自己的探测。
  const online = props.offline === undefined ? detected : !props.offline

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [addingStep, setAddingStep] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null)
  const gantt = useGanttWindow()

  const treeQuery = useTaskThreads()
  useEffect(() => {
    if (!focus || focus.kind !== "assignment") return
    const card = document.querySelector(`[data-assignment-id="${focus.id}"]`)
    if (!card) return
    card.scrollIntoView?.({ block: "center", behavior: "smooth" })
    card.classList.add("wb-row--flash")
    const timer = window.setTimeout(() => card.classList.remove("wb-row--flash"), 1600)
    onFocusConsumed?.()
    return () => window.clearTimeout(timer)
  }, [focus, onFocusConsumed, treeQuery.data])

  const { papers: allPapers } = usePaperLists()
  const paperTitles = useMemo(() => {
    const map = new Map<string, string>()
    for (const paper of allPapers) {
      if (!map.has(paper.id)) map.set(paper.id, paper.title)
    }
    return map
  }, [allPapers])

  const invalidateTree = () => void queryClient.invalidateQueries({ queryKey: TASK_QUERY_KEY })

  // 和 Workbench 同一条规矩：这里没有离线发件箱，写必须立刻到服务端。
  const requireOnline = (): boolean => {
    if (online) return true
    toast(t("workbenchOfflineHint"))
    return false
  }

  const writeMutation = useMutation({
    mutationFn: (input: TaskWrite) => input.run(),
    onSuccess: invalidateTree,
    onError: (_error, input) => toast(t(input.failKey)),
  })
  const write = (run: () => Promise<unknown>, failKey: string) => {
    if (!requireOnline()) return
    writeMutation.mutate({ run, failKey })
  }

  // 唯一的乐观路径：勾一步。本地先翻这一颗的 done，失败就整棵树快照恢复。
  const stepMutation = useMutation({
    mutationFn: (vars: { assignmentID: string; stepID: string; done: boolean }) =>
      updateTaskStep(vars.stepID, { done: vars.done }),
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: TASK_QUERY_KEY })
      const prev = queryClient.getQueryData<TaskTree>(TASK_QUERY_KEY)
      queryClient.setQueryData<TaskTree>(TASK_QUERY_KEY, (old) =>
        old ? patchStep(old, vars) : old,
      )
      return { prev }
    },
    onError: (_error, _vars, context) => {
      if (context) queryClient.setQueryData(TASK_QUERY_KEY, context.prev)
      toast(t("taskStepFailed"))
    },
    onSuccess: invalidateTree,
  })

  const requestConfirm = (message: string, action: () => void) => setConfirm({ message, action })

  const actions: TaskActions = {
    addThread: () =>
      write(() => createTaskThread({ name: t("taskUntitledThread") }), "taskCreateFailed"),
    renameThread: (threadID, name) =>
      write(() => updateTaskThread(threadID, { name }), "taskUpdateFailed"),
    archiveThread: (threadID, archived) =>
      write(() => updateTaskThread(threadID, { archived }), "taskUpdateFailed"),
    deleteThread: (threadID) =>
      requestConfirm(t("taskDeleteThreadConfirm"), () =>
        write(() => deleteTaskThread(threadID), "taskDeleteFailed"),
      ),
    addLayer: (threadID) => write(() => createTaskLayer(threadID), "taskCreateFailed"),
    renameLayer: (layerID, name) =>
      write(() => updateTaskLayer(layerID, { name }), "taskUpdateFailed"),
    closeLayer: (layerID) => write(() => closeTaskLayer(layerID), "taskGateFailed"),
    forceUnlock: (layerID, forced) =>
      write(() => updateTaskLayer(layerID, { forced_unlock: forced }), "taskGateFailed"),
    deleteLayer: (layerID) =>
      requestConfirm(t("taskDeleteLayerConfirm"), () =>
        write(() => deleteTaskLayer(layerID), "taskDeleteFailed"),
      ),
    addItem: (threadID, layerID) =>
      write(
        () => createTaskItem(threadID, layerID === undefined ? {} : { layer_id: layerID }),
        "taskCreateFailed",
      ),
    renameItem: (itemID, title) =>
      write(() => updateTaskItem(itemID, { title }), "taskUpdateFailed"),
    saveNotes: (itemID, notes) =>
      write(() => updateTaskItem(itemID, { notes }), "taskUpdateFailed"),
    // 取消关联走显式 null：省略字段是"别碰它"，只有 null 才是"解开"。
    linkPaper: (itemID, paperID) =>
      write(() => updateTaskItem(itemID, { paper_id: paperID }), "taskUpdateFailed"),
    deleteItem: (itemID) =>
      requestConfirm(t("taskDeleteTaskConfirm"), () =>
        write(() => deleteTaskItem(itemID), "taskDeleteFailed"),
      ),
    moveItem: (thread, itemID, delta) => {
      const ids = thread.items.map((item) => item.id)
      const from = ids.indexOf(itemID)
      const to = from + delta
      if (from < 0 || to < 0 || to >= ids.length) return
      ids.splice(from, 1)
      ids.splice(to, 0, itemID)
      write(() => reorderTaskItems(thread.id, ids), "taskUpdateFailed")
    },
    addToLayer: (itemID, layerID) =>
      write(() => createTaskAssignment(itemID, { layer_id: layerID }), "taskCreateFailed"),
    removeFromLayer: (assignment) =>
      write(() => deleteTaskAssignment(assignment.id), "taskDeleteFailed"),
    setDates: (assignmentID, patch) =>
      write(() => updateTaskAssignment(assignmentID, patch), "taskUpdateFailed"),
    complete: (assignment) => write(() => completeTaskAssignment(assignment.id), "taskGateFailed"),
    toggleExpand: (assignmentID) =>
      setExpanded((current) => {
        const next = new Set(current)
        if (next.has(assignmentID)) next.delete(assignmentID)
        else next.add(assignmentID)
        return next
      }),
    expanded: (assignmentID) => expanded.has(assignmentID),
    addStep: (assignmentID, name) =>
      write(() => createTaskStep(assignmentID, name), "taskCreateFailed"),
    renameStep: (stepID, name) => write(() => updateTaskStep(stepID, { name }), "taskUpdateFailed"),
    toggleStep: (assignmentID, step) => {
      if (!requireOnline()) return
      stepMutation.mutate({ assignmentID, stepID: step.id, done: !step.done })
    },
    deleteStep: (stepID) =>
      requestConfirm(t("taskDeleteStepConfirm"), () =>
        write(() => deleteTaskStep(stepID), "taskDeleteFailed"),
      ),
  }

  const ctx: CardContext = {
    paperTitles,
    actions,
    addingStep,
    onAddingStep: setAddingStep,
    gantt,
  }

  // 逐条 memo，与 Workbench 那三张论文表同一写法：`?? []` 每次渲染都是新数组，
  // 会让下面两个 filter 每帧重跑（exhaustive-deps 也会就此报警）。
  const treeItems = treeQuery.data?.items
  const threads = useMemo(() => treeItems ?? [], [treeItems])
  const visible = useMemo(
    () => threads.filter((thread) => !thread.archived).sort(byPosition),
    [threads],
  )
  const archived = useMemo(
    () => threads.filter((thread) => thread.archived).sort(byPosition),
    [threads],
  )

  let body: ReactNode
  if (treeQuery.isError) {
    body = (
      <div className="wb-empty" role="alert">
        <p>{t("taskLoadFailed")}</p>
        <button type="button" className="wb-btn" onClick={() => void treeQuery.refetch()}>
          {t("retry")}
        </button>
      </div>
    )
  } else if (treeQuery.isPending) {
    body = <div className="wb-empty">{t("loading")}</div>
  } else if (visible.length === 0 && archived.length === 0) {
    body = (
      <EmptyState
        icon={<ListChecks weight="duotone" aria-hidden="true" />}
        title={t("taskEmptyTitle")}
        hint={t("taskEmptyHint")}
        actionLabel={t("taskNewThread")}
        onAction={actions.addThread}
      />
    )
  } else {
    body = (
      <div className="wb-task-table-scroll">
        <div className="wb-task-table">
          <div className="wb-task-table-head">
            <span>{t("taskTableTask")}</span>
            <span>{t("taskTableTime")}</span>
            <div className="wb-task-axis" aria-label={t("taskTableAxis")}>
              <GanttDays window={gantt} />
            </div>
          </div>
          {visible.map((thread) => (
            <ThreadSection key={thread.id} thread={thread} ctx={ctx} />
          ))}
          {showArchived &&
            archived.map((thread) => <ThreadSection key={thread.id} thread={thread} ctx={ctx} />)}
        </div>
      </div>
    )
  }

  return (
    <div className="wb-task-board">
      {(visible.length > 0 || (showArchived && archived.length > 0)) && (
        <GanttToolbar window={gantt} />
      )}
      {body}
      {(visible.length > 0 || archived.length > 0) && (
        <footer className="wb-task-foot">
          <span className="wb-task-gate">
            <LockSimple size={13} aria-hidden="true" />
            {t("taskGateFooter")}
          </span>
          <button type="button" className="wb-btn" onClick={actions.addThread}>
            <Plus size={14} weight="bold" aria-hidden="true" />
            {t("taskNewThread")}
          </button>
          {archived.length > 0 && (
            <button
              type="button"
              className="wb-task-archived-toggle"
              aria-expanded={showArchived}
              onClick={() => setShowArchived((current) => !current)}
            >
              {t("taskArchivedToggle")} <b className="wb-task-archived-count">{archived.length}</b>
            </button>
          )}
        </footer>
      )}
      <ConfirmDialog
        open={confirm !== null}
        message={confirm?.message ?? ""}
        onOpenChange={(open) => {
          if (!open) setConfirm(null)
        }}
        onConfirm={() => {
          const action = confirm?.action
          setConfirm(null)
          action?.()
        }}
      />
    </div>
  )
}
