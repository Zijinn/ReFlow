import * as Dialog from "@radix-ui/react-dialog"
import { ArrowUpRight, Brain, CircleNotch, Sparkle } from "@phosphor-icons/react"
import { useCallback, useMemo, useState } from "react"

import type { ResearchPaper } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { daysUntil, formatDeadline, parseDeadline } from "./utils"

import { useDailyDigest, type DailyDigestProps } from "./useDailyDigest"
import { parseDigest, splitDigest, type DigestSection, type DigestBlock } from "./digestDocument"

function DigestBlockView(props: { block: DigestBlock; nextLabel: string }) {
  switch (props.block.type) {
    case "timeline":
      return (
        <ol className="wb-digest__timeline">
          {props.block.items.map((entry, index) => (
            <li className="wb-digest__timeline-item" key={`${index}-${entry.time}`}>
              <span className="wb-digest__timeline-time">{entry.time}</span>
              <span className="wb-digest__timeline-rail" aria-hidden="true" />
              <span className="wb-digest__timeline-label">{entry.label}</span>
            </li>
          ))}
        </ol>
      )
    case "grid":
      return (
        <div className="wb-digest__grid">
          {props.block.items.map((cell, index) => (
            <div className="wb-digest__cell" key={`${index}-${cell.title}`}>
              <strong>{cell.title}</strong>
              {cell.text && <span>{cell.text}</span>}
            </div>
          ))}
        </div>
      )
    case "chips":
      return (
        <div className="wb-digest__chips">
          {props.block.items.map((chip, index) => (
            <span className="wb-digest__chip" key={`${index}-${chip}`}>
              {chip}
            </span>
          ))}
        </div>
      )
    case "status-rows":
      return (
        <ul className="wb-digest__rows">
          {props.block.items.map((row, index) => (
            <li className="wb-digest__row" key={`${index}-${row.title}`}>
              <span className="wb-digest__row-top">
                {row.status && <span className="wb-digest__pill">{row.status}</span>}
                <strong className="wb-digest__row-title">{row.title}</strong>
              </span>
              {row.meta && <span className="wb-digest__row-meta">{row.meta}</span>}
              {row.next && (
                <span className="wb-digest__row-next">
                  <b>{props.nextLabel}</b>
                  {row.next}
                </span>
              )}
            </li>
          ))}
        </ul>
      )
    case "quote":
      return <blockquote className="wb-digest__quote">{props.block.text}</blockquote>
    case "note":
      return <p className="wb-digest__note">{props.block.text}</p>
  }
}

function DigestSectionCard(props: {
  section: DigestSection
  action: { label: string; run: () => void } | null
  nextLabel: string
}) {
  return (
    <article className="wb-digest__section">
      {props.section.kicker && (
        <p className="wb-digest__kicker">
          <i aria-hidden="true" />
          {props.section.kicker}
        </p>
      )}
      <h3 className="wb-digest__headline">{props.section.headline}</h3>
      {props.section.lead && <p className="wb-digest__lead">{props.section.lead}</p>}
      {props.section.blocks.map((block, index) => (
        <DigestBlockView block={block} key={index} nextLabel={props.nextLabel} />
      ))}
      {props.section.closing && <p className="wb-digest__closing">{props.section.closing}</p>}
      {props.action && (
        <button className="wb-digest__action" type="button" onClick={props.action.run}>
          {props.action.label}
        </button>
      )}
    </article>
  )
}

