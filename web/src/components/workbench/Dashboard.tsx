import "./overview-dashboard.css"

import {
  ArrowUpRight,
  Books,
  Brain,
  CalendarBlank,
  ListChecks,
  NewspaperClipping,
  NotePencil,
  PaperPlaneTilt,
  Sparkle,
  Star,
  Tag,
} from "@phosphor-icons/react"
import * as Dialog from "@radix-ui/react-dialog"
import { type ReactNode, useMemo, useRef, useState } from "react"

import type { AIProfile, ResearchPaper, ResearchTag } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { computeProgress } from "../../lib/research"
import { DailyDigestCard } from "./DailyDigest"
import { ManuscriptDesk, SubmissionRegister } from "./ManuscriptDesk"
import { daysUntil, parseDeadline } from "./utils"

export type DashboardTab = "research" | "submitted" | "published" | "calendar"

const CHART_COLORS = {
  blue: "var(--wb-hue-blue)",
  amber: "var(--wb-hue-amber)",
  teal: "var(--wb-hue-teal)",
} as const

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function startOfWeek(date: Date): Date {
  const start = startOfDay(date)
  const offset = (start.getDay() + 6) % 7
  start.setDate(start.getDate() - offset)
  return start
}

function parsePaperDate(raw: string): Date | null {
  const date = parseDeadline(raw)
  if (date) return date
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

type DetailKey =
  | "all"
  | "active"
  | "due"
  | "overdue"
  | "priority"
  | "nearDone"
  | "midway"
  | "early"
  | "trend"
  | number

type UpdateWeek = { start: Date; label: string; papers: ResearchPaper[] }

function daysBetween(from: Date, to: Date): number {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000)
}

