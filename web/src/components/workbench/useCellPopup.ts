import { useEffect, useLayoutEffect, useState, useRef } from "react"

// Table cells must flip the popup before paint. Clicking elsewhere closes it
// without stealing focus back from the new target.
export function useCellPopup() {
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState({ up: false, right: false, maxHeight: 0 })
  const rootRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const trigger = buttonRef.current
    const pop = popRef.current
    if (!trigger || !pop) return
    const rect = trigger.getBoundingClientRect()
    const gutter = 8
    const gap = 6
    const spaceBelow = window.innerHeight - rect.bottom - gap - gutter
    const spaceAbove = rect.top - gap - gutter
    const natural = pop.offsetHeight
    setPlacement({
      up: natural > spaceBelow && spaceAbove > spaceBelow,
      right: rect.left + pop.offsetWidth > window.innerWidth - gutter,
      maxHeight: Math.max(120, Math.max(spaceBelow, spaceAbove)),
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
    }
  }, [open])

  return { open, setOpen, rootRef, buttonRef, popRef, placement }
}
