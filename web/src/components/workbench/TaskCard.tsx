import {
  ArrowUUpLeft,
  CaretDown,
  CaretUp,
  Check,
  DotsThree,
  FileText,
  Link,
  Plus,
  Trash,
  XCircle,
} from "@phosphor-icons/react"
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"

import { GanttTrack } from "./gantt"
import type { TaskAssignment, TaskItem, TaskLayer, TaskStep } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { DatePickerCell, ExpandToggle, InlineText } from "./shared"
import { parseDeadline, relativeTime, taskUrgency } from "./utils"

import type { CardContext, ThreadView } from "./taskBoardModel"

function stepSummary(steps: TaskStep[]) {
  let done = 0
  let nextStep: TaskStep | undefined
  for (const step of steps) {
    if (step.done) done++
    else nextStep ??= step
  }
  return { done, total: steps.length, nextStep }
}
// M/D 一屏读得完的日子区间。服务端只发日历日；解析不动就原样露出来，
// 和 utils.ts 里那套"不猜用户写了什么"的规矩一致。
function shortDate(raw: string): string {
  if (!raw) return "—"
  const date = parseDeadline(raw)
  if (!date) return raw
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

// 卡面左缘那一档颜色：这一颗卡的步全勾完才是绿（与本层是否收口同判据），
// 其余跟着任务状态走——超期是红相、推进中是主色、锁定/未开始是中性档。
function cardEdgeClass(
  item: TaskItem,
  complete: boolean,
  urgency: ReturnType<typeof taskUrgency> | null,
): string {
  if (complete) return "wb-task-card--closed"
  if (item.status === "overdue" || urgency === "overdue") return "wb-task-card--overdue"
  if (item.status === "locked") return "wb-task-card--idle"
  if (urgency === "soon") return "wb-task-card--soon"
  if (urgency === "future") return "wb-task-card--future"
  if (item.status === "unstarted") return "wb-task-card--idle"
  return "wb-task-card--active"
}

export interface MenuEntry {
  key: string
  label: string
  Icon?: typeof Check
  onSelect?: () => void
  keepOpen?: boolean
  danger?: boolean
  disabled?: boolean
}

type MenuProps = { label: string } & (
  { entries: MenuEntry[] } | { children: (close: () => void) => ReactNode }
)

// Mount submenus only while open. Closing via keyboard or an outside click
// unmounts the selection and always reopens at the top level.
export function TaskMenu(props: MenuProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  const close = () => setOpen(false)
  return (
    <div className="wb-menu" ref={rootRef}>
      <button
        type="button"
        className="wb-icon-btn"
        aria-label={props.label}
        title={props.label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <DotsThree size={15} weight="bold" />
      </button>
      {open && (
        <div className="wb-menu-pop wb-task-menu-pop" role="menu" aria-label={props.label}>
          {"entries" in props ? (
            <MenuItems entries={props.entries} close={close} />
          ) : (
            props.children(close)
          )}
        </div>
      )}
    </div>
  )
}

function MenuItems({ entries, close }: { entries: MenuEntry[]; close: () => void }) {
  return (
    <>
      {entries.map((entry) => {
        const Icon = entry.Icon
        return (
          <button
            key={entry.key}
            type="button"
            role="menuitem"
            className={`wb-menu-item wb-task-menu-item ${entry.danger ? "wb-task-menu-item--danger" : ""}`}
            disabled={entry.disabled}
            onClick={() => {
              if (!entry.onSelect) return
              entry.onSelect()
              if (!entry.keepOpen) close()
            }}
          >
            {Icon && <Icon size={14} weight="regular" aria-hidden="true" />}
            <span className="wb-menu-item-label">{entry.label}</span>
          </button>
        )
      })}
    </>
  )
}

// 新建一颗步：与阶段树那颗输入框同一套语义（Enter/失焦提交，Esc 放弃现场），
// 空字符串不写服务端。
function StepAddInput(props: {
  placeholder: string
  onCommit: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState("")
  const commit = () => {
    const name = value.trim()
    if (name) props.onCommit(name)
    else props.onCancel()
  }
  return (
    <input
      className="wb-inline-input"
      autoFocus
      type="text"
      value={value}
      placeholder={props.placeholder}
      aria-label={props.placeholder}
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          commit()
        }
        if (event.key === "Escape") {
          event.preventDefault()
          props.onCancel()
        }
      }}
    />
  )
}

