// ── Structured digest document ──────────────────────────────────────────────
// The digest prompt asks for one JSON object of section cards. Providers keep
// answering in prose, wrapping the object in ``` fences, or emitting half of
// it, so the cache stores the raw model string and every parse step below
// fails softly: the card falls back to the original `splitDigest` text path.

type DigestAction =
  { kind: "ask"; label: string } | { kind: "paper"; label: string; paperID: string }

export type DigestBlock =
  | { type: "timeline"; items: Array<{ time: string; label: string }> }
  | { type: "grid"; items: Array<{ title: string; text: string | null }> }
  | { type: "chips"; items: string[] }
  | {
      type: "status-rows"
      items: Array<{
        status: string | null
        title: string
        meta: string | null
        next: string | null
      }>
    }
  | { type: "quote"; text: string }
  | { type: "note"; text: string }

export interface DigestSection {
  kicker: string | null
  headline: string
  lead: string | null
  blocks: DigestBlock[]
  closing: string | null
  action: DigestAction | null
}

type DigestDocument = DigestSection[]

const MAX_DIGEST_SECTIONS = 4
const MAX_DIGEST_BLOCKS_PER_SECTION = 4
const MAX_TIMELINE_ITEMS = 6
const MAX_GRID_ITEMS = 4
const MAX_CHIPS = 8
const MAX_STATUS_ROWS = 5

function digestString(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

// stripFences removes a leading ``` / ```json line and a trailing ``` line. An
// unbalanced fence still strips what it can; if the remainder then fails to
// parse, the card degrades to the text path anyway.
function stripFences(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith("```")) return text
  const lines = text.split(/\r?\n/)
  lines.shift()
  while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") lines.pop()
  const last = lines[lines.length - 1]
  if (last !== undefined && last.trim() === "```") lines.pop()
  return lines.join("\n").trim()
}

// parseLoose accepts a bare JSON object or one buried between preamble and
// trailing prose; a truncated object simply fails both attempts.
function parseLooseJSON(text: string): unknown {
  if (!text.includes("{")) return null
  const attempts = [text]
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start >= 0 && end > start) attempts.push(text.slice(start, end + 1))
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt) as unknown
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
    } catch {
      // fall through to the next attempt, then to the text fallback
    }
  }
  return null
}

function sanitizeDigestBlock(value: unknown): DigestBlock | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const block = value as Record<string, unknown>
  const rawItems = Array.isArray(block.items) ? block.items : []
  switch (block.type) {
    case "timeline": {
      const items = rawItems
        .map((entry) => {
          if (!entry || typeof entry !== "object") return null
          const row = entry as Record<string, unknown>
          const time = digestString(row.time)
          const label = digestString(row.label)
          return time && label ? { time, label } : null
        })
        .filter((entry): entry is { time: string; label: string } => entry !== null)
        .slice(0, MAX_TIMELINE_ITEMS)
      return items.length > 0 ? { type: "timeline", items } : null
    }
    case "grid": {
      const items = rawItems
        .map((entry) => {
          if (!entry || typeof entry !== "object") return null
          const row = entry as Record<string, unknown>
          const title = digestString(row.title)
          return title ? { title, text: digestString(row.text) } : null
        })
        .filter((entry): entry is { title: string; text: string | null } => entry !== null)
        .slice(0, MAX_GRID_ITEMS)
      return items.length > 0 ? { type: "grid", items } : null
    }
    case "chips": {
      const items = rawItems
        .map(digestString)
        .filter((chip): chip is string => chip !== null)
        .slice(0, MAX_CHIPS)
      return items.length > 0 ? { type: "chips", items } : null
    }
    case "status-rows": {
      const items = rawItems
        .map((entry) => {
          if (!entry || typeof entry !== "object") return null
          const row = entry as Record<string, unknown>
          const title = digestString(row.title)
          if (!title) return null
          return {
            status: digestString(row.status),
            title,
            meta: digestString(row.meta),
            next: digestString(row.next),
          }
        })
        .filter(
          (
            entry,
          ): entry is {
            status: string | null
            title: string
            meta: string | null
            next: string | null
          } => entry !== null,
        )
        .slice(0, MAX_STATUS_ROWS)
      return items.length > 0 ? { type: "status-rows", items } : null
    }
    case "quote":
    case "note": {
      const text = digestString(block.text)
      return text ? { type: block.type, text } : null
    }
    default:
      return null
  }
}

function sanitizeDigestAction(value: unknown): DigestAction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const action = value as Record<string, unknown>
  const label = digestString(action.label)
  if (!label) return null
  if (action.kind === "ask") return { kind: "ask", label }
  const paperID = digestString(action.paper_id)
  if (paperID) return { kind: "paper", label, paperID }
  return null
}

function sanitizeDigestSection(value: unknown): DigestSection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const section = value as Record<string, unknown>
  // The headline is the assertion the whole section argues for; without one
  // there is nothing to render, so the section is dropped rather than patched.
  const headline = digestString(section.headline)
  if (!headline) return null
  const blocks = Array.isArray(section.blocks)
    ? section.blocks
        .map(sanitizeDigestBlock)
        .filter((block): block is DigestBlock => block !== null)
        .slice(0, MAX_DIGEST_BLOCKS_PER_SECTION)
    : []
  return {
    headline,
    kicker: digestString(section.kicker),
    lead: digestString(section.lead),
    blocks,
    closing: digestString(section.closing),
    action: sanitizeDigestAction(section.action),
  }
}

export function parseDigest(raw: string): DigestDocument | null {
  const parsed = parseLooseJSON(stripFences(raw))
  if (parsed === null) return null
  const sections = (parsed as Record<string, unknown>).sections
  if (!Array.isArray(sections)) return null
  const cleaned = sections
    .map(sanitizeDigestSection)
    .filter((section): section is DigestSection => section !== null)
    .slice(0, MAX_DIGEST_SECTIONS)
  return cleaned.length > 0 ? cleaned : null
}

// The legacy text answer is shaped like the reader's 今日信号 card: one lead
// line then at most five one-line items. Split on lines rather than trusting
// any markdown the provider might or might not emit.
export function splitDigest(text: string): { lead: string | null; items: string[] } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const strip = (line: string) =>
    line
      .replace(/^([-*•·]|\d+[.)])\s+/, "")
      .replace(/\*\*/g, "")
      .trim()
  const isItem = (line: string) => /^([-*•·]|\d+[.)])\s/.test(line)
  const first = lines[0]
  const lead = first && !isItem(first) ? strip(first) : null
  const rest = lead ? lines.slice(1) : lines
  return { lead, items: rest.map(strip).filter(Boolean).slice(0, 5) }
}
