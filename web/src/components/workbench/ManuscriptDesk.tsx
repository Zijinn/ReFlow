import "./manuscript-desk.css"

import { ArrowUpRight, Check, FileText } from "@phosphor-icons/react"
import { useId, useMemo, useState } from "react"

import type { ResearchKind, ResearchPaper } from "../../api/types"
import { type Translator, useTranslation } from "../../lib/i18n"
import {
  computeProgress,
  countStageLeaves,
  stageTicks,
  SUBMISSION_STATUS_OPTIONS,
} from "../../lib/research"
import { deadlineDays, formatDeadline, parseDeadline } from "./utils"

const previewLimit = 5

function submissionStatus(raw: string, t: Translator): string {
  const status = raw || "submitted"
  const option = SUBMISSION_STATUS_OPTIONS.find((entry) => entry.value === status)
  return option ? t(option.key) : status
}

function recordDate(value: string): string {
  const parsed = parseDeadline(value)
  return parsed ? formatDeadline(parsed) : value
}

type PaperActions = {
  onOpen: (paper: ResearchPaper) => void
  onList: (kind: ResearchKind) => void
}

export function ManuscriptDesk({
  research,
  submitted,
  published,
  onList,
  onOpen,
}: PaperActions & {
  research: ResearchPaper[]
  submitted: ResearchPaper[]
  published: ResearchPaper[]
}) {
  const { t } = useTranslation()
  const [pickedID, setPickedID] = useState<string | null>(null)
  const groupID = useId()
  const pool = research.length ? research : submitted.length ? submitted : published
  const rows = useMemo(() => {
    const ordered =
      pool[0]?.kind === "published"
        ? pool
        : [...pool].sort((a, b) => deadlineDays(a) - deadlineDays(b))
    return ordered.slice(0, previewLimit)
  }, [pool])
  const selected = rows.find((paper) => paper.id === pickedID) ?? rows[0]
  if (!selected) {
    return (
      <section className="wb-manuscripts wb-manuscripts--empty" aria-label={t("deskManuscripts")}>
        <FileText aria-hidden="true" size={27} weight="light" />
        <h2>{t("deskEmptyTitle")}</h2>
        <button type="button" className="wb-desk-link" onClick={() => onList("research")}>
          {t("workingPapers")} <ArrowUpRight aria-hidden="true" size={15} />
        </button>
      </section>
    )
  }
  const kind = selected.kind
  const working = kind === "research"
  const inReview = kind === "submitted"
  const collection = t(working ? "workingPapers" : inReview ? "submissions" : "publications")
  const leaves = countStageLeaves(selected.stages)
  const milestones = stageTicks(selected.stages)
  const stage = milestones.find((entry) => entry.fraction < 1)
  const currentStage = !leaves.total
    ? t("deskNoStages")
    : stage
      ? stage.name || t("notFilled")
      : t("stageAllDone")
  const venue = working
    ? selected.target_journal
    : inReview
      ? selected.current_journal
      : selected.journal
  const note = kind === "published" ? selected.abstract : selected.next_action

  return (
    <section className="wb-manuscripts" aria-label={t("deskManuscripts")}>
      <ManuscriptFigure
        rows={rows}
        selected={selected}
        groupID={groupID}
        collection={collection}
        count={pool.length}
        onList={() => onList(kind)}
        onSelect={setPickedID}
      />
      <article className="wb-record" id={groupID + "-record"} aria-labelledby={groupID + "-title"}>
        <div className="wb-record-kind">
          <FileText size={16} aria-hidden="true" />
          <span>{collection}</span>
          {selected.research_area && (
            <span className="wb-record-area">{selected.research_area}</span>
          )}
        </div>
        <h2 id={groupID + "-title"}>
          <button type="button" className="wb-overview-link" onClick={() => onOpen(selected)}>
            {selected.title || t("untitled")}
          </button>
        </h2>
        {selected.authors.length > 0 && (
          <p className="wb-record-authors" title={selected.authors.join(" · ")}>
            {selected.authors.join(" · ")}
          </p>
        )}
        {selected.keywords.length > 0 && (
          <p className="wb-record-keywords" title={selected.keywords.join(" · ")}>
            <span>{t("keywords")}</span>
            {selected.keywords.join(" · ")}
          </p>
        )}
        <dl className="wb-record-facts">
          {venue && (
            <div>
              <dt>{t(working ? "targetJournal" : inReview ? "currentJournal" : "deskJournal")}</dt>
              <dd>{venue}</dd>
            </div>
          )}
          {working && (
            <div>
              <dt>{t("stageCurrent")}</dt>
              <dd>
                {currentStage}
                {leaves.total > 0 && (
                  <small>
                    {t("deskStageCount")
                      .replace("{done}", String(leaves.done))
                      .replace("{total}", String(leaves.total))}
                  </small>
                )}
              </dd>
            </div>
          )}
          {kind !== "published" && selected.deadline && (
            <div>
              <dt>{t("deskDeadline")}</dt>
              <dd className="wb-record-date">{recordDate(selected.deadline)}</dd>
            </div>
          )}
          {inReview && (
            <div>
              <dt>{t("colStatus")}</dt>
              <dd>{submissionStatus(selected.status, t)}</dd>
            </div>
          )}
          {kind === "published" && selected.year && (
            <div>
              <dt>{t("deskYear")}</dt>
              <dd>{selected.year}</dd>
            </div>
          )}
        </dl>
        {working && milestones.length > 1 && milestones.length <= 6 && (
          <ol className="wb-record-stages" aria-label={t("deskProgress")}>
            {milestones.map((step, index) => (
              <li
                key={index}
                aria-current={step === stage ? "step" : undefined}
                data-complete={step.fraction === 1 || undefined}
                title={step.name + " · " + Math.round(step.fraction * 100) + "%"}
              >
                <span aria-hidden="true">
                  {step.fraction === 1 && <Check size={12} weight="bold" />}
                </span>
                <span>{step.name || t("notFilled")}</span>
                <span className="sr-only">{Math.round(step.fraction * 100)}%</span>
              </li>
            ))}
          </ol>
        )}
        <footer className="wb-record-action">
          {(note || kind !== "published") && (
            <div className="wb-record-note">
              <span>{t(kind === "published" ? "deskAbstract" : "nextAction")}</span>
              <p>{note || t("deskNoNextAction")}</p>
            </div>
          )}
          <button className="wb-btn wb-btn--primary" type="button" onClick={() => onOpen(selected)}>
            {t("deskOpenPaper")} <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        </footer>
      </article>
    </section>
  )
}

