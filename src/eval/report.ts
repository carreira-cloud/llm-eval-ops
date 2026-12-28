/**
 * Report over `results/history.jsonl`: pass matrix per model × task, pass@1
 * per model, average duration/tokens, and tag breakdown.
 *
 * Usage: bun run eval:report [--all] [--out results/report.md]
 *   default: latest run per (model, task); --all: use every row.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { RESULTS_DIR, dateStr, ensureDir, fmtMs, fmtTokens, one, parseArgs, readJsonl } from "../common.ts"
import type { HistoryRow } from "./types.ts"

interface Cell {
  pass: boolean
  ts: string
  durationMs: number
  tokensIn: number
  tokensOut: number
  toolCalls: number
  sessionId: string | null
}

function pickLatest(rows: HistoryRow[], all: boolean): Map<string, Map<string, Cell>> {
  const perModel = new Map<string, Map<string, Cell>>()
  for (const r of rows) {
    const m = perModel.get(r.model) ?? new Map<string, Cell>()
    perModel.set(r.model, m)
    const prev = m.get(r.taskId)
    if (all && prev) {
      // keep pass if any run passed? For --all mode aggregate pass rate by average of booleans.
      ;(prev as any).__passes = ((prev as any).__passes ?? (prev.pass ? 1 : 0)) + (r.pass ? 1 : 0)
      ;(prev as any).__runs = ((prev as any).__runs ?? 1) + 1
      prev.pass = (prev as any).__passes / (prev as any).__runs >= 0.5
      continue
    }
    if (!prev || r.ts > prev.ts) {
      m.set(r.taskId, {
        pass: r.pass,
        ts: r.ts,
        durationMs: r.durationMs,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        toolCalls: r.toolCalls,
        sessionId: r.sessionId,
      })
    }
  }
  return perModel
}

function main() {
  const { values, bools } = parseArgs()
  const historyPath = join(RESULTS_DIR, "history.jsonl")
  if (!existsSync(historyPath)) {
    console.error("no results yet — run `bun run eval --model ...` first")
    process.exit(1)
  }
  const rows = readJsonl<HistoryRow>(historyPath)
  if (rows.length === 0) {
    console.error("history is empty")
    process.exit(1)
  }
  const latest = pickLatest(rows, bools.has("all"))
  const models = [...latest.keys()]
  const taskIds = [...new Set(rows.map((r) => r.taskId))].sort()

  const lines: string[] = []
  lines.push(`# Eval report — ${dateStr()} (${bools.has("all") ? "all runs" : "latest per model/task"})`)
  lines.push("")
  lines.push("## Pass matrix (P = pass, . = fail)")
  lines.push("")
  lines.push(`| task | ${models.join(" | ")} |`)
  lines.push(`| --- | ${models.map(() => ":---:").join(" | ")} |`)
  for (const t of taskIds) {
    const cells = models.map((m) => {
      const c = latest.get(m)?.get(t)
      return c ? (c.pass ? "P" : ".") : "—"
    })
    lines.push(`| ${t} | ${cells.join(" | ")} |`)
  }
  lines.push("")
  lines.push("## Summary per model")
  lines.push("")
  lines.push("| model | pass@1 | tasks | avg duration | avg tokens in | avg tokens out | avg tool calls |")
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |")
  for (const m of models) {
    const cells = [...(latest.get(m)?.values() ?? [])]
    if (cells.length === 0) continue
    const passed = cells.filter((c) => c.pass).length
    const avg = (f: (c: Cell) => number) => cells.reduce((a, c) => a + f(c), 0) / cells.length
    lines.push(
      `| ${m} | ${((passed / cells.length) * 100).toFixed(0)}% (${passed}/${cells.length}) | ${cells.length} | ${fmtMs(avg((c) => c.durationMs))} | ${fmtTokens(avg((c) => c.tokensIn))} | ${fmtTokens(avg((c) => c.tokensOut))} | ${avg((c) => c.toolCalls).toFixed(1)} |`,
    )
  }

  // Tag breakdown (latest per model/task).
  const tags = new Map<string, { passed: number; total: number }>()
  const rowByKey = new Map<string, HistoryRow>()
  for (const r of rows) {
    const key = `${r.model}\u0000${r.taskId}`
    const prev = rowByKey.get(key)
    if (!prev || r.ts > prev.ts) rowByKey.set(key, r)
  }
  for (const r of rowByKey.values()) {
    for (const tag of r.tags ?? []) {
      const g = tags.get(tag) ?? { passed: 0, total: 0 }
      g.total += 1
      if (r.pass) g.passed += 1
      tags.set(tag, g)
    }
  }
  if (tags.size > 0) {
    lines.push("")
    lines.push("## Pass rate by tag (latest per model/task)")
    lines.push("")
    lines.push("| tag | passed | total | rate |")
    lines.push("| --- | ---: | ---: | ---: |")
    for (const [tag, g] of [...tags.entries()].sort()) {
      lines.push(`| ${tag} | ${g.passed} | ${g.total} | ${((g.passed / g.total) * 100).toFixed(0)}% |`)
    }
  }
  const md = lines.join("\n") + "\n"
  // Machine-readable summary for dashboards (the TUI panel reads this file).
  const summary = models.map((m) => {
    const cells = [...(latest.get(m)?.values() ?? [])]
    const passed = cells.filter((c) => c.pass).length
    const avg = (f: (c: Cell) => number) => (cells.length ? cells.reduce((a, c) => a + f(c), 0) / cells.length : 0)
    return {
      model: m,
      tasks: cells.length,
      passed,
      passRate: cells.length ? passed / cells.length : 0,
      avgDurationMs: Math.round(avg((c) => c.durationMs)),
      avgTokensIn: Math.round(avg((c) => c.tokensIn)),
      avgTokensOut: Math.round(avg((c) => c.tokensOut)),
      avgToolCalls: Number(avg((c) => c.toolCalls).toFixed(1)),
    }
  })
  const matrix: Record<string, Record<string, boolean | null>> = {}
  for (const t of taskIds) {
    matrix[t] = {}
    for (const m of models) {
      const c = latest.get(m)?.get(t)
      matrix[t][m] = c ? c.pass : null
    }
  }
  ensureDir(RESULTS_DIR)
  writeFileSync(
    join(RESULTS_DIR, "report.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), mode: bools.has("all") ? "all" : "latest", models: summary, matrix, tags: Object.fromEntries(tags) }, null, 2) + "\n",
  )
  const out = one(values, "out")
  if (out) {
    ensureDir(join(RESULTS_DIR))
    writeFileSync(out, md)
    console.log(md)
    console.log(`written → ${out}`)
  } else {
    console.log(md)
    ensureDir(RESULTS_DIR)
    writeFileSync(join(RESULTS_DIR, "report.md"), md)
  }
}

if (import.meta.main) main()
