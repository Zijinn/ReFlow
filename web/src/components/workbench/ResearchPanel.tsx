import { Records, Empty, TaskResult } from "./ResearchRecords"
import { recordNames, type RecordKind } from "./researchPlan"
import { useWorkbenchData } from "./useWorkbenchData"
import * as Dialog from "@radix-ui/react-dialog"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState, useMemo } from "react"
import { X } from "@phosphor-icons/react"

import { listEntries, listRecords, listTrash, resolveTrash } from "../../api/client"
import type { ResearchPaper } from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { ConfirmDialog } from "../ConfirmDialog"
import {
  labels,
  collectTasks,
  dateKey,
  priorities,
  weeklySummary,
  type PlanTask,
} from "./researchPlan"
import { QUICK_TASK_QUERY_KEY, TASK_QUERY_KEY } from "./taskQueryKeys"

const pages = [
  "globalSearch",
  "dailyFocus",
  "researchArchive",
  "ideaBook",
  "weeklyReport",
  "localTrash",
] as const
export type PanelPage = (typeof pages)[number]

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

type ChangePage = (page: PanelPage, id?: string, highlight?: string) => void
export type Navigation = Pick<Props, "onPaper" | "onTask" | "onEntry"> & { changePage: ChangePage }
type Confirmation = { message: string; act: () => void }
export type Prompt = (confirmation: Confirmation) => void

function usePanelData(bin: boolean) {
  const {
    queries: paperQueries,
    papers,
    quick,
    threads,
    quickTasks,
    taskThreads,
  } = useWorkbenchData(!bin)
  const records = useQuery({
    queryKey: recordKey,
    queryFn: ({ signal }) => listRecords(signal),
    enabled: !bin,
  })
  const trash = useQuery({
    queryKey: binKey,
    queryFn: ({ signal }) => listTrash(signal),
    enabled: bin,
    gcTime: 0,
  })
  const pending = bin ? [trash] : [...paperQueries, quick, threads, records]
  const loading = pending.some((q) => q.isPending)
  const failed = pending.some((q) => q.isError)
  const all = records.data?.items ?? []
  const tasks = useMemo(
    () => (bin ? [] : collectTasks(quickTasks, taskThreads)),
    [bin, quickTasks, taskThreads],
  )
  return { loading, failed, pending, papers, all, tasks, trash }
}
export type PanelData = ReturnType<typeof usePanelData>

function usePanelMutation(bin: boolean, setStatus: (v: string) => void) {
  const { locale } = useTranslation()
  const zh = locale === "zh-CN"
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (change: () => Promise<unknown>) => {
      await change()
    },
    onMutate: () => setStatus(""),
    onSuccess: async () => {
      await Promise.all(
        [
          recordKey,
          binKey,
          ["research"],
          QUICK_TASK_QUERY_KEY,
          TASK_QUERY_KEY,
          ["research-tags"],
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      )
      setStatus(zh ? "已保存" : "Saved")
    },
    onError: () =>
      setStatus(
        bin
          ? zh
            ? "操作失败，请检查连接。恢复时请先找回所属论文或任务。"
            : "Check your connection. Restore missing parents first."
          : zh
            ? "操作失败，请检查连接和输入长度后重试。"
            : "Operation failed. Check connection and input length.",
      ),
  })
}
export type Mutation = ReturnType<typeof usePanelMutation>