function ManuscriptFigure({
  rows,
  selected,
  groupID,
  collection,
  count,
  onList,
  onSelect,
}: {
  rows: ResearchPaper[]
  selected: ResearchPaper
  groupID: string
  collection: string
  count: number
  onList: () => void
  onSelect: (id: string) => void
}) {
  const { t } = useTranslation()
  const [showPercent, setShowPercent] = useState(false)
  const working = selected.kind === "research"
  const names = rows[0]?.stages.map((stage) => stage.name.trim()) ?? []
  // A column compares the same recorded stage for every paper. Custom or
  // missing plans can still be compared on the common completion scale.
  const comparable =
    working &&
    names.length >= 2 &&
    names.length <= 12 &&
    names.every(Boolean) &&
    new Set(names).size === names.length &&
    rows.every(
      (paper) =>
        paper.stages.length === names.length &&
        paper.stages.every((stage, index) => stage.name.trim() === names[index]),
    )
  const matrix = comparable && !showPercent
  const gridStyle = { gridTemplateColumns: `repeat(${names.length}, minmax(0, 1fr))` }
  return (
    <div className="wb-desk-figure" data-matrix={matrix || undefined}>
      <header className="wb-desk-heading">
        <h2>{working ? t("deskProgress") : collection}</h2>
        <button type="button" className="wb-desk-link" onClick={onList}>
          {t("deskAllCount").replace("{count}", String(count))}
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </header>
      {comparable && (
        <div className="wb-figure-mode" role="group" aria-label={t("deskFigureView")}>
          <button type="button" aria-pressed={matrix} onClick={() => setShowPercent(false)}>
            {t("deskMatrix")}
          </button>
          <button type="button" aria-pressed={!matrix} onClick={() => setShowPercent(true)}>
            {t("deskPercent")}
          </button>
        </div>
      )}
      <div
        className={working ? "wb-desk-axis" : "wb-desk-axis wb-desk-axis--text"}
        aria-hidden="true"
      >
        <span>{t("deskPickPaper")}</span>
        {matrix ? (
          <>
            <span
              className="wb-matrix-columns"
              data-dense={names.length > 6 || undefined}
              style={gridStyle}
            >
              {names.map((name) => (
                <span title={name} key={name}>
                  {name}
                </span>
              ))}
            </span>
            <span className="wb-desk-total">%</span>
          </>
        ) : working ? (
          <span className="wb-desk-ticks">
            <i>0</i>
            <i>50</i>
            <i>100%</i>
          </span>
        ) : (
          <span>{t(selected.kind === "submitted" ? "colStatus" : "deskYear")}</span>
        )}
      </div>
      <div className="wb-desk-choices" role="radiogroup" aria-label={t("deskPickPaper")}>
        {rows.map((paper, index) => {
          const picked = paper.id === selected.id
          const percent = paper.stages.length ? computeProgress(paper.stages) : null
          const value = working
            ? percent === null
              ? "—"
              : percent + "%"
            : paper.kind === "submitted"
              ? submissionStatus(paper.status, t)
              : paper.year || "—"
          const ticks = matrix ? stageTicks(paper.stages) : []
          const descriptionID = groupID + "-steps-" + index
          return (
            <label
              key={paper.id}
              className={working ? "wb-desk-row" : "wb-desk-row wb-desk-row--text"}
              data-picked={picked || undefined}
            >
              <input
                type="radio"
                name={groupID}
                value={paper.id}
                checked={picked}
                onChange={() => onSelect(paper.id)}
                aria-controls={groupID + "-record"}
                aria-describedby={matrix ? descriptionID : undefined}
                aria-label={
                  (paper.title || t("untitled")) +
                  " · " +
                  (working && percent === null ? t("deskNoStages") : value)
                }
              />
              <span className="wb-desk-row-title" title={paper.title}>
                {paper.title || t("untitled")}
              </span>
              {matrix ? (
                <>
                  <span className="wb-matrix-cells" style={gridStyle} aria-hidden="true">
                    {ticks.map((tick) => (
                      <span
                        key={tick.name}
                        title={tick.name + " · " + Math.round(tick.fraction * 100) + "%"}
                      >
                        <i style={{ width: tick.fraction * 100 + "%" }} />
                      </span>
                    ))}
                  </span>
                  <span id={descriptionID} className="sr-only">
                    {ticks
                      .map((tick) => tick.name + " " + Math.round(tick.fraction * 100) + "%")
                      .join(" · ")}
                  </span>
                </>
              ) : (
                working && (
                  <span className="wb-dot-plot" aria-hidden="true">
                    {percent !== null && (
                      <span className="wb-dot-stem" style={{ width: percent + "%" }}>
                        <i />
                      </span>
                    )}
                  </span>
                )
              )}
              <span className="wb-desk-value">{value}</span>
            </label>
          )
        })}
      </div>
      {matrix ? (
        <div className="wb-matrix-key">
          <span>
            <i data-fill="full" aria-hidden="true" />
            {t("deskCompleted")}
          </span>
          <span>
            <i data-fill="partial" aria-hidden="true" />
            {t("deskPartial")}
          </span>
          <span>
            <i aria-hidden="true" />
            {t("deskPending")}
          </span>
        </div>
      ) : (
        working && <p className="wb-desk-caption">{t("deskFigureNote")}</p>
      )}
      {count > rows.length && (
        <p className="wb-desk-caption">
          {t("deskPreviewLimit").replace("{count}", String(rows.length))}
        </p>
      )}
    </div>
  )
}

