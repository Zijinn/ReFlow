import { useTaskThreads } from "./useWorkbenchData"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowRight, Plus, TreeStructure } from "@phosphor-icons/react"
import { useMemo, useRef, useState } from "react"

import { APIError, importTaskOutline } from "../../api/client"
import { ConfirmDialog } from "../ConfirmDialog"
import { useTranslation } from "../../lib/i18n"
import { useOnlineState } from "../../lib/online"
import { toast } from "../../store/toast"
import { TASK_QUERY_KEY } from "./taskQueryKeys"
import { parseTaskOutline, taskThreadToMarkdown, type TaskOutline } from "../../lib/taskOutline"

export function TaskMindMap(props: { offline?: boolean; onImported: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const detected = useOnlineState()
  const online = props.offline === undefined ? detected : !props.offline
  const [markdown, setMarkdown] = useState(() => t("taskMindDefaultSource"))
  const [selectedThread, setSelectedThread] = useState("")
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState("")
  const [savedDraft, setSavedDraft] = useState<string | null>(null)
  const [replacement, setReplacement] = useState<string | null>(null)
  const importAttempt = useRef<{ source: string; id: string } | null>(null)
  const importLock = useRef(false)

  const threadsQuery = useTaskThreads()
  const threads = useMemo(() => threadsQuery.data?.items ?? [], [threadsQuery.data?.items])
  const thread = threads.find((entry) => entry.id === selectedThread)
  const parsed = useMemo(() => parseTaskOutline(markdown), [markdown])

  const editDraft = (source: string) => {
    if (source === markdown) return
    setMarkdown(source)
    importAttempt.current = null
    setImportError("")
  }

  const requestReplacement = (source: string) => {
    if (source !== markdown) setReplacement(source)
  }

  const confirmReplacement = () => {
    if (replacement === null) return
    setSavedDraft(markdown)
    editDraft(replacement)
    setReplacement(null)
  }

  const importOutline = async () => {
    if (importLock.current) return
    if (!online) {
      toast(t("workbenchOfflineHint"))
      return
    }
    if (!parsed.ok) {
      toast(t("taskMindInvalid"))
      return
    }
    if (importAttempt.current?.source !== markdown) {
      importAttempt.current = { source: markdown, id: crypto.randomUUID() }
    }
    const attempt = importAttempt.current
    importLock.current = true
    setImporting(true)
    setImportError("")
    try {
      const imported = await importTaskOutline({
        import_id: attempt.id,
        outline: parsed.outline,
        map_markdown: attempt.source,
      })
      await queryClient.invalidateQueries({ queryKey: TASK_QUERY_KEY })
      toast(t("taskMindImported"))
      setSelectedThread(imported.id)
      props.onImported()
    } catch (error) {
      const detail =
        error instanceof APIError
          ? [error.message, `HTTP ${error.status}`, error.code, error.requestID]
              .filter(Boolean)
              .join(" · ")
          : error instanceof Error
            ? error.message
            : ""
      const message = [t("taskMindImportFailed"), detail].filter(Boolean).join(" ")
      setImportError(message)
      toast(message)
    } finally {
      importLock.current = false
      setImporting(false)
    }
  }

  return (
    <div className="wb-tm-mind">
      <div className="wb-tm-mind-top">
        <div>
          <h2>{t("taskMindTitle")}</h2>
          <p>{t("taskMindHint")}</p>
        </div>
        <div className="wb-tm-mind-actions" style={{ flexWrap: "wrap", minWidth: 0 }}>
          <select
            className="select-input"
            value={selectedThread}
            aria-label={t("taskMindLoad")}
            disabled={importing}
            onChange={(event) => setSelectedThread(event.target.value)}
          >
            <option value="">{t("taskMindNew")}</option>
            {threads.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="wb-btn"
            disabled={importing || !thread?.map_markdown?.trim()}
            onClick={() => thread && requestReplacement(thread.map_markdown)}
          >
            {t("taskMindLoadOriginal")}
          </button>
          <button
            type="button"
            className="wb-btn"
            disabled={importing || !thread}
            onClick={() => thread && requestReplacement(taskThreadToMarkdown(thread))}
          >
            {t("taskMindGenerateCurrent")}
          </button>
          <button
            type="button"
            className="wb-btn"
            disabled={importing}
            onClick={() => requestReplacement(t("taskMindDefaultSource"))}
          >
            {t("taskMindNewDraft")}
          </button>
          {savedDraft !== null && (
            <button
              type="button"
              className="wb-btn"
              disabled={importing}
              onClick={() => requestReplacement(savedDraft)}
            >
              {t("taskMindRestoreDraft")}
            </button>
          )}
          <button
            type="button"
            className="wb-btn wb-btn--primary"
            disabled={!parsed.ok || importing}
            onClick={() => void importOutline()}
          >
            {importing ? (
              t("taskMindImporting")
            ) : (
              <>
                <Plus size={14} weight="bold" aria-hidden="true" />
                {t("taskMindImport")}
              </>
            )}
          </button>
        </div>
      </div>
      {importError && <p role="alert">{importError}</p>}

      <div className="wb-tm-mind-split">
        <section className="wb-tm-mind-editor" aria-label={t("taskMindSource")}>
          <div className="wb-tm-mind-pane-head">
            <span>{t("taskMindSource")}</span>
            <small>Markdown</small>
          </div>
          <textarea
            className="wb-tm-mind-textarea"
            value={markdown}
            spellCheck={false}
            disabled={replacement !== null}
            onChange={(event) => editDraft(event.target.value)}
            aria-label={t("taskMindSource")}
            aria-describedby="task-mind-source-hint task-mind-limits-hint"
          />
          <p id="task-mind-source-hint" className="wb-tm-mind-foot">
            {t("taskMindSourceHint")}
          </p>
          <p id="task-mind-limits-hint" className="wb-tm-mind-foot">
            {t("taskMindLimitsHint")}
          </p>
          <p className="wb-tm-mind-foot">{t("taskMindExistingHint")}</p>
        </section>

        <section className="wb-tm-mind-preview" aria-label={t("taskMindPreview")}>
          <div className="wb-tm-mind-pane-head">
            <span>
              <TreeStructure size={14} aria-hidden="true" />
              {t("taskMindPreview")}
            </span>
            {parsed.ok && (
              <small>
                {t("taskMindLayerCount").replace("{count}", String(parsed.outline.layers.length))}
              </small>
            )}
          </div>
          {parsed.ok ? (
            <MindTree outline={parsed.outline} />
          ) : (
            <div className="wb-tm-mind-empty">
              <TreeStructure size={22} aria-hidden="true" />
              <p>{t("taskMindInvalid")}</p>
            </div>
          )}
        </section>
      </div>
      <ConfirmDialog
        open={replacement !== null}
        message={t("taskMindReplaceConfirm")}
        onConfirm={confirmReplacement}
        onOpenChange={(open) => {
          if (!open) setReplacement(null)
        }}
      />
    </div>
  )
}

function MindTree({ outline }: { outline: TaskOutline }) {
  const { t } = useTranslation()
  return (
    <div className="wb-tm-mind-map">
      <div className="wb-tm-mind-root">
        <small>{t("taskMindRoot")}</small>
        <b>{outline.thread}</b>
        <span>{t("taskMindLayerCount").replace("{count}", String(outline.layers.length))}</span>
      </div>
      <ul className="wb-tm-mind-layers">
        {outline.layers.map((layer, layerIndex) => (
          <li
            key={`${layer.title}-${layerIndex}`}
            className={`wb-tm-mind-layer wb-tm-mind-layer--${layerIndex % 4}`}
          >
            <div className="wb-tm-mind-node wb-tm-mind-layer-node">
              <span>{layer.title}</span>
              <b>{layer.tasks.length}</b>
            </div>
            <ul className="wb-tm-mind-tasks">
              {layer.tasks.map((task, taskIndex) => (
                <li key={`${task.title}-${taskIndex}`}>
                  <div className="wb-tm-mind-node wb-tm-mind-task-node">
                    <ArrowRight size={11} weight="bold" aria-hidden="true" />
                    <span>{task.title}</span>
                  </div>
                  {task.steps.length > 0 && (
                    <div className="wb-tm-mind-steps">
                      {task.steps.map((step, stepIndex) => (
                        <span
                          key={`${step.name}-${stepIndex}`}
                          className={step.done ? "is-done" : ""}
                        >
                          {step.name}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  )
}
