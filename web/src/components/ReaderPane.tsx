import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  BookmarkSimple,
  Books,
  CheckCircle,
  CircleNotch,
  WarningCircle,
} from "@phosphor-icons/react"
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react"

import type { AIProfile, Entry, EntryDetail, EntryState, Tag } from "../api/types"
import { getEntryZoteroStatus, getZoteroStatus, saveEntryToZotero } from "../api/client"
import { sanitizeArticleHTML } from "../lib/articleHtml"
import { useTranslation } from "../lib/i18n"
import { useReaderStore } from "../store/reader"

import { useArticleAI } from "./reader/useArticleAI"
import { useArticleAnnotations } from "./reader/useArticleAnnotations"
import { AnnotationTools } from "./reader/AnnotationTools"
import { ArticleContent } from "./reader/ArticleContent"
import { ReaderInspector } from "./reader/ReaderInspector"
import { ReaderToolbar } from "./reader/ReaderToolbar"

export interface ReaderPaneProps {
  summary: Entry | null
  detail?: EntryDetail
  isLoading: boolean
  error: Error | null
  mutationPending: boolean
  readabilityPending: boolean
  aiProfiles: AIProfile[]
  tags: Tag[]
  feedIconURL?: string | null
  onBack: () => void
  onRetry: () => void
  onStateChange: (entry: Entry, patch: Partial<EntryState>) => void
  onAutoMarkRead?: (entry: Entry) => void
  onTagsChange: (entryID: string, tagIDs: string[]) => void
  onFetchReadability: (entryID: string) => void
  onConfigureAI: () => void
  aiOpen?: boolean
  onToggleAI?: () => void
  onLinkPaper?: (source: { id: string; title: string; reference: string; body: string }) => void
}

export function ReaderPane(props: ReaderPaneProps) {
  const { t } = useTranslation()
  const entry = props.detail ?? props.summary
  if (!entry) {
    return (
      <article className="reader reader--placeholder" aria-label={t("reader")}>
        <div className="reader__placeholder">
          <BookmarkSimple />
          <p>{t("selectArticle")}</p>
        </div>
      </article>
    )
  }
  return <OpenArticle key={entry.id} {...props} entry={entry} />
}

