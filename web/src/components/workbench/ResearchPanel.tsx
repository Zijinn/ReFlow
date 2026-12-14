import * as Dialog from "@radix-ui/react-dialog"
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { X } from "@phosphor-icons/react"

import {
  addRecord, createQuickTask, deleteRecord, listEntries, listQuickTasks, listRecords, listResearchPapers,
  listTaskThreads, listTrash, resolveTrash, type ResearchRecord,
} from "../../api/client"
import type { ResearchPaper } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { ConfirmDialog } from "../ConfirmDialog"
import { labels, collectTasks, dateKey, priorities, weeklySummary, type PlanTask } from "./researchPlan"
import { QUICK_TASK_QUERY_KEY, TASK_QUERY_KEY } from "./taskQueryKeys"
import { parseDeadline } from "./utils"

const pages = ["globalSearch", "dailyFocus", "researchArchive", "ideaBook", "weeklyReport", "localTrash"] as const
export type PanelPage = (typeof pages)[number]
type RecordKind = ResearchRecord["kind"]
export interface PanelRequest {
  page: PanelPage
  query?: string
  paperID?: string
  source?: { id: string; title: string; reference: string; body: string }
}
interface Props {
  request: PanelRequest
  onClose: () => void
  onEntry: (id: string) => void
  onPaper: (paper: ResearchPaper, message?: string) => void
  onTask: (kind: PlanTask["kind"], id: string) => void
}

const recordKey = ["research-records"]
const binKey = ["research-trash"]