function DigestPlan({
  props,
  state,
  doc,
  items,
  closePlan,
}: {
  props: DailyDigestProps
  state: ReturnType<typeof useDailyDigest>
  doc: ReturnType<typeof parseDigest>
  items: string[]
  closePlan: () => void
}) {
  const { t } = useTranslation()
  const { running, failure, activeProfile, text } = state
  const paperIDs = useMemo(() => new Set(props.papers.map((paper) => paper.id)), [props.papers])

  // A bubble only appears when its jump is real: "ask" needs the host's AI
  // panel callback, "paper" needs the open-paper callback plus an id that
  // actually belongs to the papers this card was handed.
  const { onAskAI, onOpenPaper } = props
  const sectionActions = useMemo(
    () =>
      (doc ?? []).map((section) => {
        const action = section.action
        if (!action) return null
        if (action.kind === "ask") {
          return onAskAI
            ? {
                label: action.label,
                run: () => {
                  closePlan()
                  onAskAI()
                },
              }
            : null
        }
        if (!onOpenPaper || !paperIDs.has(action.paperID)) return null
        const paperID = action.paperID
        return { label: action.label, run: () => onOpenPaper(paperID) }
      }),
    [doc, onAskAI, onOpenPaper, paperIDs, closePlan],
  )

  const failureText = failure ? t(failure.key) : null

  return doc ? (
    <div className="wb-digest">
      {doc.map((section, index) => (
        <DigestSectionCard
          section={section}
          action={sectionActions[index] ?? null}
          key={`${index}-${section.headline.slice(0, 24)}`}
          nextLabel={t("digestNextPrefix")}
        />
      ))}
    </div>
  ) : items.length > 0 ? (
    <ol className="wb-daily__items">
      {items.map((item, index) => (
        <li className="wb-daily__item" key={`${index}-${item.slice(0, 24)}`}>
          <span className="wb-daily__item-mark" aria-hidden="true">
            {index + 1}
          </span>
          <span className="wb-daily__item-text">{item}</span>
        </li>
      ))}
    </ol>
  ) : running ? (
    <p className="wb-daily__quiet" role="status">
      {t("digestRunning")}
    </p>
  ) : failureText ? (
    <p className="wb-daily__quiet" title={failure?.detail ?? undefined}>
      {failureText}
    </p>
  ) : activeProfile ? (
    <p className="wb-daily__quiet">{text ? t("digestNoItems") : t("digestIdle")}</p>
  ) : (
    <p className="wb-daily__quiet">
      {props.hideAction && props.onConfigure ? (
        <button className="wb-overview-link" onClick={props.onConfigure}>
          {t("digestNotConfigured")}
        </button>
      ) : (
        t("digestNotConfigured")
      )}
    </p>
  )
}

/**
 * The AI version of the reader's `TodayOverview` card. A compliant provider
 * answers with the structured document and the plan half becomes a stack of
 * section cards (kicker → assertive headline → blocks → action bubble); any
 * prose, fenced, or truncated answer degrades to the original lead + numbered
 * items list. Action bubbles render only when the host can actually perform
 * the jump they promise.
 */
