import { Minus, Plus, TextAlignLeft, Trash, X } from "@phosphor-icons/react"

import type { Entry } from "../../api/types"
import { formatBibTeX, formatGBT7714 } from "../../lib/citation"
import { useTranslation } from "../../lib/i18n"
import { useReaderStore } from "../../store/reader"
import { toast } from "../../store/toast"
import type { useArticleAnnotations } from "./useArticleAnnotations"
import { AnnotationStyleIcon } from "./AnnotationTools"

interface InspectorProps {
  entry: Entry
  onClose: () => void
  notes: Pick<
    ReturnType<typeof useArticleAnnotations>,
    "entryAnnotations" | "scrollToAnnotation" | "deleteAnnotation"
  >
}
export function ReaderInspector({ entry, onClose, notes }: InspectorProps) {
  const { t } = useTranslation()
  const { entryAnnotations, scrollToAnnotation, deleteAnnotation } = notes
  const readerAppearance = useReaderStore((state) => state.readerAppearance)
  const setReaderAppearance = useReaderStore((state) => state.setReaderAppearance)

  const copy = (citation: string) =>
    void navigator.clipboard.writeText(citation).then(() => toast(t("citationCopied")))
  return (
    <aside className="reader-inspector" aria-label={t("readerAppearance")}>
      <header className="reader-inspector__header">
        <div>
          <span>{t("readerAppearance")}</span>
          <strong>{entryAnnotations.length}</strong>
        </div>
        <button
          className="icon-button icon-button--small"
          type="button"
          aria-label={t("close")}
          title={t("close")}
          onClick={onClose}
        >
          <X />
        </button>
      </header>
      <section className="reader-inspector__section">
        <h2>{t("fontFamily")}</h2>
        <div className="reader-font-choice" role="group" aria-label={t("fontFamily")}>
          <button
            type="button"
            aria-pressed={readerAppearance.fontFamily === "serif"}
            onClick={() => setReaderAppearance({ fontFamily: "serif" })}
          >
            {t("serifFont")}
          </button>
          <button
            type="button"
            aria-pressed={readerAppearance.fontFamily === "sans"}
            onClick={() => setReaderAppearance({ fontFamily: "sans" })}
          >
            {t("sansSerifFont")}
          </button>
        </div>
      </section>
      <section className="reader-inspector__section reader-inspector__range">
        <div>
          <h2>{t("fontSize")}</h2>
          <output>{readerAppearance.fontSize}</output>
        </div>
        <span>
          <Minus />
          <input
            type="range"
            min="16"
            max="24"
            step="1"
            aria-label={t("fontSize")}
            value={readerAppearance.fontSize}
            onChange={(event) => setReaderAppearance({ fontSize: Number(event.target.value) })}
          />
          <Plus />
        </span>
      </section>
      <section className="reader-inspector__section reader-inspector__range">
        <div>
          <h2>{t("lineSpacing")}</h2>
          <output>{readerAppearance.lineHeight.toFixed(1)}</output>
        </div>
        <span>
          <TextAlignLeft />
          <input
            type="range"
            min="1.5"
            max="2.1"
            step="0.1"
            aria-label={t("lineSpacing")}
            value={readerAppearance.lineHeight}
            onChange={(event) => setReaderAppearance({ lineHeight: Number(event.target.value) })}
          />
          <TextAlignLeft />
        </span>
      </section>
      <section className="reader-inspector__section">
        <h2>{t("citation")}</h2>
        <div className="reader-citation-actions">
          <button
            type="button"
            className="button button--secondary"
            onClick={() => copy(formatBibTeX(entry))}
          >
            BibTeX
          </button>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => copy(formatGBT7714(entry))}
          >
            GB/T 7714
          </button>
        </div>
        {entry?.doi && <p className="reader-citation-doi">DOI: {entry.doi}</p>}
      </section>
      <section className="reader-inspector__section reader-annotation-list">
        <h2>{t("annotations")}</h2>
        {entryAnnotations.map((annotation) => (
          <div className="reader-annotation-item" key={annotation.id}>
            <button type="button" onClick={() => scrollToAnnotation(annotation.id)}>
              <AnnotationStyleIcon style={annotation.style} />
              <span>
                <strong>{annotation.quote}</strong>
                {annotation.note && <small>{annotation.note}</small>}
              </span>
            </button>
            <button
              className="icon-button icon-button--small"
              type="button"
              aria-label={t("deleteAnnotation")}
              title={t("deleteAnnotation")}
              onClick={() => deleteAnnotation(annotation.id)}
            >
              <Trash />
            </button>
          </div>
        ))}
        {entryAnnotations.length === 0 && (
          <p className="reader-annotation-empty">{t("noAnnotations")}</p>
        )}
      </section>
    </aside>
  )
}