export default function ResearchPanel({ request, onClose, onEntry, onPaper, onTask }: Props) {
  const { locale, t } = useTranslation()
  const zh = locale === "zh-CN"
  const [page, setPage] = useState(request.page)
  const [paperID, setPaperID] = useState(request.paperID ?? "")
  const [kind, setKind] = useState<RecordKind>(request.source ? "source" : "idea")
  const [source, setSource] = useState(request.source)
  const [query, setQuery] = useState(request.query ?? "")
  const [term, setTerm] = useState(request.query?.trim() ?? "")
  const [status, setStatus] = useState("")
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [highlight, setHighlight] = useState("")
  const bin = page === "localTrash"
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(query.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [query])

  const data = usePanelData(bin)
  const { pending, loading, failed } = data
  const mutation = usePanelMutation(bin, setStatus)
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

  const navigation = { onEntry, onTask, onPaper, changePage }
  function renderPage() {
    if (failed)
      return (
        <button className="rf-link" onClick={() => pending.forEach((q) => void q.refetch())}>
          {zh ? "加载失败，点此重试" : "Load failed. Retry"}
        </button>
      )
    if (loading) return <p>{t("loading")}</p>
    switch (page) {
      case "globalSearch":
        return (
          <PanelSearch {...navigation} data={data} query={query} term={term} setQuery={setQuery} />
        )
      case "dailyFocus":
        return <Focus tasks={data.tasks} papers={data.papers} onPaper={onPaper} onTask={onTask} />
      case "weeklyReport":
        return <Weekly data={data} setStatus={setStatus} />
      case "localTrash":
        return (
          <Trash items={data.trash.data?.items ?? []} mutation={mutation} setConfirm={setConfirm} />
        )
      case "researchArchive":
      case "ideaBook":
        return (
          <Records
            {...navigation}
            data={data}
            ideas={page === "ideaBook"}
            mutation={mutation}
            paperID={paperID}
            source={source}
            highlight={highlight}
            kind={kind}
            setKind={setKind}
            setStatus={setStatus}
            setConfirm={setConfirm}
            selected={selected}
            setSelected={setSelected}
            choosePaper={(id) => {
              setPaperID(id)
              setSelected([])
              setStatus("")
              setHighlight("")
            }}
            onSaved={() => {
              setSource(undefined)
              setHighlight("")
              setKind("idea")
            }}
          />
        )
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content rf-panel" aria-describedby={undefined}>
          <div className="rf-top">
            <Dialog.Title>{source ? t("linkPaper") : t(page)}</Dialog.Title>
            <Dialog.Close disabled={busy} className="icon-button" aria-label={t("close")}>
              <X />
            </Dialog.Close>
          </div>
          {!source && (
            <nav className="rf-tools">
              {pages.map((p) => (
                <button
                  key={p}
                  disabled={busy}
                  aria-current={p === page ? "page" : undefined}
                  onClick={() => changePage(p, paperID)}
                >
                  {t(p)}
                </button>
              ))}
            </nav>
          )}
          {status && (
            <div className="rf-status" role="status">
              {status}
            </div>
          )}
          <div className="rf-scroll" key={page}>
            {renderPage()}
          </div>
          <ConfirmDialog
            open={!!confirm}
            message={confirm?.message ?? ""}
            onConfirm={() => {
              confirm?.act()
              setConfirm(null)
            }}
            onOpenChange={(open) => {
              if (!open) setConfirm(null)
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PanelSearch({
  data,
  onPaper,
  onTask,
  onEntry,
  changePage,
  query,
  term,
  setQuery,
}: Navigation & {
  data: PanelData
  query: string
  term: string
  setQuery: (v: string) => void
}) {
  const { locale, t } = useTranslation()
  const zh = locale === "zh-CN"
  const names = recordNames(zh)
  const { papers, all, tasks } = data
  const entries = useQuery({
    queryKey: ["global-entries", term],
    queryFn: ({ signal }) =>
      listEntries({ scope: { kind: "all", title: "All feeds" }, query: term, limit: 30 }, signal),
    enabled: !!term,
    retry: false,
  })

  const normalized = term.toLocaleLowerCase()
  const matches = (...fields: unknown[]) =>
    fields.join(" ").toLocaleLowerCase().includes(normalized)
  const results = term
    ? [
        ...papers
          .filter((p) =>
            matches(
              p.title,
              ...p.authors,
              ...p.keywords,
              p.notes,
              p.next_action,
              p.research_area,
              p.status,
              p.journal,
              p.current_journal,
              p.target_journal,
              p.doi,
              p.manuscript_id,
              p.abstract,
              ...p.history.map((h) => h.journal),
            ),
          )
          .map((p) => (
            <button key={"p" + p.id} className="rf-result" onClick={() => onPaper(p)}>
              <span>{p.title}</span>
              <small>{zh ? "论文" : "Paper"} ↗</small>
            </button>
          )),
        ...tasks
          .filter((task) => matches(task.title, task.notes))
          .map((task) => <TaskResult key={task.kind + task.id} task={task} onTask={onTask} />),
        ...all
          .filter((r) => matches(r.title, r.body, r.reference))
          .map((r) => (
            <button
              key={"r" + r.id}
              className="rf-result"
              onClick={() =>
                changePage(r.paper_id ? "researchArchive" : "ideaBook", r.paper_id, r.id)
              }
            >
              <span>{r.title}</span>
              <small>{names[r.kind]} ↗</small>
            </button>
          )),
        ...(entries.data?.items ?? []).map((e) => (
          <button key={"e" + e.id} className="rf-result" onClick={() => onEntry(e.id)}>
            <span>{e.title}</span>
            <small>{zh ? "文章" : "Article"} ↗</small>
          </button>
        )),
      ]
    : []

  return (
    <>
      <input
        type="search"
        autoFocus
        aria-label={t("globalSearch")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={
          zh
            ? "搜索论文、期刊、任务、档案和阅读器文章"
            : "Search papers, journals, tasks, records and articles"
        }
      />
      {term && query.trim() === term && (
        <>
          {results}
          {entries.isFetching ? (
            <p>{t("loading")}</p>
          ) : entries.isError ? (
            <p role="alert">{zh ? "阅读器搜索暂不可用" : "Article search unavailable"}</p>
          ) : (
            !results.length && <Empty />
          )}
          {entries.data?.next_cursor && (
            <p>
              {zh
                ? "文章仅显示前 30 条，请细化关键词。"
                : "First 30 articles shown. Refine your search."}
            </p>
          )}
        </>
      )}
    </>
  )
}

function Focus({
  tasks,
  papers,
  onTask,
  onPaper,
}: Pick<PanelData, "tasks" | "papers"> & Pick<Props, "onTask" | "onPaper">) {
  const { locale } = useTranslation()
  const zh = locale === "zh-CN"
  const now = new Date()
  const suggestions = priorities(tasks, papers, now)

  return (
    <>
      <p>
        {dateKey(now)} ·{" "}
        {zh
          ? "优先列出逾期和近期截止事项，最多三项。"
          : "Up to three priorities, overdue and due soon first."}
      </p>
      {suggestions.map(({ task, paper: p, title, due }, i) => (
        <button
          className="rf-result"
          key={task?.id ?? p?.id}
          onClick={() => (task ? onTask(task.kind, task.id) : p && onPaper(p))}
        >
          <span>
            <b>0{i + 1} · </b>
            {title}
            {p && <small>{p.next_action || (zh ? "补充下一步" : "Define next step")}</small>}
          </span>
          <small>
            {due && due < dateKey(now) ? (zh ? "已逾期 " : "Overdue ") : ""}
            {due} ↗
          </small>
        </button>
      ))}
      {!suggestions.length && <Empty />}
    </>
  )
}

function Weekly({ data, setStatus }: { data: PanelData; setStatus: (value: string) => void }) {
  const { locale } = useTranslation()
  const zh = locale === "zh-CN"
  const summary = weeklySummary(data.tasks, data.papers, data.all, new Date(), zh)
  return (
    <>
      <button
        className="rf-link"
        onClick={() => {
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(summary))
            .then(
              () => setStatus(zh ? "已复制" : "Copied"),
              () =>
                setStatus(
                  zh ? "请选中周报文字手动复制。" : "Select the report text and copy manually.",
                ),
            )
        }}
      >
        {zh ? "复制周报" : "Copy report"}
      </button>
      <div className="rf-notes">{summary}</div>
    </>
  )
}

function Trash({
  items,
  mutation,
  setConfirm,
}: {
  items: Awaited<ReturnType<typeof listTrash>>["items"]
  mutation: Mutation
  setConfirm: Prompt
}) {
  const { locale } = useTranslation()
  const zh = locale === "zh-CN"
  const busy = mutation.isPending
  return (
    <>
      <p>
        {zh
          ? "仅保留在本机。整库恢复或云端拉取替换资料库时会清空回收站。"
          : "Local only. Restoring a library or replacing it from the cloud clears trash."}
      </p>
      {items.map((item) => (
        <div className="rf-entry" key={item.id}>
          <strong>{item.title}</strong>
          <p>
            {zh ? labels[item.kind] : item.kind.replaceAll("_", " ")} ·{" "}
            {new Date(item.deleted_at).toLocaleString(locale)}
          </p>
          <div className="rf-tools">
            <button
              disabled={busy}
              onClick={() => mutation.mutate(() => resolveTrash(item.id, true))}
            >
              {zh ? "恢复" : "Restore"}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                setConfirm({
                  message: (zh ? "永久删除，无法撤销。 " : "Permanently delete? ") + item.title,
                  act: () => mutation.mutate(() => resolveTrash(item.id, false)),
                })
              }
            >
              {zh ? "永久删除" : "Delete permanently"}
            </button>
          </div>
        </div>
      ))}
      {!items.length && <Empty />}
    </>
  )
}
