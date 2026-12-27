import type { Locale } from "./i18n"

function createFormats(locale: Locale) {
  const full = { year: "numeric", month: "short", day: "numeric" } as const
  return {
    date: new Intl.DateTimeFormat(locale, full),
    dateTime: new Intl.DateTimeFormat(locale, { ...full, hour: "2-digit", minute: "2-digit" }),
    short: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
    article: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
    relative: new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
  }
}

// The reader supports two locales. Retain formatters, never the formatted
// value, so relative labels still change as time passes.
const formats = new Map<Locale, ReturnType<typeof createFormats>>()
function forLocale(locale: Locale) {
  let result = formats.get(locale)
  if (!result) {
    result = createFormats(locale)
    formats.set(locale, result)
  }
  return result
}

export function sourceDate(value: string | null | undefined, locale: Locale, time = false) {
  const timestamp = value ? Date.parse(value) : Number.NaN
  if (!Number.isFinite(timestamp)) return "—"
  const format = forLocale(locale)
  return (time ? format.dateTime : format.date).format(timestamp)
}

export function articleDate(value: string, locale: Locale) {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? forLocale(locale).article.format(timestamp) : "—"
}

export function formatRelativeTime(value: string, locale: Locale, now: number) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return "—"
  const minutes = Math.round((date.getTime() - now) / 60_000)
  const { relative, short, date: full } = forLocale(locale)
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute")
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 24) return relative.format(hours, "hour")
  const days = Math.round(hours / 24)
  if (Math.abs(days) < 7) return relative.format(days, "day")
  return (date.getFullYear() === new Date(now).getFullYear() ? short : full).format(date)
}