function CardMenu(props: {
  thread: ThreadView
  item: TaskItem
  assignment: TaskAssignment
  ctx: CardContext
  close: () => void
}) {
  const { t } = useTranslation()
  const { item, assignment, thread, ctx, close } = props
  const [pane, setPane] = useState<"papers" | "layers" | null>(null)

  const back: MenuEntry = {
    key: "back",
    label: t("taskBack"),
    Icon: ArrowUUpLeft,
    onSelect: () => setPane(null),
    keepOpen: true,
  }

  if (pane) {
    const entries: MenuEntry[] = [back]
    if (pane === "papers") {
      for (const [paperID, title] of ctx.paperTitles) {
        entries.push({
          key: `paper-${paperID}`,
          label: title,
          Icon: paperID === item.paper_id ? Check : FileText,
          onSelect: () => ctx.actions.linkPaper(item.id, paperID),
        })
      }
    } else {
      for (const layer of thread.layers) {
        if (layer.id === assignment.layer_id) continue
        entries.push({
          key: `layer-${layer.id}`,
          label: layerMenuLabel(layer, t("taskUntitledLayer")),
          onSelect: () => ctx.actions.addToLayer(item.id, layer.id),
        })
      }
    }
    if (entries.length === 1) {
      entries.push({
        key: "empty",
        label: t(pane === "papers" ? "taskNoPapersToLink" : "taskNoOtherLayers"),
        disabled: true,
      })
    }
    return (
      <>
        <div className="wb-task-menu-heading">
          {t(pane === "papers" ? "taskLinkPaper" : "taskAddToLayer")}
        </div>
        <MenuItems entries={entries} close={close} />
      </>
    )
  }

  const index = thread.items.findIndex((entry) => entry.id === item.id)
  const entries: MenuEntry[] = [
    {
      key: "link",
      label: t("taskLinkPaper"),
      Icon: Link,
      onSelect: () => setPane("papers"),
      keepOpen: true,
    },
    ...(item.paper_id
      ? [
          {
            key: "unlink",
            label: t("taskUnlinkPaper"),
            Icon: XCircle,
            onSelect: () => ctx.actions.linkPaper(item.id, null),
          },
        ]
      : []),
    {
      key: "layers",
      label: t("taskAddToLayer"),
      Icon: Plus,
      onSelect: () => setPane("layers"),
      keepOpen: true,
    },
    ...(item.layer_count > 1
      ? [
          {
            key: "remove",
            label: t("taskRemoveFromLayer"),
            Icon: Trash,
            danger: true,
            onSelect: () => ctx.actions.removeFromLayer(assignment),
          },
        ]
      : []),
    {
      key: "up",
      label: t("taskMoveUp"),
      Icon: CaretUp,
      disabled: index <= 0,
      onSelect: () => ctx.actions.moveItem(thread, item.id, -1),
    },
    {
      key: "down",
      label: t("taskMoveDown"),
      Icon: CaretDown,
      disabled: index < 0 || index >= thread.items.length - 1,
      onSelect: () => ctx.actions.moveItem(thread, item.id, 1),
    },
    {
      key: "delete",
      label: t("delete"),
      Icon: Trash,
      danger: true,
      onSelect: () => ctx.actions.deleteItem(item.id),
    },
  ]

  return <MenuItems entries={entries} close={close} />
}

function layerMenuLabel(layer: TaskLayer, fallback: string): string {
  const name = layer.name.trim() || fallback
  return `L${layer.position + 1} · ${name}`
}

