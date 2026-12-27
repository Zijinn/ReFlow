import { describe, expect, it } from "vitest"
import { articleDate, formatRelativeTime, sourceDate } from "./readerDates"

describe.each(["zh-CN", "en-US"] as const)("reader dates in %s", (locale) => {
  const date = new Date(2026, 11, 28, 10, 0)
  const value = date.toISOString()
  const day = 86_400_000

  it("uses the current time for relative labels, including when the article crosses a year", () => {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
    expect(formatRelativeTime(value, locale, date.getTime())).toBe(relative.format(0, "minute"))
    expect(formatRelativeTime(value, locale, date.getTime() + 60_000)).toBe(
      relative.format(-1, "minute"),
    )
    expect(formatRelativeTime(value, locale, date.getTime() + 3_600_000)).toBe(
      relative.format(-1, "hour"),
    )
    expect(formatRelativeTime(value, locale, date.getTime() + day)).toBe(relative.format(-1, "day"))
    expect(formatRelativeTime(value, locale, date.getTime() + 9 * day)).toBe(
      sourceDate(value, locale),
    )
  })
  it("keeps titles and timestamps localized and tolerates a missing or malformed publication date", () => {
    expect(articleDate(value, locale)).toBe(
      new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date),
    )
    expect(sourceDate(value, locale, true)).toBe(
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date),
    )
    expect(sourceDate(undefined, locale)).toBe("—")
    expect(formatRelativeTime("invalid", locale, date.getTime())).toBe("—")
    expect(articleDate("invalid", locale)).toBe("—")
  })
})
