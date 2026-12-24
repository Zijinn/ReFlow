import { useSyncExternalStore } from "react"

function localDayStart(): number {
  return new Date().setHours(0, 0, 0, 0)
}

function subscribeToLocalDay(onChange: () => void) {
  let timer: number
  function scheduleMidnight() {
    const now = new Date()
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    timer = window.setTimeout(refresh, midnight.getTime() - now.getTime())
  }
  function refresh() {
    window.clearTimeout(timer)
    scheduleMidnight()
    onChange()
  }
  scheduleMidnight()
  window.addEventListener("focus", refresh)
  document.addEventListener("visibilitychange", refresh)
  return () => {
    window.clearTimeout(timer)
    window.removeEventListener("focus", refresh)
    document.removeEventListener("visibilitychange", refresh)
  }
}

export function useLocalDay() {
  return useSyncExternalStore(subscribeToLocalDay, localDayStart, localDayStart)
}
