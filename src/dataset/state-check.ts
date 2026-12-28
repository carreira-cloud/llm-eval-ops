/**
 * Validate an orchestration `state.md` ledger at intake: the Budget table is
 * mandatory (the KPI parser reads it). Checks for the four budget rows —
 * deliverables, builds, review rounds, subagent runs — each with a numeric
 * value, and reports missing/malformed rows with a non-zero exit.
 *
 * Usage: bun run state-check <path/to/.orchestration/<slug>/state.md>
 */
import { existsSync, readFileSync } from "node:fs"
import { parseArgs } from "../common.ts"

const ROWS = [
  { key: "deliverables", label: "deliverables" },
  { key: "builds", label: "builds" },
  { key: "review rounds", label: "review rounds" },
  { key: "subagent runs", label: "subagent runs" },
] as const

export function checkBudgetTable(markdown: string): { ok: boolean; missing: string[]; malformed: string[] } {
  const missing: string[] = []
  const malformed: string[] = []
  const lines = markdown.split(/\r?\n/)
  for (const row of ROWS) {
    const re = new RegExp(`^\\|\\s*${row.key}\\b`, "i")
    const line = lines.find((l) => re.test(l))
    if (!line) {
      missing.push(row.label)
      continue
    }
    const cells = line.split("|").map((c) => c.trim())
    // | unit | cap | used | remaining | → used is cells[3]
    const cap = cells[2] ?? ""
    const used = cells[3] ?? ""
    if (!/\d/.test(cap) || !/\d/.test(used)) malformed.push(`${row.label} (cap/used cells not numeric: "${cap}" / "${used}")`)
  }
  return { ok: missing.length === 0 && malformed.length === 0, missing, malformed }
}

function main() {
  const { values } = parseArgs()
  const path = values._?.[0] ?? process.argv.slice(2).find((a) => !a.startsWith("--"))
  if (!path) {
    console.error("usage: bun run state-check <path/to/state.md>")
    process.exit(2)
  }
  if (!existsSync(path)) {
    console.error(`state-check: not found: ${path}`)
    process.exit(2)
  }
  const result = checkBudgetTable(readFileSync(path, "utf8"))
  if (result.ok) {
    console.log(`budget table ok: ${path} (deliverables, builds, review rounds, subagent runs)`)
    return
  }
  if (result.missing.length) console.error(`missing budget rows: ${result.missing.join(", ")}`)
  if (result.malformed.length) console.error(`malformed budget rows: ${result.malformed.join("; ")}`)
  console.error("the budget table is mandatory at intake — see references/state-and-gates.md")
  process.exit(1)
}

if (import.meta.main) main()
