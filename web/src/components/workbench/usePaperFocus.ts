import { useEffect, useState } from "react"

export function usePaperFocus(focusPaperID?: string | null, onConsumed?: () => void) {
  const [mountedFocus] = useState(focusPaperID ?? null)
  const [expandedID, setExpandedID] = useState(mountedFocus)
  useEffect(() => {
    if (!mountedFocus) return
    const row = Array.from(document.querySelectorAll<HTMLElement>("tr[data-paper-id]")).find(
      (element) => element.dataset.paperId === mountedFocus,
    )
    row?.scrollIntoView?.({ block: "center", behavior: "instant" })
    const toggle = row?.querySelector<HTMLElement>('button[aria-expanded="true"]')
    toggle?.focus({ preventScroll: true })
    onConsumed?.()
  }, [mountedFocus, onConsumed])
  return { mountedFocus, expandedID, setExpandedID }
}
