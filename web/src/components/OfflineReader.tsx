import { useEffect, useState } from "react"

import type { EntryDetail } from "../api/types"
import { sanitizeArticleHTML } from "../lib/articleHtml"
import { useTranslation } from "../lib/i18n"
import { listOfflineArticles, readOfflineArticle, subscribeOfflineChanges, type OfflineArticle } from "../offline/database"

export function OfflineReader({ retry, retrying }: { retry: () => void; retrying: boolean }) {
  const { t } = useTranslation()
  const [articles, setArticles] = useState<OfflineArticle[] | null>(null)
  const [selection, setSelection] = useState<OfflineArticle | null>(null)
  const [detail, setDetail] = useState<EntryDetail | null | undefined>(null)
  const selected = articles?.find(item => item.key === selection?.key && item.epoch === selection.epoch)

  useEffect(() => {
    window.addEventListener("online", retry)
    return () => window.removeEventListener("online", retry)
  }, [retry])

  useEffect(() => {
    let request = 0
    const refresh = () => {
      const current = ++request
      void listOfflineArticles().then(
        items => { if (request === current) setArticles(items) },
        () => { if (request === current) setArticles([]) },
      )
    }
    refresh()
    const unsubscribe = subscribeOfflineChanges(refresh)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      request++
      unsubscribe()
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])
  useEffect(() => {
    if (!selected) return
    let active = true
    void readOfflineArticle(selected).then(
      article => { if (active) setDetail(article) },
      () => { if (active) setDetail(undefined) },
    )
    return () => { active = false }
  }, [selected])

  return (
    <main className="offline-reader">
      <header>
        <h1>{t("offlineArticles")}</h1>
        <button className="button button--secondary" onClick={retry} disabled={retrying}>{t("retry")}</button>
      </header>
      {selected ? (
        <section>
          <button className="button button--secondary" onClick={() => setSelection(null)}>{t("offlineArticlesBack")}</button>
          <h2>{selected.title || t("untitled")}</h2>
          {detail ? (
            <div className="article-content" dangerouslySetInnerHTML={{ __html: sanitizeArticleHTML(detail.readability_html || detail.sanitized_html) }} />
          ) : <p role="status">{t(detail === null ? "loadingArticles" : "offlineArticleUnavailable")}</p>}
          {detail && !detail.readability_html && !detail.sanitized_html && <p>{detail.summary}</p>}
        </section>
      ) : articles?.length ? (
        <ul>{articles.map(article => (
          <li key={article.key}><button onClick={() => { setDetail(null); setSelection(article) }}>
            <strong>{article.title || t("untitled")}</strong><span>{article.feedTitle}</span>
          </button></li>
        ))}</ul>
      ) : <p role="status">{t(articles === null ? "loadingArticles" : "offlineArticlesEmpty")}</p>}
    </main>
  )
}