export default function ResearchPanel({ request, onClose, onEntry, onPaper, onTask }: Props) {
  const { locale, t } = useTranslation()
  const zh = locale === "zh-CN"
  const names = zh ? { source: "文献", idea: "灵感", version: "稿件版本", submission: "投稿节点", review: "审稿意见" }
    : { source: "Source", idea: "Idea", version: "Version", submission: "Submission", review: "Review" }
  const [page, setPage] = useState(request.page)
  const [paperID, setPaperID] = useState(request.paperID ?? "")
  const [kind, setKind] = useState<RecordKind>(request.source ? "source" : "idea")
  const [source, setSource] = useState(request.source)
  const [query, setQuery] = useState(request.query ?? "")
  const [term, setTerm] = useState(request.query?.trim() ?? "")
  const [status, setStatus] = useState("")
  const [confirm, setConfirm] = useState<{ message: string; act: () => void } | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [highlight, setHighlight] = useState("")
  const client = useQueryClient()
  const bin = page === "localTrash"
  const archive = page === "researchArchive"
  const ideas = page === "ideaBook"
  const searching = page === "globalSearch"
  const paperQueries = useQueries({ queries: (["research","submitted","published"] as const).map(k => ({
    queryKey: ["research", k], queryFn: ({ signal }: { signal: AbortSignal }) => listResearchPapers(k,signal), enabled: !bin,
  })) })
  const records = useQuery({ queryKey: recordKey, queryFn: ({ signal }) => listRecords(signal), enabled: !bin })
  const quick = useQuery({ queryKey: QUICK_TASK_QUERY_KEY, queryFn: ({ signal }) => listQuickTasks(signal), enabled: !bin })
  const threads = useQuery({ queryKey: TASK_QUERY_KEY, queryFn: ({ signal }) => listTaskThreads(signal), enabled: !bin })
  const trash = useQuery({ queryKey: binKey, queryFn: ({ signal }) => listTrash(signal), enabled: bin, gcTime: 0 })
  const entries = useQuery({
    queryKey: ["global-entries", term],
    queryFn: ({ signal }) => listEntries({ scope: { kind: "all", title: "All feeds" }, query: term, limit: 30 }, signal),
    enabled: searching && !!term, retry: false,
  })
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(query.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [query])
  const pending = bin ? [trash] : [...paperQueries, quick, threads, records]
  const loading = pending.some(q => q.isPending)
  const failed = pending.some(q => q.isError)
  const papers = paperQueries.flatMap(q => q.data?.items ?? [])
  const paper = papers.find(p => p.id === paperID) ?? (!paperID && archive && !source ? papers[0] : undefined)
  const all = records.data?.items ?? []
  const tasks = collectTasks(quick.data?.items ?? [],threads.data?.items ?? [])
  const linked = tasks.filter(task => task.paper === paper?.id)
  const related = all.filter(r => r.paper_id === paper?.id)
  const visible = (ideas ? all.filter(r => r.kind === "idea") : related)
    .sort((a,b) => Number(b.id === highlight) - Number(a.id === highlight))
  const now = new Date()
  const suggestions = priorities(tasks,papers,now)
  const summary = weeklySummary(tasks,papers,all,now,zh)
  const mutation = useMutation({
    mutationFn: async (change: () => Promise<unknown>) => { await change() },
    onMutate: () => setStatus(""),
    onSuccess: async () => {
      await Promise.all([recordKey, binKey, ["research"], QUICK_TASK_QUERY_KEY, TASK_QUERY_KEY, ["research-tags"]]
        .map(queryKey => client.invalidateQueries({ queryKey })))
      setStatus(zh ? "已保存" : "Saved")
    },
    onError: () => setStatus(bin ? (zh ? "操作失败，请检查连接。恢复时请先找回所属论文或任务。" : "Check your connection. Restore missing parents first.")
      : zh ? "操作失败，请检查连接和输入长度后重试。" : "Operation failed. Check connection and input length."),
  })
  const busy = mutation.isPending
  function changePage(next: PanelPage, id = "", record = "") {
    setPage(next)
    setPaperID(id)
    setHighlight(record)
    setStatus("")
    setSelected([])
    setSource(undefined)
    setKind("idea")
  }
  function addTask(title: string) {
    if (!paper || !title.trim()) return
    const date = parseDeadline(paper.deadline)
    mutation.mutate(() => createQuickTask({ title: title.trim(), paper_id: paper.id, due_date: date ? dateKey(date) : undefined }))
  }
  function taskButton(task: PlanTask) {
    return <button key={task.kind+task.id} className="rf-result" onClick={() => onTask(task.kind, task.id)}>
      <span>{task.done ? "✓ " : ""}{task.title}</span>
      <small>{task.due} {task.kind === "quick" ? zh ? "即时任务" : "Task" : zh ? "长任务" : "Project"} ↗</small>
    </button>
  }
  function taskAction(title: string) {
    const match = linked.find(task => !task.done && task.title.trim() === title.trim())
    return <button type="button" className="rf-link" key={title} disabled={busy}
      onClick={() => match ? onTask(match.kind, match.id) : addTask(title)}>
      {match ? "↗ " : "＋ "}{title}
    </button>
  }
  const matches = (...values: unknown[]) => values.join(" ").toLocaleLowerCase().includes(term.toLocaleLowerCase())
  const results = term ? [
    ...papers.filter(p => matches(p.title, ...p.authors, ...p.keywords, p.notes, p.next_action, p.research_area,
      p.status, p.journal, p.current_journal, p.target_journal, p.doi, p.manuscript_id, p.abstract, ...p.history.map(h => h.journal)))
      .map(p => <button key={"p"+p.id} className="rf-result" onClick={() => onPaper(p)}><span>{p.title}</span><small>{zh ? "论文" : "Paper"} ↗</small></button>),
    ...tasks.filter(task => matches(task.title,task.notes)).map(taskButton),
    ...all.filter(r => matches(r.title,r.body,r.reference)).map(r =>
      <button key={"r"+r.id} className="rf-result" onClick={() => changePage(r.paper_id ? "researchArchive" : "ideaBook",r.paper_id,r.id)}>
        <span>{r.title}</span><small>{names[r.kind]} ↗</small>
      </button>),
    ...(entries.data?.items ?? []).map(e => <button key={"e"+e.id} className="rf-result" onClick={() => onEntry(e.id)}>
      <span>{e.title}</span><small>{zh ? "文章" : "Article"} ↗</small>
    </button>),
  ] : []
  const blank = <p>{zh ? "暂无记录" : "No records yet"}</p>
  const excerpts = related.filter(r => selected.includes(r.id))
  function prepareAI(key: string) {
    if (!paper) return
    const draft = [t(key), ...excerpts.map(r => [r.title, r.body].join("\n"))].join("\n\n")
    if (draft.length > 4000) return setStatus(zh ? "所选摘录超过 4000 字，请减少选择。" : "Select fewer excerpts (4,000 character limit).")
    onPaper(paper,draft)
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className="dialog-content rf-panel" aria-describedby={undefined}>
        <div className="rf-top">
          <Dialog.Title>{source ? t("linkPaper") : t(page)}</Dialog.Title>
          <Dialog.Close disabled={busy} className="icon-button" aria-label={t("close")}><X /></Dialog.Close>
        </div>
        {!source && <nav className="rf-tools">
          {pages.map(p => <button key={p} disabled={busy} aria-current={p === page ? "page" : undefined}
            onClick={() => changePage(p, paperID)}>{t(p)}</button>)}
        </nav>}
        {status && <div className="rf-status" role="status">{status}</div>}
        <div className="rf-scroll" key={page}>
          {failed ? <button className="rf-link" onClick={() => pending.forEach(q => void q.refetch())}>
            {zh ? "加载失败，点此重试" : "Load failed. Retry"}
          </button> : loading ? <p>{t("loading")}</p> : <>
            {searching && <>
              <input type="search" autoFocus aria-label={t(page)} value={query} onChange={e => setQuery(e.target.value)}
                placeholder={zh ? "搜索论文、期刊、任务、档案和阅读器文章" : "Search papers, journals, tasks, records and articles"} />
              {term && query.trim() === term && <>{results}
                {entries.isFetching ? <p>{t("loading")}</p> : entries.isError ? <p role="alert">{zh ? "阅读器搜索暂不可用" : "Article search unavailable"}</p> : !results.length && blank}
                {entries.data?.next_cursor && <p>{zh ? "文章仅显示前 30 条，请细化关键词。" : "First 30 articles shown. Refine your search."}</p>}
              </>}
            </>}
            {page === "dailyFocus" && <>
              <p>{dateKey(now)} · {zh ? "优先列出逾期和近期截止事项，最多三项。" : "Up to three priorities, overdue and due soon first."}</p>
              {suggestions.map(({ task, paper: p, title, due },i) =>
                <button className="rf-result" key={task?.id ?? p?.id} onClick={() => task ? onTask(task.kind,task.id) : p && onPaper(p)}>
                  <span><b>0{i+1} · </b>{title}{p && <small>{p.next_action || (zh ? "补充下一步" : "Define next step")}</small>}</span>
                  <small>{due && due < dateKey(now) ? zh ? "已逾期 " : "Overdue " : ""}{due} ↗</small>
                </button>)}
              {!suggestions.length && blank}
            </>}
            {(archive || ideas) && <>
              <select aria-label={t("linkPaper")} value={paper?.id ?? ""} disabled={busy}
                onChange={e => {setPaperID(e.target.value); setSelected([]); setStatus(""); setHighlight("")}}>
                {(!archive || !paper) && <option value="">{ideas ? zh ? "独立灵感，不关联论文" : "Standalone idea" : zh ? "请选择论文" : "Select a paper"}</option>}
                {papers.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
              {archive && !papers.length && <p>{zh ? "请先在工作台新建一篇论文。" : "Create a paper in the workbench first."}</p>}
              {archive && paper && !source && <>
                <div className="rf-line"><strong>{[paper.current_journal || paper.target_journal || paper.journal, paper.manuscript_id, paper.deadline].filter(Boolean).join(" · ")}</strong>
                  <button className="rf-link" onClick={() => onPaper(paper)}>{zh ? "打开论文" : "Open paper"} ↗</button>
                </div>
                {paper.history.map((h,i) => <p key={i}>{[h.date,h.journal,h.status].filter(Boolean).join(" · ")}</p>)}
                <h3>{zh ? "下一步与关联任务" : "Next action and linked tasks"}</h3>
                {paper.next_action.trim() && taskAction(paper.next_action)}
                {linked.map(taskButton)}
                {!linked.length && !paper.next_action.trim() && blank}
              </>}
              {(ideas || paper || source) && <form key={source?.id || "new"} className="rf-compose" onSubmit={e => {
                e.preventDefault()
                if (busy || (!paper && !ideas)) return
                const form = e.currentTarget
                const fields = new FormData(form)
                const field = (name: string) => {
                  const value = fields.get(name)
                  return typeof value === "string" ? value : ""
                }
                mutation.mutate(() => addRecord({
                  kind: ideas ? "idea" : kind, paper_id: paper?.id ?? "", title: field("title").trim(),
                  body: field("body"), reference: field("reference"), entry_id: source?.id ?? "",
                }), { onSuccess: () => { form.reset(); setSource(undefined); setHighlight(""); setKind("idea") } })
              }}>
                <div className="rf-line">
                  {archive && !source && <select aria-label={zh ? "记录类型" : "Record type"} value={kind} onChange={e => setKind(e.target.value as RecordKind)}>
                    {Object.entries(names).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
                  </select>}
                  <input name="title" required maxLength={500} defaultValue={source?.title} aria-label={zh ? "记录标题" : "Record title"}
                    placeholder={kind === "version" ? zh ? "如 v2 · 补充稳健性检验" : "v2 · robustness checks" : zh ? "记录标题" : "Record title"}/>
                </div>
                {archive && <input name="reference" defaultValue={source?.reference}
                  aria-label={zh ? "资料索引" : "Reference"} placeholder={kind === "version" ? zh ? "文件名或路径，仅记录索引，不复制文件" : "File reference only, no file copy" : zh ? "DOI、链接或稿件编号（可选）" : "DOI, link or manuscript ID (optional)"} />}
                <textarea name="body" defaultValue={source?.body} aria-label={zh ? "记录正文" : "Details"}
                  placeholder={kind === "review" ? zh ? "每行一条修改意见，保存后可逐条转为任务" : "One revision per line to create tasks" : zh ? "批注、研究想法或变更说明" : "Notes, ideas or changes"} />
                <button type="submit" className="button button--primary" disabled={busy || (!ideas && !paper)}>{source ? t("linkPaper") : zh ? "保存记录" : "Save record"}</button>
              </form>}
              {!source && <>
                {archive && paper && <div className="rf-ai">
                  <p>{zh ? "勾选下方记录可生成 AI 提问草稿，核对后手动发送。" : "Select records to draft a prompt. Review before sending."}</p>
                  <div className="rf-tools">
                    {["compareEvidence","contribution","reviewer"].map(key => <button key={key} disabled={key === "compareEvidence" && selected.length < 2}
                      onClick={() => prepareAI(key+"Prompt")}>{t(key)}</button>)}
                  </div>
                </div>}
                {visible.map(r => <article key={r.id} className="rf-entry">
                  <div className="rf-line">
                    <label>{archive && <input type="checkbox" checked={selected.includes(r.id)} onChange={e => setSelected(e.target.checked ? [...selected,r.id] : selected.filter(id => id !== r.id))} />} {names[r.kind]} · {r.title}</label>
                    <small>{dateKey(new Date(r.created_at))}</small>
                  </div>
                  {r.reference && <p>{r.reference}</p>}
                  {r.body && <div className="rf-notes">{r.body}</div>}
                  {r.kind === "review" && r.body && <div className="rf-revisions">
                    <p>{zh ? "＋ 新建返修任务　↗ 查看已有任务" : "＋ Create revision task　↗ View existing task"}</p>
                    {[...new Set(r.body.split("\n").map(line => line.trim()).filter(Boolean))].map(taskAction)}
                  </div>}
                  <div className="rf-tools">
                    {r.entry_id && <button onClick={() => onEntry(r.entry_id)}>{zh ? "返回原文" : "Read source"} ↗</button>}
                    {ideas && r.paper_id && <button onClick={() => changePage("researchArchive",r.paper_id,r.id)}>{papers.find(p => p.id === r.paper_id)?.title} ↗</button>}
                    <button disabled={busy} onClick={() => setConfirm({ message: (zh ? "移入回收站？ " : "Move to trash? ")+r.title, act: () => mutation.mutate(() => deleteRecord(r.id)) })}>{t("delete")}</button>
                  </div>
                </article>)}
                {!visible.length && blank}
              </>}
            </>}
            {bin && <>
              <p>{zh ? "仅保留在本机。整库恢复或云端拉取替换资料库时会清空回收站。" : "Local only. Restoring a library or replacing it from the cloud clears trash."}</p>
              {trash.data?.items.map(item => <div className="rf-entry" key={item.id}>
                <strong>{item.title}</strong>
                <p>{zh ? labels[item.kind] : item.kind.replaceAll("_"," ")} · {new Date(item.deleted_at).toLocaleString(locale)}</p>
                <div className="rf-tools">
                  <button disabled={busy} onClick={() => mutation.mutate(() => resolveTrash(item.id,true))}>{zh ? "恢复" : "Restore"}</button>
                  <button disabled={busy} onClick={() => setConfirm({ message: (zh ? "永久删除，无法撤销。 " : "Permanently delete? ")+item.title, act: () => mutation.mutate(() => resolveTrash(item.id,false)) })}>{zh ? "永久删除" : "Delete permanently"}</button>
                </div>
              </div>)}
              {!trash.data?.items.length && blank}
            </>}
            {page === "weeklyReport" && <>
              <button className="rf-link" onClick={() => {
                void Promise.resolve().then(() => navigator.clipboard.writeText(summary)).then(
                  () => setStatus(zh ? "已复制" : "Copied"),
                  () => setStatus(zh ? "请选中周报文字手动复制。" : "Select the report text and copy manually."),
                )
              }}>{zh ? "复制周报" : "Copy report"}</button>
              <div className="rf-notes">{summary}</div>
            </>}
          </>}
        </div>
        <ConfirmDialog open={!!confirm} message={confirm?.message ?? ""} onConfirm={() => {confirm?.act(); setConfirm(null)}} onOpenChange={open => {if (!open) setConfirm(null)}} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