export function Dashboard(props: {
  research: ResearchPaper[]
  submitted: ResearchPaper[]
  published: ResearchPaper[]
  tags?: ResearchTag[]
  aiProfiles?: AIProfile[]
  onConfigureAI?: () => void
  onAskAI?: () => void
  onOpenPaper?: (paperID: string) => void
  onNavigate: (tab: DashboardTab) => void
  onRunDigest?: () => void
  digestRunning?: boolean
  onOpenTasks?: () => void
  onOpenPreferences?: () => void
  onOpenReader?: () => void
  onRegisterDigestRun?: (run: (() => void) | null) => void
  onDigestStateChange?: (state: { running: boolean; hasText: boolean }) => void
}) {
  const { t, locale } = useTranslation()
  const { research, submitted, published } = props
  const [detail, setDetail] = useState<DetailKey | null>(null)

  const opener = useRef<HTMLElement | SVGElement | null>(null)
  const openDetail = (key: DetailKey) => {
    const active = document.activeElement
    opener.current = active instanceof HTMLElement || active instanceof SVGElement ? active : null
    setDetail(key)
  }

  const avg = useMemo(() => {
    if (research.length === 0) return 0
    const total = research.reduce((sum, paper) => sum + computeProgress(paper.stages), 0)
    return Math.round(total / research.length)
  }, [research])

  const overdueItems = useMemo(
    () =>
      [...research, ...submitted].filter((paper) => {
        const date = parseDeadline(paper.deadline)
        return date !== null && daysUntil(date) < 0
      }),
    [research, submitted],
  )
  const dueSoon = useMemo(
    () =>
      [...research, ...submitted].filter((paper) => {
        const date = parseDeadline(paper.deadline)
        if (!date) return false
        const days = daysUntil(date)
        return days >= 0 && days <= 7
      }),
    [research, submitted],
  )

  const priorityTag = useMemo(
    () =>
      [...(props.tags ?? [])].sort((left, right) => left.position - right.position)[0] ?? undefined,
    [props.tags],
  )
  const priorityProjects = useMemo(
    () => (priorityTag ? research.filter((paper) => paper.tag_ids.includes(priorityTag.id)) : []),
    [priorityTag, research],
  )

  const progressBuckets = useMemo(() => {
    const buckets: Record<"nearDone" | "midway" | "early", ResearchPaper[]> = {
      nearDone: [],
      midway: [],
      early: [],
    }
    for (const paper of research) {
      const progress = computeProgress(paper.stages)
      buckets[progress >= 80 ? "nearDone" : progress >= 40 ? "midway" : "early"].push(paper)
    }
    return buckets
  }, [research])

  const currentMonday = startOfWeek(new Date()).getTime()
  const weeklyUpdates = useMemo(() => {
    const monday = new Date(currentMonday)
    const dateFormat = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
    })
    const buckets = Array.from({ length: 8 }, (_, index): UpdateWeek => {
      const start = new Date(monday)
      start.setDate(start.getDate() - (7 - index) * 7)
      const end = new Date(start)
      end.setDate(end.getDate() + 6)
      return { start, label: dateFormat.formatRange(start, end), papers: [] }
    })
    for (const paper of [...research, ...submitted, ...published]) {
      const date = parsePaperDate(paper.last_updated)
      if (!date) continue
      const weeksAgo = Math.round(daysBetween(startOfWeek(date), monday) / 7)
      buckets[7 - weeksAgo]?.papers.push(paper)
    }
    return buckets
  }, [currentMonday, locale, published, research, submitted])

  const digestPapers = useMemo(() => [...research, ...submitted], [research, submitted])
  const paperTotal = research.length + submitted.length + published.length

  const groups = {
    all: { title: t("overviewPaperMix"), papers: [...digestPapers, ...published] },
    active: { title: t("digestStatPapers"), papers: digestPapers },
    due: { title: t("overviewDueSoon"), papers: dueSoon },
    overdue: { title: t("overviewOverdue"), papers: overdueItems },
    priority: { title: t("overviewPriority"), papers: priorityProjects },
    nearDone: { title: t("overviewNearDone") + " · ≥80%", papers: progressBuckets.nearDone },
    midway: { title: t("overviewMidway") + " · 40–79%", papers: progressBuckets.midway },
    early: { title: t("overviewEarly") + " · <40%", papers: progressBuckets.early },
    trend: {
      title: t("overviewTrend"),
      papers: [...weeklyUpdates].reverse().flatMap((week) => week.papers),
    },
  }
  const selectedWeek = typeof detail === "number" ? weeklyUpdates[detail] : undefined
  const selected = selectedWeek
    ? { title: t("overviewTrend") + " · " + selectedWeek.label, papers: selectedWeek.papers }
    : typeof detail === "string"
      ? groups[detail]
      : null
  const mix = [
    {
      label: t("researchCount"),
      value: research.length,
      color: CHART_COLORS.blue,
      onClick: () => props.onNavigate("research"),
    },
    {
      label: t("submittedCount"),
      value: submitted.length,
      color: CHART_COLORS.amber,
      onClick: () => props.onNavigate("submitted"),
    },
    {
      label: t("publishedCount"),
      value: published.length,
      color: CHART_COLORS.teal,
      onClick: () => props.onNavigate("published"),
    },
  ]

  const openManuscript = (paper: ResearchPaper) => {
    if (props.onOpenPaper) props.onOpenPaper(paper.id)
    else props.onNavigate(paper.kind)
  }

  return (
    <div className="wb-overview">
      <section className="wb-ov-section wb-brief">
        <SectionLabel>{t("overviewToday")}</SectionLabel>
        <DailyDigestCard
          papers={digestPapers}
          profiles={props.aiProfiles ?? []}
          onConfigure={props.onConfigureAI}
          onAskAI={props.onAskAI}
          onOpenPaper={props.onOpenPaper}
          onShowPapers={openDetail}
          hideAction
          onRegisterRun={props.onRegisterDigestRun}
          onStateChange={props.onDigestStateChange}
        />
      </section>

      <section className="wb-ov-section wb-summary">
        <SectionLabel>{t("overviewSummary")}</SectionLabel>
        <div className="wb-ov-metrics">
          <MetricCard
            label={t("workingPapers")}
            badge={weeklyUpdates.at(-1)?.papers.some((paper) => paper.kind === "research") ? t("overviewThisWeek") : undefined}
            value={research.length}
            foot={t("overviewViewAll")}
            onClick={() => props.onNavigate("research")}
          />
          <MetricCard
            label={t("submissions")}
            value={submitted.length}
            foot={t("overviewViewAll")}
            onClick={() => props.onNavigate("submitted")}
          />
          <MetricCard
            label={t("publications")}
            value={published.length}
            foot={t("overviewViewAll")}
            onClick={() => props.onNavigate("published")}
          />
          <MetricCard
            label={t("averageProgress")}
            value={research.length ? `${avg}%` : "—"}
            foot={t("overviewBasedOnWorking").replace("{count}", String(research.length))}
            onClick={() => props.onNavigate("research")}
          />
          <MetricCard
            label={t("overviewDueSoon")}
            value={dueSoon.length}
            foot={
              dueSoon.length === 0
                ? t("overviewNoneDueSoon")
                : t("overviewDueInDays").replace("{count}", String(dueSoon.length))
            }
            onClick={() => openDetail("due")}
          />
          <MetricCard
            label={t("overviewOverdue")}
            value={overdueItems.length}
            foot={overdueItems[0]?.title ?? t("overviewNoneOverdue")}
            badge={overdueItems.length > 0 ? t("overviewNeedsAttention") : undefined}
            tone={overdueItems.length > 0 ? "warn" : undefined}
            onClick={() => openDetail("overdue")}
          />
          <MetricCard
            label={t("overviewPriority")}
            value={priorityProjects.length}
            foot={priorityTag?.name ?? t("overviewNoPriorityTag")}
            onClick={() => openDetail("priority")}
          />
          <MetricCard
            label={t("overviewTags")}
            value={props.tags?.length ?? 0}
            foot={t("overviewManageTags")}
            onClick={props.onOpenPreferences}
          />
        </div>
      </section>

      <section className="wb-ov-section wb-fusion-research">
        <SectionLabel>{t("deskManuscripts")}</SectionLabel>
        <ManuscriptDesk
          research={research}
          submitted={submitted}
          published={published}
          onOpen={openManuscript}
          onList={props.onNavigate}
        />
        <SubmissionRegister papers={submitted} onList={props.onNavigate} onOpen={openManuscript} />
      </section>

      <section className="wb-ov-section">
        <SectionLabel>{t("overviewInsights")}</SectionLabel>
        <div className="wb-fusion-charts">
          <article className="wb-fusion-chart">
            <ChartHead
              title={t("overviewPaperMix")}
              sub={t("overviewPaperMixDesc")}
              onClick={() => openDetail("all")}
              value={
                <>
                  {paperTotal.toLocaleString(locale)}
                  <small>{t(paperTotal === 1 ? "overviewPaperUnit" : "overviewPapersUnit")}</small>
                </>
              }
            />
            <div className="wb-mix-rows">
              {mix.map((entry) => {
                const share = paperTotal ? entry.value / paperTotal : 0
                return (
                  <button
                    type="button"
                    key={entry.label}
                    className="wb-mix-row"
                    onClick={entry.onClick}
                  >
                    <span>{entry.label}</span>
                    <strong>{entry.value.toLocaleString(locale)}</strong>
                    <span className="wb-mix-share">
                      {paperTotal ? share.toLocaleString(locale, { style: "percent" }) : "—"}
                    </span>
                    <span className="wb-mix-track" aria-hidden="true">
                      <span style={{ width: `${share * 100}%`, background: entry.color }} />
                    </span>
                  </button>
                )
              })}
            </div>
          </article>

          <article className="wb-fusion-chart">
            <ChartHead
              title={t("overviewTrend")}
              sub={t("overviewTrendDesc")}
              onClick={() => openDetail("trend")}
            />
            <TrendChart weeks={weeklyUpdates} onWeek={openDetail} />
          </article>

          <article className="wb-fusion-chart">
            <ChartHead
              title={t("overviewProgressMix")}
              sub={t("overviewProgressMixDesc")}
              onClick={() => props.onNavigate("research")}
              value={
                research.length ? (
                  <>
                    {avg}
                    <small>%</small>
                  </>
                ) : (
                  "—"
                )
              }
            />
            <button
              type="button"
              className="wb-progress-scale"
              onClick={() => props.onNavigate("research")}
              aria-label={t("overviewAvgProgress") + " · " + (research.length ? `${avg}%` : "—")}
            >
              <span className="wb-average-track" aria-hidden="true">
                {research.length > 0 && <span style={{ width: `${avg}%` }} />}
              </span>
              <span className="wb-scale-limits" aria-hidden="true">
                {[0, 40, 80, 100].map((point) => (
                  <span key={point} style={{ left: `${point}%` }}>
                    {point}%
                  </span>
                ))}
              </span>
            </button>
            <div className="wb-bucket-rows">
              {(
                [
                  ["nearDone", t("overviewNearDone"), "≥80%"],
                  ["midway", t("overviewMidway"), "40–79%"],
                  ["early", t("overviewEarly"), "<40%"],
                ] as const
              ).map(([key, label, range]) => {
                const count = progressBuckets[key].length
                return (
                  <button
                    type="button"
                    className="wb-bucket-row"
                    key={key}
                    onClick={() => openDetail(key)}
                  >
                    <span>{label}</span>
                    <span className="wb-bucket-range">{range}</span>
                    <strong>{count.toLocaleString(locale)}</strong>
                    <small>{t(count === 1 ? "overviewPaperUnit" : "overviewPapersUnit")}</small>
                  </button>
                )
              })}
            </div>
          </article>
        </div>
      </section>

      <section className="wb-ov-section">
        <SectionLabel>{t("overviewQuick")}</SectionLabel>
        <div className="wb-ov-quick">
          <QuickEntry
            Icon={NotePencil}
            title={t("overviewQuickResearch")}
            desc={t("overviewQuickResearchDesc").replace("{count}", String(research.length))}
            onClick={() => props.onNavigate("research")}
          />
          <QuickEntry
            Icon={PaperPlaneTilt}
            title={t("overviewQuickSubmitted")}
            desc={t("overviewQuickSubmittedDesc").replace("{count}", String(submitted.length))}
            onClick={() => props.onNavigate("submitted")}
          />
          <QuickEntry
            Icon={Books}
            title={t("overviewQuickPublished")}
            desc={t("overviewQuickPublishedDesc").replace("{count}", String(published.length))}
            onClick={() => props.onNavigate("published")}
          />
          <QuickEntry
            Icon={CalendarBlank}
            title={t("calendar")}
            desc={t("overviewQuickCalendarDesc")
              .replace("{overdue}", String(overdueItems.length))
              .replace("{soon}", String(dueSoon.length))}
            onClick={() => props.onNavigate("calendar")}
          />
          <QuickEntry
            Icon={Tag}
            title={t("overviewTags")}
            desc={t("overviewQuickTagsDesc").replace("{count}", String(props.tags?.length ?? 0))}
            onClick={props.onOpenPreferences}
          />
          <QuickEntry
            Icon={Star}
            title={t("overviewPriority")}
            desc={t("overviewQuickPriorityDesc").replace(
              "{count}",
              String(priorityProjects.length),
            )}
            onClick={() => openDetail("priority")}
          />
          <QuickEntry
            Icon={Sparkle}
            title={t("overviewQuickDigest")}
            desc={t("overviewQuickDigestDesc")}
            onClick={props.onRunDigest}
            disabled={props.digestRunning}
          />
          <QuickEntry
            Icon={ListChecks}
            title={t("moduleTasks")}
            desc={t("overviewQuickTasksDesc")}
            onClick={props.onOpenTasks}
          />
          <QuickEntry
            Icon={NewspaperClipping}
            title={t("reader")}
            desc={t("overviewQuickReaderDesc")}
            onClick={props.onOpenReader}
          />
        </div>
      </section>
      <Dialog.Root
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null)
        }}
      >
        {selected && (
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content
              className="dialog-content wb-overview-detail"
              aria-describedby={undefined}
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                if (opener.current?.isConnected) opener.current.focus()
              }}
            >
              <div className="dialog-header">
                <Dialog.Title>
                  {selected.title} · {selected.papers.length}
                </Dialog.Title>
                <Dialog.Close className="wb-btn">{t("close")}</Dialog.Close>
              </div>
              {selected.papers.length === 0 ? (
                <p role="status">{t("overviewNoMatchingPapers")}</p>
              ) : (
                <ul>
                  {selected.papers.map((paper) => (
                    <li key={paper.id}>
                      <button
                        type="button"
                        disabled={!props.onOpenPaper}
                        onClick={() => {
                          setDetail(null)
                          props.onOpenPaper?.(paper.id)
                        }}
                      >
                        <strong>{paper.title || t("untitled")}</strong>
                        <span>
                          {t(
                            paper.kind === "research"
                              ? "researchCount"
                              : paper.kind === "submitted"
                                ? "submittedCount"
                                : "publishedCount",
                          )}
                          {" · "}
                          {detail === "trend" || typeof detail === "number"
                            ? paper.last_updated.slice(0, 10)
                            : detail === "due" || detail === "overdue"
                              ? paper.deadline
                              : paper.kind === "research"
                                ? computeProgress(paper.stages) + "%"
                                : paper.journal || paper.current_journal || "—"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </Dialog.Root>
      <div className="wb-ov-footnote">
        <Brain size={13} aria-hidden="true" />
        {t("overviewPrivacyNote")}
      </div>
    </div>
  )
}

function SectionLabel(props: { children: string }) {
  return (
    <h2 className="wb-ov-section-label"><span>{props.children}</span></h2>
  )
}

function MetricCard(props: {
  label: string
  value: number | string
  foot: string
  badge?: string
  tone?: "warn"
  onClick?: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className={`wb-ov-card wb-ov-metric ${props.tone ? "wb-ov-metric--warn" : ""}`}
      disabled={!props.onClick || props.disabled}
      onClick={props.onClick}
    >
      <div className="wb-ov-metric-top">
        <span>{props.label}</span>
        {props.badge && <b className="wb-ov-badge">{props.badge}</b>}
      </div>
      <div className="wb-ov-metric-value">{props.value}</div>
      <div className="wb-ov-metric-foot">
        <span>{props.foot}</span>
        <span className="wb-ov-arrow">→</span>
      </div>
    </button>
  )
}

function ChartHead(props: { title: string; sub: string; onClick: () => void; value?: ReactNode }) {
  return (
    <h3 className="wb-fusion-chart-head">
      <button type="button" onClick={props.onClick}>
        <span className="wb-chart-copy">
          <span className="wb-chart-title">
            {props.title}
            <ArrowUpRight size={13} aria-hidden="true" />
          </span>
          <span className="wb-chart-sub">{props.sub}</span>
        </span>
        {props.value !== undefined && <span className="wb-chart-stat">{props.value}</span>}
      </button>
    </h3>
  )
}

function TrendChart(props: { weeks: UpdateWeek[]; onWeek: (week: number) => void }) {
  const { t, locale } = useTranslation()
  const peak = Math.max(1, ...props.weeks.map((week) => week.papers.length))
  const shortDate = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" })
  const compactCount = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  })
  return (
    <div className="wb-weekly" role="group" aria-label={t("overviewTrend")}>
      {props.weeks.map((week, index) => {
        const value = week.papers.length
        const current = index === props.weeks.length - 1
        const unit = t(value === 1 ? "overviewPaperUnit" : "overviewPapersUnit")
        const label = `${current ? t("overviewThisWeek") + " · " : ""}${week.label} · ${value.toLocaleString(locale)} ${unit}`
        return (
          <button
            type="button"
            className="wb-week"
            key={index}
            data-current={current || undefined}
            aria-label={label}
            title={label}
            onClick={() => props.onWeek(index)}
          >
            <span className="wb-week-plot" aria-hidden="true">
              <span className="wb-week-bar" style={{ height: `${(value / peak) * 100}%` }}>
                <span className="wb-week-count">
                  {value < 1000 ? value : compactCount.format(value)}
                </span>
              </span>
            </span>
            <span className="wb-week-date" aria-hidden="true">
              {current ? t("overviewThisWeek") : shortDate.format(week.start)}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function QuickEntry(props: {
  Icon: typeof NotePencil
  title: string
  desc: string
  onClick?: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className="wb-ov-card wb-ov-quick-card"
      disabled={!props.onClick || props.disabled}
      onClick={props.onClick}
    >
      <span className="wb-ov-quick-icon">
        <props.Icon size={17} weight="regular" aria-hidden="true" />
      </span>
      <span className="wb-ov-quick-text">
        <b>{props.title}</b>
        <span>{props.desc}</span>
      </span>
      <span className="wb-ov-arrow">→</span>
    </button>
  )
}