export function SubmissionRegister({
  papers,
  onOpen,
  onList,
}: PaperActions & { papers: ResearchPaper[] }) {
  const { t } = useTranslation()
  return (
    <section className="wb-submission-register" aria-label={t("deskSubmissions")}>
      <header className="wb-desk-heading">
        <h2>{t("deskSubmissions")}</h2>
        <button type="button" className="wb-desk-link" onClick={() => onList("submitted")}>
          {t("deskAllCount").replace("{count}", String(papers.length))}{" "}
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </header>
      {papers.length > 0 ? (
        <table className="wb-register-table">
          <thead>
            <tr>
              <th scope="col">{t("deskManuscript")}</th>
              <th scope="col">{t("colStatus")}</th>
              <th scope="col">{t("submissionDateLabel")}</th>
            </tr>
          </thead>
          <tbody>
            {papers.slice(0, 4).map((paper) => (
              <tr key={paper.id} onClick={() => onOpen(paper)}>
                <td>
                  <button type="button" title={paper.title}>
                    <span>{paper.title || t("untitled")}</span>
                    {paper.current_journal && <em>{paper.current_journal}</em>}
                  </button>
                </td>
                <td>
                  <span className="wb-register-status" data-status={paper.status || "submitted"}>
                    {submissionStatus(paper.status, t)}
                  </span>
                </td>
                <td>{recordDate(paper.submission_date) || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="wb-register-empty">{t("deskNoSubmissions")}</p>
      )}
    </section>
  )
}