export function DailyDigestCard(props: DailyDigestProps) {
  const { locale, t } = useTranslation()
  const state = useDailyDigest(props)
  const { dayStart, text, running, activeProfile, run } = state
  const { onOpenPaper } = props
  const [planOpen, setPlanOpen] = useState(false)
  const closePlan = useCallback(() => setPlanOpen(false), [])
  const stats = useMemo(() => {
    const today = new Date(dayStart)
    let dueSoon = 0
    let overdue = 0
    const deadlines: { paper: ResearchPaper; date: Date }[] = []
    for (const paper of props.papers) {
      const date = parseDeadline(paper.deadline)
      if (!date) continue
      const days = daysUntil(date, today)
      if (days < 0) overdue += 1
      else if (days <= 7) dueSoon += 1
      if (days <= 7) deadlines.push({ paper, date })
    }
    deadlines.sort((a, b) => a.date.getTime() - b.date.getTime())
    return { dueSoon, overdue, deadlines: deadlines.slice(0, 2) }
  }, [props.papers, dayStart])

  // Structured first: any failure in parseDigest falls through to the original
  // line-splitting so prose answers keep rendering exactly as before.
  const doc = useMemo(() => (text ? parseDigest(text) : null), [text])
  const { lead, items } = useMemo(
    () => (doc ? { lead: null, items: [] } : splitDigest(text ?? "")),
    [doc, text],
  )
  const checklistAction = text ? () => setPlanOpen(true) : activeProfile ? run : props.onConfigure
  const planContent = (
    <DigestPlan props={props} state={state} doc={doc} items={items} closePlan={closePlan} />
  )
  const leadScope = stats.overdue > 0 ? "overdue" : stats.dueSoon > 0 ? "due" : "active"
  const overviewLead =
    leadScope === "overdue"
      ? t("overviewLeadOverdue").replace("{count}", String(stats.overdue))
      : leadScope === "due"
        ? t("overviewLeadDue").replace("{count}", String(stats.dueSoon))
        : t("overviewLeadActive")

  return (
    <section
      className={`wb-daily${doc ? " wb-daily--structured" : ""}`}
      aria-label={t("dailyProgressPlan")}
    >
      <div className="wb-daily__signal">
        <div className="wb-daily__heading">
          <span className="wb-daily__icon" aria-hidden="true">
            <Sparkle weight="fill" />
          </span>
          <div>
            <p>{t("dailyProgressEyebrow")}</p>
            <h2>
              {props.onShowPapers ? (
                <button
                  className="wb-overview-link"
                  onClick={lead ? () => setPlanOpen(true) : () => props.onShowPapers?.(leadScope)}
                >
                  {lead ?? overviewLead}
                </button>
              ) : (
                (lead ??
                (stats.overdue || stats.dueSoon ? overviewLead : t("dailyProgressLeadFallback")))
              )}
            </h2>
          </div>
        </div>
        {!props.hideAction && (
          <p className="wb-daily__description">{t("dailyProgressDescription")}</p>
        )}
        <dl>
          {(
            [
              ["active", t("digestStatPapers"), props.papers.length],
              ["due", t("digestStatDueSoon"), stats.dueSoon],
              ["overdue", t("digestStatOverdue"), stats.overdue],
            ] as const
          ).map(([scope, label, count]) => (
            <div key={scope}>
              <dt>
                {props.onShowPapers ? (
                  <button
                    className="wb-overview-link"
                    aria-label={label + " · " + count}
                    onClick={() => props.onShowPapers?.(scope)}
                  >
                    {label}
                  </button>
                ) : (
                  label
                )}
              </dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
        {!props.hideAction && (
          <div className="wb-daily__actions">
            {activeProfile ? (
              <button
                className="wb-btn"
                type="button"
                disabled={running}
                onClick={() => void run()}
              >
                {running ? <CircleNotch className="spin" /> : <Sparkle />}
                {text ? t("digestRegenerate") : t("digestGenerate")}
              </button>
            ) : props.onConfigure ? (
              <button className="wb-btn" type="button" onClick={props.onConfigure}>
                <Brain />
                {t("configureAI")}
              </button>
            ) : null}
          </div>
        )}
      </div>
      <div className="wb-daily__plan">
        <div className="wb-daily__plan-head">
          <span>
            <i />
            {props.hideAction && (text || activeProfile || props.onConfigure) ? (
              <button
                type="button"
                className="wb-overview-link"
                disabled={running && !text}
                onClick={checklistAction}
              >
                {t("digestPlanTitle")}
              </button>
            ) : (
              t("digestPlanTitle")
            )}
          </span>
          {text && <small>{t("digestPlanFresh")}</small>}
        </div>
        {!lead &&
          onOpenPaper &&
          (props.onShowPapers || !text) &&
          stats.deadlines.map(({ paper, date }, index) => (
            <button
              key={paper.id}
              type="button"
              className="wb-deadline-paper wb-overview-link"
              onClick={() => onOpenPaper(paper.id)}
              title={paper.title || t("untitled")}
            >
              {index === 0 && <span className="sr-only">{t("overviewFirstDeadline")}</span>}
              <time dateTime={formatDeadline(date)}>
                {date.toLocaleDateString(locale, { month: "short", day: "numeric" })}
              </time>
              <strong>{paper.title || t("untitled")}</strong>
              <ArrowUpRight size={14} aria-hidden="true" />
            </button>
          ))}
        {planContent}
        {props.hideAction && planOpen && (
          <Dialog.Root open onOpenChange={setPlanOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content
                className="dialog-content wb-overview-detail"
                aria-describedby={undefined}
              >
                <div className="dialog-header">
                  <Dialog.Title>{t("digestPlanTitle")}</Dialog.Title>
                  <Dialog.Close className="wb-btn">{t("close")}</Dialog.Close>
                </div>
                {lead && <p>{lead}</p>}
                {planContent}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        )}
      </div>
    </section>
  )
}
