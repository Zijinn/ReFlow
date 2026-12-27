import type { Subscription } from "../api/types"
import type { Translator } from "./i18n"

// An old publication date warrants inspection, not a claim about the journal.
export function isStale(source: Subscription, now = Date.now()) {
  const date = source.primary_published_at ?? source.latest_published_at
  return Boolean(date && Date.parse(date) < now - 180 * 86400000)
}

export function needsAttention(source: Subscription) {
  return source.failure_count > 0 || isStale(source) || Boolean(source.supplement?.active)
}

export function providerLabel(provider: string, t: Translator) {
  if (provider === "qiushi") return t("qiushiIndex")
  if (provider === "wiley") return "Wiley"
  return "Crossref"
}

export function primaryStatus(source: Subscription, t: Translator) {
  const status = source.last_error_message?.match(/HTTP \d{3}/)?.[0]
  if (source.failure_count) {
    if (status) return status
    if (source.last_error_code === "timeout") return t("checkTimedOut")
    if (source.last_error_code === "network_error") return t("checkNetwork")
    if (source.last_error_code === "parse_error") return t("checkParsing")
    return t("checkFailed")
  }
  if (isStale(source) || source.supplement?.active) return t("oldContent")
  return t("mainAvailable")
}
