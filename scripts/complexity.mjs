// Run from a checkout with the web dependencies installed. Pass --json for
// the full inventory, or --root /path/to/checkout to measure another version
// with this copy's parser and ESLint. No network or writes to the target.
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const tools = path.dirname(fileURLToPath(import.meta.url))
const source = path.dirname(tools)
const require = createRequire(path.join(source, "web", "package.json"))
const { Linter } = require("eslint")
const { parser } = require("typescript-eslint")
const args = process.argv.slice(2)
const index = args.indexOf("--root")
if (index >= 0 && (!args[index + 1] || args[index + 1].startsWith("--"))) {
  throw new Error("Expected a checkout path after --root")
}
const root = index < 0 ? source : path.resolve(args[index + 1])

function scanWeb() {
  const web = path.join(root, "web")
  const linter = new Linter({ cwd: web })
  const rules = [
    {
      files: ["**/*.ts", "**/*.tsx"],
      languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      rules: { complexity: ["warn", { max: 0, variant: "classic" }] },
    },
  ]
  const rows = []
  for (const relative of readdirSync(path.join(web, "src"), { recursive: true })) {
    const file = relative.split(path.sep).join("/")
    if (!/\.tsx?$/.test(file) || /\.test\.|^test\/|\.d\.ts$/.test(file)) continue
    const body = readFileSync(path.join(web, "src", relative), "utf8")
    const messages = linter.verify(body, rules, { filename: "src/" + file })
    for (const item of messages) {
      if (item.fatal) throw new Error(file + " " + item.message)
      if (item.ruleId !== "complexity") continue
      const match = /^(.*?) has a complexity of (\d+)/.exec(item.message)
      if (!match) throw new Error("Unexpected ESLint message " + item.message)
      rows.push({
        file: "web/src/" + file,
        line: item.line,
        name: match[1],
        score: Number(match[2]),
      })
    }
  }
  return rows
}

function measure(rows) {
  if (!rows.length) throw new Error("No production functions found")
  rows.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line)
  const above = (n) => rows.filter((row) => row.score > n).length
  return {
    functions: rows.length,
    maximum: rows[0].score,
    above10: above(10),
    above20: above(20),
    above30: above(30),
    above40: above(40),
    branches: rows.reduce((total, row) => total + row.score - 1, 0),
    rows,
  }
}

const go = execFileSync("go", ["run", path.join(tools, "complexity-go.go")], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
})
const inventory = { web: measure(scanWeb()), go: measure(JSON.parse(go)) }
if (args.includes("--json")) {
  console.log(JSON.stringify(inventory, null, 2))
} else {
  for (const [name, { rows, ...summary }] of Object.entries(inventory)) {
    console.log(name, summary)
    for (const row of rows.slice(0, 12)) {
      console.log(String(row.score).padStart(4), row.file + ":" + row.line, row.name)
    }
  }
}
