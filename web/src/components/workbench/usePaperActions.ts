import { paperKinds } from "./useWorkbenchData"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"

import {
  createQuickTask,
  createResearchPaper,
  createResearchTag,
  deleteResearchPaper,
  fetchResearchCitation,
  moveResearchPaper,
  putPreference,
  reorderResearchPapers,
  updateResearchPaper,
} from "../../api/client"
import type {
  ListResponse,
  QuickTask,
  ResearchKind,
  ResearchPaper,
  ResearchPaperPatch,
  ResearchTag,
} from "../../api/types"
import { useTranslation } from "../../lib/i18n"
import { isEnglishPaper, normalizeDoi } from "../../lib/research"
import { toast } from "../../store/toast"
import { QUICK_TASK_QUERY_KEY } from "./taskQueryKeys"
import { formatDeadline, parseDeadline } from "./utils"

interface Options {
  online: boolean
  papers: ResearchPaper[]
  published: ResearchPaper[]
  quickTasks: QuickTask[]
  crossrefEmail: string
  openTaskFromCalendar: (kind: "quick" | "assignment", taskID: string) => void
}

export function usePaperActions({
  online,
  papers,
  published,
  quickTasks,
  crossrefEmail,
  openTaskFromCalendar,
}: Options) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null)
  const [citationProgress, setCitationProgress] = useState<{ done: number; total: number } | null>(
    null,
  )
  const [pendingNextActionPaperIDs, setPendingNextActionPaperIDs] = useState<Set<string>>(
    () => new Set(),
  )
  // Only quick tasks created from a next action drive the "已加入任务" state;
  // a long-task link is a different relationship and must not block this button.
  const paperIndex = useMemo(() => new Map(papers.map((paper) => [paper.id, paper])), [papers])
  const linkedTasks = useMemo(() => {
    const matches = new Map<string, string>()
    for (const task of quickTasks) {
      if (
        task.paper_id &&
        !task.completed &&
        task.title.trim() === paperIndex.get(task.paper_id)?.next_action.trim()
      ) {
        matches.set(task.paper_id, task.id)
      }
    }
    return matches
  }, [paperIndex, quickTasks])
  const linkedPaperIDs = useMemo(() => new Set(linkedTasks.keys()), [linkedTasks])

  const invalidate = (kind: ResearchKind) =>
    queryClient.invalidateQueries({ queryKey: ["research", kind] })
  const invalidateAll = () => queryClient.invalidateQueries({ queryKey: ["research"] })

  // 乐观更新：先改本地缓存即时反馈，失败回滚并 toast。
  // 所有快照/恢复都走 ["research", kind] 缓存，与 useQueries 的 queryKey 一致。
  type PaperList = ListResponse<ResearchPaper>
  const snapshotKind = async (kind: ResearchKind) => {
    await queryClient.cancelQueries({ queryKey: ["research", kind] })
    return queryClient.getQueryData<PaperList>(["research", kind])
  }
  const snapshotAll = async () => {
    await queryClient.cancelQueries({ queryKey: ["research"] })
    const snap = new Map<ResearchKind, PaperList | undefined>()
    for (const kind of paperKinds)
      snap.set(kind, queryClient.getQueryData<PaperList>(["research", kind]))
    return snap
  }
  const restoreKind = (kind: ResearchKind, prev: PaperList | undefined) =>
    queryClient.setQueryData(["research", kind], prev)
  const restoreAll = (snap: Map<ResearchKind, PaperList | undefined>) => {
    for (const [kind, prev] of snap) queryClient.setQueryData(["research", kind], prev)
  }

  // The workbench has no offline outbox: writes must reach the server
  // immediately, so guard mutating entry points and tell the user why an
  // action did nothing while the browser is offline.
  const requireOnline = (): boolean => {
    if (online) return true
    toast(t("workbenchOfflineHint"))
    return false
  }

  const createMutation = useMutation({
    mutationFn: (kind: ResearchKind) => createResearchPaper({ kind }),
    onSuccess: (_paper, kind) => void invalidate(kind),
    onError: () => toast(t("createPaperFailed")),
  })
  // A paper belongs to one bucket. Avoid rebuilding every cached row
  // of the other two buckets for updates and deletes.
  async function editCachedPaper(id: string, change: ResearchPaperPatch | "delete") {
    const kind = paperIndex.get(id)?.kind
    if (!kind) return
    const prev = await snapshotKind(kind)
    if (!prev) return
    const index = prev.items.findIndex((paper) => paper.id === id)
    if (index < 0) return
    const items = prev.items.slice()
    if (change === "delete") items.splice(index, 1)
    else items[index] = { ...items[index]!, ...change }
    queryClient.setQueryData<PaperList>(["research", kind], { ...prev, items })
    return { kind, prev }
  }
  const updateMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: ResearchPaperPatch }) =>
      updateResearchPaper(id, patch),
    onMutate: ({ id, patch }) => editCachedPaper(id, patch),
    onError: (_error, _vars, context) => {
      if (context) restoreKind(context.kind, context.prev)
      toast(t("updatePaperFailed"))
    },
    onSuccess: (paper) => void invalidate(paper.kind),
  })
  const deleteMutation = useMutation({
    mutationFn: deleteResearchPaper,
    onMutate: (id) => editCachedPaper(id, "delete"),
    onError: (_error, _vars, context) => {
      if (context) restoreKind(context.kind, context.prev)
      toast(t("deletePaperFailed"))
    },
    onSuccess: () => void invalidateAll(),
  })
  const reorderMutation = useMutation({
    mutationFn: ({ kind, ids }: { kind: ResearchKind; ids: string[] }) =>
      reorderResearchPapers(kind, ids),
    onMutate: async ({ kind, ids }) => {
      const prev = await snapshotKind(kind)
      if (prev) {
        const remaining = new Map(prev.items.map((row) => [row.id, row]))
        const items: ResearchPaper[] = []
        for (const id of ids) {
          const row = remaining.get(id)
          if (row) {
            items.push(row)
            remaining.delete(id)
          }
        }
        // Unmentioned rows retain the server's previous order.
        queryClient.setQueryData<PaperList>(["research", kind], {
          ...prev,
          items: [...items, ...remaining.values()],
        })
      }
      return { prev }
    },
    onError: (_error, vars, context) => {
      if (context) restoreKind(vars.kind, context.prev)
      toast(t("reorderFailed"))
    },
    onSuccess: (_result, { kind }) => void invalidate(kind),
  })
  const moveMutation = useMutation({
    mutationFn: ({ id, target }: { id: string; target: ResearchKind }) =>
      moveResearchPaper(id, target),
    onMutate: async ({ id, target }) => {
      const prev = await snapshotAll()
      let moving: ResearchPaper | null = null
      for (const [kind, list] of prev) {
        if (!list) continue
        const found = list.items.find((p) => p.id === id)
        if (found) {
          moving = found
          queryClient.setQueryData<PaperList>(["research", kind], {
            ...list,
            items: list.items.filter((p) => p.id !== id),
          })
        }
      }
      if (moving) {
        const moved: ResearchPaper = { ...moving, kind: target }
        queryClient.setQueryData<PaperList>(["research", target], (old) =>
          old ? { ...old, items: [...old.items, moved] } : old,
        )
      }
      return { prev }
    },
    onError: (_error, _vars, context) => {
      if (context) restoreAll(context.prev)
      toast(t("moveFailed"))
    },
    onSuccess: () => void invalidateAll(),
  })
  const citationMutation = useMutation({
    mutationFn: (id: string) => fetchResearchCitation(id),
    onSuccess: (paper) => {
      void invalidate(paper.kind)
      toast(t("citationUpdated"))
    },
    onError: () => toast(t("citationFetchFailed")),
  })
  const emailMutation = useMutation({
    mutationFn: (email: string) => putPreference("crossref_email", email),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["preferences"] }),
    onError: () => toast(t("emailSaveFailed")),
  })
  // 新建标签：成功后刷新调色板；调用方（在研页的标签格）拿到新标签立即指派。
  // 失败（409 重名 / 400 空名或超长）在这里统一 toast，页面只保留输入现场。
  const createTagMutation = useMutation({
    mutationFn: (name: string) => createResearchTag(name),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["research-tags"] }),
    onError: () => toast(t("tagCreateFailed")),
  })
  const addNextActionTaskMutation = useMutation({
    mutationFn: (paper: ResearchPaper) => {
      const today = formatDeadline(new Date())
      const deadline = parseDeadline(paper.deadline)
      const due = deadline ? formatDeadline(deadline) : ""
      // A deadline already in the past cannot be the end of a window that
      // starts today; keep it as a one-day overdue marker instead.
      const start = due && due < today ? "" : today
      return createQuickTask({
        title: paper.next_action.trim(),
        paper_id: paper.id,
        start_date: start,
        due_date: due,
      })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: QUICK_TASK_QUERY_KEY })
      toast(t("nextActionTaskAdded"))
    },
    onError: () => toast(t("nextActionTaskFailed")),
    // Hook-level callbacks run for every in-flight paper, including earlier
    // clicks whose observer has since switched to another mutation.
    onSettled: (_result, _error, paper) => {
      setPendingNextActionPaperIDs((current) => {
        const next = new Set(current)
        next.delete(paper.id)
        return next
      })
    },
  })

  const requestConfirm = (message: string, action: () => void) => setConfirm({ message, action })

  const create = (kind: ResearchKind) => {
    if (!requireOnline()) return
    createMutation.mutate(kind)
  }
  const update = (id: string, patch: ResearchPaperPatch) => {
    if (!requireOnline()) return
    updateMutation.mutate({ id, patch })
  }
  const remove = (id: string) => {
    if (!requireOnline()) return
    requestConfirm(t("deletePaperConfirm"), () => deleteMutation.mutate(id))
  }
  const reorder = (kind: ResearchKind, ids: string[]) => {
    if (!requireOnline()) return
    reorderMutation.mutate({ kind, ids })
  }
  const move = (id: string, target: ResearchKind) => {
    if (!requireOnline()) return
    const message =
      target === "submitted"
        ? t("flowToSubmittedConfirm")
        : target === "published"
          ? t("flowToPublishedConfirm")
          : t("flowToResearchConfirm")
    requestConfirm(message, () => moveMutation.mutate({ id, target }))
  }
  const fetchCitation = (id: string) => {
    if (!requireOnline()) return
    citationMutation.mutate(id)
  }
  const addNextActionTask = (paper: ResearchPaper) => {
    const existing = linkedTasks.get(paper.id)
    if (existing) return openTaskFromCalendar("quick", existing)
    if (!requireOnline() || !paper.next_action.trim()) return
    if (pendingNextActionPaperIDs.has(paper.id)) return
    setPendingNextActionPaperIDs((current) => new Set(current).add(paper.id))
    addNextActionTaskMutation.mutate(paper)
  }
  const creating = createMutation.isPending
  const fetchAllCitations = async () => {
    if (!requireOnline()) return
    if (!crossrefEmail) {
      toast(t("citationNoEmail"))
      return
    }
    const eligible = published.filter((p) => isEnglishPaper(p) && normalizeDoi(p.doi))
    if (eligible.length === 0) {
      toast(t("citationsBatchNoneEligible"))
      return
    }
    setCitationProgress({ done: 0, total: eligible.length })
    let ok = 0
    let failed = 0
    // Sequential on purpose: Crossref is rate-limited and the polite pool
    // expects modest concurrency.
    for (const paper of eligible) {
      try {
        await fetchResearchCitation(paper.id)
        ok += 1
      } catch {
        failed += 1
      }
      setCitationProgress({ done: ok + failed, total: eligible.length })
    }
    setCitationProgress(null)
    void invalidate("published")
    const message =
      failed > 0
        ? `${ok} ${t("citationsBatchUpdated")} · ${failed} ${t("citationsBatchFailed")}`
        : `${ok} ${t("citationsBatchUpdated")}`
    toast(message)
  }
  const saveEmail = (email: string) => {
    if (!requireOnline()) return
    emailMutation.mutate(email)
  }
  // Resolved value contract for ResearchPage: the created tag on success, null
  // on any failure (offline guard, 400/409 from the server) — the toast above
  // already told the user why.
  const createTag = async (name: string): Promise<ResearchTag | null> => {
    if (!requireOnline()) return null
    try {
      return await createTagMutation.mutateAsync(name)
    } catch {
      return null
    }
  }

  const page = (kind: ResearchKind) => ({
    offline: !online,
    creating,
    onCreate: () => create(kind),
    onUpdate: update,
    onDelete: remove,
    onReorder: (ids: string[]) => reorder(kind, ids),
  })
  return {
    page,
    move,
    createTag,
    nextActions: {
      linkedPaperIDs,
      addingTaskPaperIDs: pendingNextActionPaperIDs,
      onAddNextActionTask: addNextActionTask,
    },
    citations: {
      crossrefEmail,
      citationPendingID: citationMutation.isPending ? (citationMutation.variables ?? null) : null,
      onFetchCitation: fetchCitation,
      onFetchAllCitations: () => void fetchAllCitations(),
      batchCitationPending: citationProgress !== null,
      batchCitationProgress: citationProgress,
      onCrossrefEmailChange: saveEmail,
    },
    confirmation: {
      open: confirm !== null,
      message: confirm?.message ?? "",
      onOpenChange: (open: boolean) => {
        if (!open) setConfirm(null)
      },
      onConfirm: () => {
        setConfirm(null)
        confirm?.action()
      },
    },
  }
}
