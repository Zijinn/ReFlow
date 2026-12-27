import { useMemo, type ReactNode } from "react"

import { addRecord, createQuickTask, deleteRecord, type ResearchRecord } from "../../api/client"
import type { ResearchPaper } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { dateKey, type PlanTask, recordNames, type RecordKind } from "./researchPlan"
import { parseDeadline } from "./utils"

import type { Navigation, PanelData, Mutation, Prompt, PanelRequest } from "./ResearchPanel"

export function TaskResult({ task, onTask }: { task: PlanTask; onTask: Navigation["onTask"] }) {
  const { locale } = useTranslation()
  const zh = locale === "zh-CN"
  return (
    <button
      key={task.kind + task.id}
      className="rf-result"
      onClick={() => onTask(task.kind, task.id)}
    >
      <span>
        {task.done ? "✓ " : ""}
        {task.title}
      </span>
      <small>
        {task.due} {task.kind === "quick" ? (zh ? "即时任务" : "Task") : zh ? "长任务" : "Project"}{" "}
        ↗
      </small>
    </button>
  )
}
export function Empty() {
  const { locale } = useTranslation()
  return <p>{locale === "zh-CN" ? "暂无记录" : "No records yet"}</p>
}

interface RecordProps extends Navigation {
  data: Pick<PanelData, "papers" | "tasks" | "all">
  ideas: boolean
  mutation: Mutation
  paperID: string
  source: PanelRequest["source"]
  highlight: string
  kind: RecordKind
  setKind: (kind: RecordKind) => void
  selected: string[]
  setSelected: (ids: string[]) => void
  setStatus: (status: string) => void
  setConfirm: Prompt
  choosePaper: (id: string) => void
  onSaved: () => void
}

