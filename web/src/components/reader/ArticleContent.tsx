import { Sparkle, Translate } from "@phosphor-icons/react"
import { useState } from "react"

import type { Entry } from "../../api/types"
import { articleDate } from "../../lib/readerDates"
import { providerLabel } from "../../lib/feedHealth"
import { useTranslation } from "../../lib/i18n"
import { formatAuthors, summaryDuplicatesContent } from "../../lib/metadata"
import type { useArticleAnnotations } from "./useArticleAnnotations"

interface ContentProps {
  entry: Entry
  feedIconURL?: string | null
  safeHTML: string
  extracted: boolean
  translatedContent?: string
  notes: Pick<ReturnType<typeof useArticleAnnotations>, "contentRef" | "captureSelection">
}
function ArticleHeader(
  props: Pick<ContentProps, "entry" | "feedIconURL" | "safeHTML"> & {
    bodyShowsSummary: boolean
    provider?: string
  },
) {
  const { entry, provider, safeHTML, bodyShowsSummary } = props
  const { t, locale } = useTranslation()
  const [sourceLeadImageFailed, setSourceLeadImageFailed] = useState(false)
  const [sourceIconFailed, setSourceIconFailed] = useState(false)
  const sourceImage =
    entry.lead_image_url && !sourceLeadImageFailed
      ? { url: entry.lead_image_url, kind: "lead" as const }
      : props.feedIconURL && !sourceIconFailed
        ? { url: props.feedIconURL, kind: "icon" as const }
        : null
  const displayAuthors = formatAuthors(entry.author)
  const headline = entry?.title || t("untitled")
  // Abstract-only feeds repeat the abstract in both fields; the body already
  // shows it, so the header copy would duplicate the whole thing.
  const showHeaderSummary = Boolean(
    entry?.ai_summary ??
    (entry?.summary && !bodyShowsSummary && !summaryDuplicatesContent(entry.summary, safeHTML)),
  )

  return (
    <header className="article-header">
      <div className="article-header__source-row">
        <span className="article-header__source-mark" aria-hidden="true">
          {sourceImage ? (
            <img
              src={sourceImage.url}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => {
                if (sourceImage.kind === "lead") setSourceLeadImageFailed(true)
                else setSourceIconFailed(true)
              }}
            />
          ) : (
            entry.feed_title.slice(0, 1).toUpperCase()
          )}
        </span>
        <div>
          <p className="article-header__source">{entry.feed_title}</p>
          {provider && (
            <span className="article-provider">
              {t("sourceBackup")} · {providerLabel(provider, t)}
            </span>
          )}
        </div>
      </div>
      <h1 lang={textLang(headline)}>{headline}</h1>
      {entry.ai_translated_title && (
        <p className="article-header__translation">
          <Translate />
          {entry.ai_translated_title}
        </p>
      )}
      <div className="article-header__meta">
        {displayAuthors && <span className="article-byline">{displayAuthors}</span>}
        <time
          dateTime={entry.published_at}
          title={new Date(entry.published_at).toLocaleString(locale)}
        >
          {articleDate(entry.published_at, locale)}
        </time>
        {entry.doi && (
          <a
            className="article-header__doi"
            href={`https://doi.org/${entry.doi}`}
            target="_blank"
            rel="noreferrer"
            title={t("openDOI")}
          >
            DOI {entry.doi}
          </a>
        )}
      </div>
      {showHeaderSummary && (
        <div
          className={
            entry.ai_summary
              ? "article-header__summary article-header__summary--ai"
              : "article-header__summary"
          }
        >
          {entry.ai_summary && (
            <strong>
              <Sparkle weight="fill" />
              {t("aiSummary")}
            </strong>
          )}
          <p>{entry.ai_summary ?? entry.summary}</p>
        </div>
      )}
    </header>
  )
}

export function ArticleContent({
  entry,
  feedIconURL,
  safeHTML,
  extracted,
  translatedContent,
  notes,
}: ContentProps) {
  const { t } = useTranslation()
  const { contentRef, captureSelection } = notes
  const [showOriginalContent, setShowOriginalContent] = useState(false)
  const provider = entry?.guid?.match(/^reflow-supplement:(crossref|qiushi|wiley):/)?.[1]
  const bodyShowsSummary = !safeHTML && !translatedContent

  const showTranslation = translatedContent && !showOriginalContent
  const label = extracted
    ? "webContent"
    : bodyShowsSummary || /(?:kns|navi)\.cnki\.net\//i.test(entry.canonical_url ?? "")
      ? "feedExcerpt"
      : "feedBody"
  return (
    <div className="reader-scroll">
      <ArticleHeader
        entry={entry}
        provider={provider}
        safeHTML={safeHTML}
        feedIconURL={feedIconURL}
        bodyShowsSummary={bodyShowsSummary}
      />
      {!showTranslation && (safeHTML || entry.summary) && (
        <div className="reader-content-label">{t(label)}</div>
      )}
      {translatedContent && (
        <div className="article-translation-switch" role="status">
          <span>
            <Translate />
            {t("translatedContent")}
          </span>
          <button
            className="button button--quiet"
            type="button"
            onClick={() => setShowOriginalContent((current) => !current)}
          >
            {showOriginalContent ? t("showTranslation") : t("showOriginal")}
          </button>
        </div>
      )}
      {showTranslation ? (
        <div ref={contentRef} className="article-content article-content--translation">
          {translatedContent}
        </div>
      ) : safeHTML ? (
        <div
          ref={contentRef}
          className="article-content"
          onPointerUp={captureSelection}
          dangerouslySetInnerHTML={{ __html: safeHTML }}
        />
      ) : (
        <div ref={contentRef} className="article-content" onPointerUp={captureSelection}>
          <p>
            {entry.summary ??
              t(provider && entry.canonical_url ? "metadataOnly" : "noArticleContent")}
          </p>
        </div>
      )}
    </div>
  )
}
// 标题的字距按标题自己的文字判定，不按界面 locale：中文期刊的标题在英文界面下仍是
// 中文，反之亦然。CJK 区间命中就交给 zh-CN，:lang(en) 的负字距规则才不会套到中文上。
function textLang(value: string) {
  return /[\u3400-\u9fff]/.test(value) ? "zh-CN" : "en"
}