function OpenArticle(props: ReaderPaneProps & { entry: Entry }) {
  const { t } = useTranslation()
  const { entry } = props
  const zotero = useZotero(entry.id)
  const { detail, onStateChange, onAutoMarkRead } = props
  // Feed content wins by default. Readability has no paywall detection, so on a
  // journal landing page it stores nav and citation furniture and would show
  // that instead of the abstract. Fetching opts in explicitly.
  const [preferReadability, setPreferReadability] = useState(false)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const readerAppearance = useReaderStore((state) => state.readerAppearance)
  const safeHTML = useMemo(
    () =>
      sanitizeArticleHTML(
        (preferReadability ? props.detail?.readability_html : null) ??
          props.detail?.sanitized_html ??
          "",
      ),
    [preferReadability, props.detail],
  )

  const ai = useArticleAI(entry, props)
  const notes = useArticleAnnotations(entry, safeHTML)
  const { aiFlash, aiError } = ai
  const extracted = Boolean(detail?.readability_html && preferReadability)
  // Decide once per open when detail arrives. Even an already-read entry must
  // count so marking it unread or re-rendering during a PATCH can't re-arm the effect.
  const autoReadDecisionRef = useRef<string | null>(null)
  useEffect(() => {
    if (!detail || autoReadDecisionRef.current === detail.id) return
    autoReadDecisionRef.current = detail.id
    if (detail.state.is_read) return
    if (onAutoMarkRead) onAutoMarkRead(detail)
    else onStateChange(detail, { is_read: true })
  }, [detail, onStateChange, onAutoMarkRead])
  const readerStyle = {
    "--reader-content-font":
      readerAppearance.fontFamily === "serif" ? "var(--font-reader-serif)" : "var(--font-ui)",
    "--reader-content-size": `${readerAppearance.fontSize}px`,
    "--reader-content-leading": readerAppearance.lineHeight,
  } as CSSProperties
  if (props.isLoading) {
    return (
      <article className="reader reader--placeholder" aria-label={t("reader")}>
        <CircleNotch className="spin reader__loader" aria-label={t("loadingArticle")} />
      </article>
    )
  }
  if (props.error) {
    return (
      <article className="reader reader--placeholder" aria-label={t("reader")}>
        <div className="pane-state" role="alert">
          <WarningCircle />
          <h2>{t("articleUnavailable")}</h2>
          <p>{props.error.message}</p>
          <button className="button button--secondary" type="button" onClick={props.onRetry}>
            {t("retry")}
          </button>
        </div>
      </article>
    )
  }
  return (
    <article
      className={
        appearanceOpen ? "reader reader--article reader--inspector-open" : "reader reader--article"
      }
      aria-label={t("reader")}
      style={readerStyle}
    >
      <ReaderToolbar
        {...props}
        entry={entry}
        notes={notes}
        ai={ai}
        appearanceOpen={appearanceOpen}
        toggleAppearance={() => setAppearanceOpen((value) => !value)}
        hasExtraction={Boolean(detail?.readability_html)}
        extracted={extracted}
        setExtracted={setPreferReadability}
        zotero={<ZoteroButton {...zotero} />}
      />
      {zotero.error && (
        <div className="reader-toast reader-toast--error" role="alert">
          {zotero.error.message}
        </div>
      )}
      {notes.error && (
        <div className="reader-toast reader-toast--error" role="alert">
          {notes.error.message}
        </div>
      )}
      {aiFlash && (
        <div className="reader-toast reader-toast--ai" role="status">
          {aiFlash}
        </div>
      )}
      {aiError && (
        <div className="reader-toast reader-toast--error" role="alert">
          {aiError.message}
        </div>
      )}

      {appearanceOpen && (
        <ReaderInspector entry={entry} notes={notes} onClose={() => setAppearanceOpen(false)} />
      )}
      <ArticleContent
        entry={entry}
        feedIconURL={props.feedIconURL}
        safeHTML={safeHTML}
        extracted={extracted}
        translatedContent={ai.translatedContent}
        notes={notes}
      />
      <AnnotationTools {...notes.selection} />
    </article>
  )
}

function useZotero(id: string) {
  const queryClient = useQueryClient()
  const zoteroStatus = useQuery({
    queryKey: ["zotero-status"],
    queryFn: ({ signal }) => getZoteroStatus(signal),
    staleTime: 15_000,
  })
  const entryZotero = useQuery({
    queryKey: ["entry-zotero", id],
    queryFn: ({ signal }) => getEntryZoteroStatus(id, signal),
  })
  const zoteroMutation = useMutation({
    mutationFn: (entryID: string) => saveEntryToZotero(entryID),
    onSuccess: (result) => {
      queryClient.setQueryData(["entry-zotero", result.export.entry_id], {
        saved: true,
        export: result.export,
      })
      queryClient.setQueryData(["zotero-status"], result.target)
    },
  })

  return {
    saved: entryZotero.data?.saved,
    target: zoteroStatus.data,
    pending: zoteroMutation.isPending,
    error: zoteroMutation.error,
    save: () => zoteroMutation.mutate(id),
  }
}

function ZoteroButton({ saved, target, pending, save }: ReturnType<typeof useZotero>) {
  const { t } = useTranslation()
  const label = t(saved ? "savedToZotero" : "saveToZotero")
  const title = target?.available
    ? label + " · " + (target.collection_name || target.library_name || "Zotero")
    : t("zoteroUnavailable")
  return (
    <button
      className={saved ? "icon-button icon-button--active" : "icon-button"}
      type="button"
      aria-label={label}
      title={saved ? label : title}
      disabled={pending || saved}
      onClick={save}
    >
      {pending ? (
        <CircleNotch className="spin" />
      ) : saved ? (
        <CheckCircle weight="fill" />
      ) : (
        <Books />
      )}
    </button>
  )
}