export function Records(props: RecordProps) {
  const { ideas, mutation, paperID, source, highlight, selected, onPaper, onTask, setStatus } =
    props
  const { papers, tasks, all } = props.data
  const { locale, t } = useTranslation()
  const zh = locale === "zh-CN"
  const archive = !ideas
  const busy = mutation.isPending
  const paperByID = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers])
  const paper = paperByID.get(paperID) ?? (!paperID && archive && !source ? papers[0] : undefined)
  const { linked, actions } = useMemo(() => {
    const linked = tasks.filter((task) => task.paper === paper?.id)
    const actions = new Map<string, PlanTask>()
    for (const task of linked) {
      const key = task.title.trim()
      if (!task.done && !actions.has(key)) actions.set(key, task)
    }
    return { linked, actions }
  }, [tasks, paper?.id])
  const visible = useMemo(() => {
    const rows = all.filter((row) => (ideas ? row.kind === "idea" : row.paper_id === paper?.id))
    // Move only the search target. Do not change the query's cached order.
    const focusIndex = highlight ? rows.findIndex((row) => row.id === highlight) : -1
    if (focusIndex > 0) rows.unshift(...rows.splice(focusIndex, 1))
    return rows
  }, [all, ideas, paper?.id, highlight])

  function addTask(title: string) {
    if (!paper || !title.trim()) return
    const date = parseDeadline(paper.deadline)
    mutation.mutate(() =>
      createQuickTask({
        title: title.trim(),
        paper_id: paper.id,
        due_date: date ? dateKey(date) : undefined,
      }),
    )
  }
  function taskAction(title: string) {
    const match = actions.get(title.trim())
    return (
      <button
        type="button"
        className="rf-link"
        key={title}
        disabled={busy}
        onClick={() => (match ? onTask(match.kind, match.id) : addTask(title))}
      >
        {match ? "↗ " : "＋ "}
        {title}
      </button>
    )
  }

  const chosen = new Set(selected)
  function prepareAI(key: string) {
    if (!paper) return
    const excerpts = visible.filter((r) => chosen.has(r.id))
    const draft = [t(key), ...excerpts.map((r) => [r.title, r.body].join("\n"))].join("\n\n")
    if (draft.length > 4000)
      return setStatus(
        zh
          ? "所选摘录超过 4000 字，请减少选择。"
          : "Select fewer excerpts (4,000 character limit).",
      )
    onPaper(paper, draft)
  }

  return (
    <>
      <select
        aria-label={t("linkPaper")}
        value={paper?.id ?? ""}
        disabled={busy}
        onChange={(e) => props.choosePaper(e.target.value)}
      >
        {(!archive || !paper) && (
          <option value="">
            {ideas
              ? zh
                ? "独立灵感，不关联论文"
                : "Standalone idea"
              : zh
                ? "请选择论文"
                : "Select a paper"}
          </option>
        )}
        {papers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </select>
      {archive && !papers.length && (
        <p>{zh ? "请先在工作台新建一篇论文。" : "Create a paper in the workbench first."}</p>
      )}
      {archive && paper && !source && (
        <>
          <div className="rf-line">
            <strong>
              {[
                paper.current_journal || paper.target_journal || paper.journal,
                paper.manuscript_id,
                paper.deadline,
              ]
                .filter(Boolean)
                .join(" · ")}
            </strong>
            <button className="rf-link" onClick={() => onPaper(paper)}>
              {zh ? "打开论文" : "Open paper"} ↗
            </button>
          </div>
          {paper.history.map((h, i) => (
            <p key={i}>{[h.date, h.journal, h.status].filter(Boolean).join(" · ")}</p>
          ))}
          <h3>{zh ? "下一步与关联任务" : "Next action and linked tasks"}</h3>
          {paper.next_action.trim() && taskAction(paper.next_action)}
          {linked.map((task) => (
            <TaskResult key={task.kind + task.id} task={task} onTask={onTask} />
          ))}
          {!linked.length && !paper.next_action.trim() && <Empty />}
        </>
      )}

      {(ideas || paper || source) && (
        <RecordForm
          paper={paper}
          source={source}
          ideas={ideas}
          kind={props.kind}
          setKind={props.setKind}
          onSaved={props.onSaved}
          mutation={mutation}
        />
      )}
      {!source && (
        <>
          {archive && paper && (
            <div className="rf-ai">
              <p>
                {zh
                  ? "勾选下方记录可生成 AI 提问草稿，核对后手动发送。"
                  : "Select records to draft a prompt. Review before sending."}
              </p>
              <div className="rf-tools">
                {["compareEvidence", "contribution", "reviewer"].map((key) => (
                  <button
                    key={key}
                    disabled={key === "compareEvidence" && selected.length < 2}
                    onClick={() => prepareAI(key + "Prompt")}
                  >
                    {t(key)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {visible.map((r) => (
            <RecordRow
              key={r.id}
              r={r}
              taskAction={taskAction}
              ideas={ideas}
              checked={chosen.has(r.id)}
              onToggle={(checked) =>
                props.setSelected(
                  checked ? [...selected, r.id] : selected.filter((id) => id !== r.id),
                )
              }
              paperTitle={paperByID.get(r.paper_id)?.title}
              changePage={props.changePage}
              onEntry={props.onEntry}
              setConfirm={props.setConfirm}
              mutation={mutation}
            />
          ))}
          {!visible.length && <Empty />}
        </>
      )}
    </>
  )
}

function RecordForm({
  paper,
  source,
  ideas,
  kind,
  setKind,
  mutation,
  onSaved,
}: Pick<RecordProps, "source" | "ideas" | "kind" | "setKind" | "mutation" | "onSaved"> & {
  paper?: ResearchPaper
}) {
  const { locale, t } = useTranslation()
  const zh = locale === "zh-CN"
  const names = recordNames(zh)
  const archive = !ideas
  const busy = mutation.isPending
  return (
    <form
      key={source?.id || "new"}
      className="rf-compose"
      onSubmit={(e) => {
        e.preventDefault()
        if (busy || (!paper && !ideas)) return
        const form = e.currentTarget
        const fields = new FormData(form)
        const field = (name: string) => {
          const value = fields.get(name)
          return typeof value === "string" ? value : ""
        }
        mutation.mutate(
          () =>
            addRecord({
              kind: ideas ? "idea" : kind,
              paper_id: paper?.id ?? "",
              title: field("title").trim(),
              body: field("body"),
              reference: field("reference"),
              entry_id: source?.id ?? "",
            }),
          {
            onSuccess: () => {
              form.reset()
              onSaved()
            },
          },
        )
      }}
    >
      <div className="rf-line">
        {archive && !source && (
          <select
            aria-label={zh ? "记录类型" : "Record type"}
            value={kind}
            onChange={(e) => setKind(e.target.value as RecordKind)}
          >
            {Object.entries(names).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        )}
        <input
          name="title"
          required
          maxLength={500}
          defaultValue={source?.title}
          aria-label={zh ? "记录标题" : "Record title"}
          placeholder={
            kind === "version"
              ? zh
                ? "如 v2 · 补充稳健性检验"
                : "v2 · robustness checks"
              : zh
                ? "记录标题"
                : "Record title"
          }
        />
      </div>
      {archive && (
        <input
          name="reference"
          defaultValue={source?.reference}
          aria-label={zh ? "资料索引" : "Reference"}
          placeholder={
            kind === "version"
              ? zh
                ? "文件名或路径，仅记录索引，不复制文件"
                : "File reference only, no file copy"
              : zh
                ? "DOI、链接或稿件编号（可选）"
                : "DOI, link or manuscript ID (optional)"
          }
        />
      )}
      <textarea
        name="body"
        defaultValue={source?.body}
        aria-label={zh ? "记录正文" : "Details"}
        placeholder={
          kind === "review"
            ? zh
              ? "每行一条修改意见，保存后可逐条转为任务"
              : "One revision per line to create tasks"
            : zh
              ? "批注、研究想法或变更说明"
              : "Notes, ideas or changes"
        }
      />
      <button
        type="submit"
        className="button button--primary"
        disabled={busy || (!ideas && !paper)}
      >
        {source ? t("linkPaper") : zh ? "保存记录" : "Save record"}
      </button>
    </form>
  )
}

function RecordRow({
  r,
  ideas,
  checked,
  onToggle,
  taskAction,
  paperTitle,
  onEntry,
  changePage,
  mutation,
  setConfirm,
}: Pick<RecordProps, "ideas" | "onEntry" | "changePage" | "mutation" | "setConfirm"> & {
  r: ResearchRecord
  checked: boolean
  onToggle: (value: boolean) => void
  taskAction: (title: string) => ReactNode
  paperTitle?: string
}) {
  const { locale, t } = useTranslation()
  const zh = locale === "zh-CN"
  const names = recordNames(zh)
  const archive = !ideas
  const busy = mutation.isPending
  return (
    <article className="rf-entry">
      <div className="rf-line">
        <label>
          {archive && (
            <input type="checkbox" checked={checked} onChange={(e) => onToggle(e.target.checked)} />
          )}{" "}
          {names[r.kind]} · {r.title}
        </label>
        <small>{dateKey(new Date(r.created_at))}</small>
      </div>
      {r.reference && <p>{r.reference}</p>}
      {r.body && <div className="rf-notes">{r.body}</div>}
      {r.kind === "review" && r.body && (
        <div className="rf-revisions">
          <p>
            {zh
              ? "＋ 新建返修任务　↗ 查看已有任务"
              : "＋ Create revision task　↗ View existing task"}
          </p>
          {[
            ...new Set(
              r.body
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean),
            ),
          ].map(taskAction)}
        </div>
      )}
      <div className="rf-tools">
        {r.entry_id && (
          <button onClick={() => onEntry(r.entry_id)}>{zh ? "返回原文" : "Read source"} ↗</button>
        )}
        {ideas && r.paper_id && (
          <button onClick={() => changePage("researchArchive", r.paper_id, r.id)}>
            {paperTitle} ↗
          </button>
        )}
        <button
          disabled={busy}
          onClick={() =>
            setConfirm({
              message: (zh ? "移入回收站？ " : "Move to trash? ") + r.title,
              act: () => mutation.mutate(() => deleteRecord(r.id)),
            })
          }
        >
          {t("delete")}
        </button>
      </div>
    </article>
  )
}
