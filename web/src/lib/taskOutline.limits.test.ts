import { describe, expect, it } from "vitest"
import { parseTaskOutline } from "./taskOutline"

const sources = [
  (name: string) => `# ${name}\n## Layer\n- Task`,
  (name: string) => `# Thread\n## ${name}\n- Task`,
  (name: string) => `# Thread\n## Layer\n- ${name}`,
  (name: string) => `# Thread\n## Layer\n- Task\n  - ${name}`,
]

describe("task outline server limits", () => {
  it.each(sources)("counts names using Unicode code points", (source) => {
    expect(parseTaskOutline(source("😀".repeat(500))).ok).toBe(true)
    expect(parseTaskOutline(source("😀".repeat(501)))).toEqual({ ok: false, error: "name_too_long" })
  })
  it("limits the original Markdown including prose and CRLF", () => {
    const base = "# Thread\r\n## Layer\r\n- Task\r\n"
    const source = base + "😀".repeat(20000 - Array.from(base).length)
    expect(parseTaskOutline(source).ok).toBe(true)
    expect(parseTaskOutline(source + "😀")).toEqual({ ok: false, error: "source_too_long" })
  })
})