// ── 一颗卡＝一条指派 ───────────────────────────────────────────────────
export function TaskCard(props: {
  thread: ThreadView
  layer: TaskLayer
  item: TaskItem
  assignment: TaskAssignment
  ctx: CardContext
}) {
  const { item, assignment, layer, ctx, thread } = props
  const { t, locale } = useTranslation()
  const actions = ctx.actions
  const expanded = actions.expanded(assignment.id)
  const { done, total, nextStep } = stepSummary(assignment.steps)
  const progress = clampProgress(item.progress)
  // 环里的数字是服务端跨全部层算的那一个：同一条任务的两颗卡读到同一个 40，
  // 这里绝不按本层的 done/total 另算一份。
  const ringStyle = { "--wb-task-ring-value": `${progress}%` } as CSSProperties

  const allStepsDone = total > 0 && done === total
  let summary: string
  if (assignment.closed) {
    summary = `${total} ${t("taskAllStepsUnit")} · ${t("taskClosedAt")} ${relativeTime(assignment.closed_at, locale)}`
  } else if (allStepsDone) {
    summary = t("taskLayerStageDone")
  } else if (nextStep) {
    summary = nextStep.name
  } else {
    summary = t("taskNoSteps")
  }

  const adding = ctx.addingStep === assignment.id
  const showNext = nextStep && !assignment.closed
  const completeButton = !assignment.closed && layer.unlocked && (
    <button type="button" className="wb-task-done" onClick={() => actions.complete(assignment)}>
      <Check size={13} weight="bold" aria-hidden="true" />
      {t("taskComplete")}
    </button>
  )
  const urgency = assignment.closed ? null : taskUrgency(assignment.due_date)

  return (
    <article
      className={`wb-task-card ${cardEdgeClass(item, assignment.closed || allStepsDone, urgency)}`}
      data-assignment-id={assignment.id}
    >
      <div className="wb-task-card-main">
        <div className="wb-task-card-head">
          <ExpandToggle
            expanded={expanded}
            onToggle={() => actions.toggleExpand(assignment.id)}
            label={expanded ? t("taskHideSteps") : t("taskShowSteps")}
          />
          <span
            className={`wb-task-ring ${progress >= 100 ? "wb-task-ring--full" : ""}`}
            style={ringStyle}
            title={t("taskProgressHint")}
            aria-label={`${t("taskProgressHint")}: ${progress}%`}
          >
            <b className="wb-task-ring-value">{progress}</b>
          </span>
          <span className="wb-task-card-title">
            <InlineText
              value={item.title}
              placeholder={t("taskUntitledItem")}
              onCommit={(title) => actions.renameItem(item.id, title)}
            />
          </span>
          <TaskMenu label={t("taskCardMenu")}>
            {(close) => (
              <CardMenu
                thread={thread}
                item={item}
                assignment={assignment}
                ctx={ctx}
                close={close}
              />
            )}
          </TaskMenu>
        </div>
        {(item.layer_count > 1 || assignment.closed || item.paper_id) && (
          <div className="wb-task-chips">
            {item.layer_count > 1 && (
              <span className="wb-badge wb-badge--gray wb-task-chip">
                {t("taskSpanLayers").replace("{count}", String(item.layer_count))}
              </span>
            )}
            {assignment.closed && (
              <span className="wb-badge wb-badge--green wb-task-chip">
                <Check size={12} weight="bold" aria-hidden="true" />
                {t("taskClosedHere")}
              </span>
            )}
            {item.paper_id && (
              <span className="wb-badge wb-badge--blue wb-task-chip">
                <Link size={12} weight="bold" aria-hidden="true" />
                <span className="wb-task-chip-label">
                  {ctx.paperTitles.get(item.paper_id) ?? t("taskUntitledPaperLink")}
                </span>
              </span>
            )}
          </div>
        )}
      </div>
      <div className="wb-task-card-meta" data-urgency={urgency ?? undefined}>
        {shortDate(assignment.start_date)} – {shortDate(assignment.due_date)} · {done}/{total}{" "}
        {t("taskStepUnit")}
      </div>
      <GanttTrack
        dates={assignment}
        window={ctx.gantt}
        state={assignment.closed ? "closed" : item.status === "locked" ? "idle" : urgency}
      />
      {expanded ? (
        <div className="wb-task-card-body">
          <div className="wb-task-dates" data-urgency={urgency ?? undefined}>
            <span className="wb-task-date-label">{t("taskStartDate")}</span>
            <DatePickerCell
              value={assignment.start_date}
              placeholder={t("pickDateTitle")}
              ariaLabel={`${t("taskStartDate")}: ${item.title}`}
              onCommit={(start_date) => actions.setDates(assignment.id, { start_date })}
            />
            <span className="wb-task-date-label">{t("deadlineLabel")}</span>
            <DatePickerCell
              value={assignment.due_date}
              placeholder={t("pickDateTitle")}
              ariaLabel={`${t("deadlineLabel")}: ${item.title}`}
              onCommit={(due_date) => actions.setDates(assignment.id, { due_date })}
            />
          </div>
          <ul className="wb-task-steps">
            {assignment.steps.map((step) => (
              <li
                key={step.id}
                className={`wb-task-step wb-stage-row ${step.done ? "wb-stage-row--done" : ""}`}
              >
                <button
                  type="button"
                  className="wb-stage-toggle"
                  title={step.done ? t("done") : t("todo")}
                  aria-label={`${t("toggleStage")}: ${step.name}`}
                  aria-pressed={step.done}
                  onClick={() => actions.toggleStep(assignment.id, step)}
                >
                  {step.done ? "✓" : ""}
                </button>
                <span className="wb-stage-name wb-task-step-name">
                  <InlineText
                    value={step.name}
                    placeholder={t("taskStepPlaceholder")}
                    onCommit={(name) => actions.renameStep(step.id, name)}
                  />
                </span>
                <span className="wb-stage-tools">
                  <button
                    type="button"
                    className="wb-icon-btn wb-icon-btn--danger"
                    title={t("delete")}
                    aria-label={`${t("delete")}: ${step.name}`}
                    onClick={() => actions.deleteStep(step.id)}
                  >
                    ✕
                  </button>
                </span>
              </li>
            ))}
            {assignment.steps.length === 0 && !adding && (
              <li className="wb-task-empty-steps">{t("taskNoSteps")}</li>
            )}
            {adding && (
              <li className="wb-task-step">
                <StepAddInput
                  placeholder={t("taskStepPlaceholder")}
                  onCommit={(name) => {
                    ctx.onAddingStep(null)
                    actions.addStep(assignment.id, name)
                  }}
                  onCancel={() => ctx.onAddingStep(null)}
                />
              </li>
            )}
          </ul>
          <div className="wb-task-card-foot">
            <button
              type="button"
              className="wb-stage-add-btn"
              onClick={() => ctx.onAddingStep(assignment.id)}
            >
              {t("taskAddStep")}
            </button>
            {completeButton}
          </div>
          <InlineText
            className="wb-task-notes"
            value={item.notes}
            placeholder={t("colNotes")}
            multiline
            onCommit={(notes) => actions.saveNotes(item.id, notes)}
          />
        </div>
      ) : (
        <div className="wb-task-card-foot">
          <div className={`wb-task-summary ${showNext ? "wb-task-next" : ""}`}>
            {showNext ? `→ ${summary}` : summary}
          </div>
          {completeButton}
        </div>
      )}
    </article>
  )
}
