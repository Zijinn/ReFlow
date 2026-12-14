import { useQuery } from "@tanstack/react-query"
import { previewDifferences } from "../../api/client"
import { useTranslation } from "../../lib/i18n"

import { labels } from "./researchPlan"

export function DifferencePreview({ id }: { id: string }) {
  const { locale } = useTranslation()
  const zh = locale === "zh-CN"
  const preview = useQuery({
    queryKey: ["sync-preview", id],
    queryFn: ({ signal }) => previewDifferences(id, signal),
    enabled: false, retry: false, gcTime: 0,
  })
  return <>
    <button type="button" className="rf-link" disabled={preview.isFetching} onClick={() => void preview.refetch()}>
      {preview.isFetching ? "…" : zh ? "只读比较两端" : "Preview differences"}
    </button>
    {preview.isError ? <small role="alert">{zh ? "比较失败，两端均未更改" : "Preview failed. Neither side changed."}</small> :
      preview.data && <span className="rf-difference">
        <small>{zh ? "仅本机 / 仅云端 / 内容不同" : "Local only / Remote only / Changed"}</small>
        {preview.data.items.map(d => <small key={d.table}>
          {zh ? labels[d.table] : d.table.replaceAll("_", " ")} · {d.local} / {d.remote} / {d.changed}
        </small>)}
        <small>{zh ? "仅比较论文、任务、文章及批注，推送或拉取仍会替换整库。" : "Only papers, tasks, articles and annotations compared. Push and pull still replace the entire library."}</small>
      </span>}
  </>
}
