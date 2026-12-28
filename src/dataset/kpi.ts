/**
 * KPIs over the harvested dataset and the orchestration ledgers.
 *
 * Answers: which model/agent is burning tokens, what is the reviewer's
 * accept rate, how many builds and review rounds does a deliverable cost.
 * Writes `data/kpi.md` and prints the tables.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DATA_DIR, ROOT, dateStr, ensureDir, fmtTokens, parseArgs, projectsRoot, readJsonl } from "../common.ts"
import type { SessionRecord } from "./harvest.ts"

export interface OrchestrationPlanKpi {
  plan: string
  deliverables: number
  builds: number
  reviewRounds: number
  subagentRuns: number
}

/** Parse the budget table of an orchestration `state.md` into counts (best effort). */
export function parseOrchestrationState(text: string): OrchestrationPlanKpi | null {
  const pick = (rowLabel: RegExp): number => {
    for (const line of text.split("\n")) {
      if (!rowLabel.test(line)) continue
      const cells = line.split("|").map((c) => c.trim())
      // | unit | cap | used | remaining |
      const used = cells[3] ?? ""
      const m = used.match(/\d+/)
      if (m) return Number(m[0])
    }
    return 0
  }
  const deliverables = pick(/^\|\s*deliverables\b/i)
  const builds = pick(/^\|\s*builds\b/i)
  const reviewRounds = pick(/^\|\s*review rounds\b/i)
  const subagentRuns = pick(/^\|\s*subagent runs\b/i)
  if (!deliverables && !builds && !reviewRounds) return null
  return { plan: "", deliverables, builds, reviewRounds, subagentRuns }
}

/** Walk `<root>/<project>/.orchestration/<plan>/state.md` and parse each. */
export function collectOrchestrationKpis(root = projectsRoot()): OrchestrationPlanKpi[] {
  const out: OrchestrationPlanKpi[] = []
  let projects: string[] = []
  try {
    projects = readdirSync(root)
  } catch {
    return out
  }
  for (const project of projects) {
    const dir = join(root, project, ".orchestration")
    if (!existsSync(dir)) continue
    for (const plan of readdirSync(dir)) {
      const state = join(dir, plan, "state.md")
      if (!existsSync(state)) continue
      try {
        const parsed = parseOrchestrationState(readFileSync(state, "utf8"))
        if (parsed) out.push({ ...parsed, plan: `${project}/${plan}` })
      } catch {
        /* skip unreadable ledger */
      }
    }
  }
  return out
}

export interface ModelKpi {
  model: string
  role: string
  sessions: number
  tokensIn: number
  tokensOut: number
  costUsd: number
  toolCalls: number
  toolErrorRate: number
  failedIdle: number
}

/** Aggregate session records per (model, role). */
export function aggregateByModel(records: SessionRecord[]): ModelKpi[] {
  const groups = new Map<string, ModelKpi>()
  for (const r of records) {
    const key = `${r.modelLabel}\u0000${r.role}`
    const g = groups.get(key) ?? {
      model: r.modelLabel,
      role: r.role,
      sessions: 0,
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      toolCalls: 0,
      toolErrorRate: 0,
      failedIdle: 0,
    }
    g.sessions += 1
    g.tokensIn += r.tokens.input
    g.tokensOut += r.tokens.output
    g.costUsd += r.cost
    g.toolCalls += r.toolCalls.total
    g.toolErrorRate += r.toolCalls.error
    if (r.idleOutcome === "failed") g.failedIdle += 1
    groups.set(key, g)
  }
  const out = [...groups.values()]
  for (const g of out) g.toolErrorRate = g.toolCalls ? g.toolErrorRate / g.toolCalls : 0
  return out.sort((a, b) => b.tokensIn - a.tokensIn)
}

export interface ReviewKpi {
  model: string
  approved: number
  changesRequested: number
  approvalRate: number
}

/** Reviewer accept rate per model, from review sessions with a parsed verdict. */
export function aggregateReviews(records: SessionRecord[]): ReviewKpi[] {
  const groups = new Map<string, { approved: number; changesRequested: number }>()
  for (const r of records) {
    if (r.role !== "review" || !r.verdict) continue
    const g = groups.get(r.modelLabel) ?? { approved: 0, changesRequested: 0 }
    if (r.verdict === "accept") g.approved += 1
    if (r.verdict === "reject") g.changesRequested += 1
    groups.set(r.modelLabel, g)
  }
  return [...groups.entries()]
    .map(([model, g]) => ({
      model,
      ...g,
      approvalRate: g.approved + g.changesRequested ? g.approved / (g.approved + g.changesRequested) : 0,
    }))
    .sort((a, b) => b.approved + b.changesRequested - (a.approved + a.changesRequested))
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`
}

function main() {
  const { values, bools } = parseArgs()
  const datasetPath = join(DATA_DIR, "dataset.jsonl")
  if (!existsSync(datasetPath)) {
    console.error("no dataset yet — run `bun run dataset` first")
    process.exit(1)
  }
  const records = readJsonl<SessionRecord>(datasetPath)
  const models = aggregateByModel(records)
  const reviews = aggregateReviews(records)
  const plans = collectOrchestrationKpis()
  const rootDir = values["root"]?.[0] ?? projectsRoot()
  const plansWithRoot = rootDir === projectsRoot() ? plans : collectOrchestrationKpis(rootDir)

  const lines: string[] = []
  lines.push(`# LLM eval-ops KPIs — ${dateStr()}`)
  lines.push("")
  lines.push(`Sessions in dataset: **${records.length}**`)
  lines.push("")
  lines.push("## Token use by model and role")
  lines.push("")
  lines.push("| model | role | sessions | tokens in | tokens out | cost USD | tool calls | tool error rate | failed idle |")
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
  for (const m of models.slice(0, 25)) {
    lines.push(
      `| ${m.model} | ${m.role} | ${m.sessions} | ${fmtTokens(m.tokensIn)} | ${fmtTokens(m.tokensOut)} | ${m.costUsd.toFixed(3)} | ${m.toolCalls} | ${pct(m.toolErrorRate)} | ${m.failedIdle} |`,
    )
  }
  lines.push("")
  lines.push("## Reviewer acceptance (from review text verdicts)")
  lines.push("")
  lines.push("| reviewer model | approved | changes requested | approval rate |")
  lines.push("| --- | ---: | ---: | ---: |")
  for (const r of reviews) lines.push(`| ${r.model} | ${r.approved} | ${r.changesRequested} | ${pct(r.approvalRate)} |`)
  lines.push("")
  lines.push("## Orchestration cost per deliverable (from `.orchestration/*/state.md`)")
  lines.push("")
  lines.push("| plan | deliverables | builds | review rounds | subagent runs | builds/deliv | rounds/deliv |")
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |")
  for (const p of plansWithRoot.sort((a, b) => b.deliverables - a.deliverables).slice(0, 30)) {
    const bd = p.deliverables ? (p.builds / p.deliverables).toFixed(1) : "-"
    const rd = p.deliverables ? (p.reviewRounds / p.deliverables).toFixed(1) : "-"
    lines.push(`| ${p.plan} | ${p.deliverables} | ${p.builds} | ${p.reviewRounds} | ${p.subagentRuns} | ${bd} | ${rd} |`)
  }
  const totals = plansWithRoot.reduce(
    (acc, p) => {
      acc.deliverables += p.deliverables
      acc.builds += p.builds
      acc.reviewRounds += p.reviewRounds
      acc.subagentRuns += p.subagentRuns
      return acc
    },
    { deliverables: 0, builds: 0, reviewRounds: 0, subagentRuns: 0 },
  )
  const median = (xs: number[]): number | null => {
    const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y)
    if (a.length === 0) return null
    const mid = Math.floor(a.length / 2)
    return a.length % 2 === 1 ? a[mid]! : (a[mid - 1]! + a[mid]!) / 2
  }
  const withDeliv = plansWithRoot.filter((p) => p.deliverables > 0)
  const medians = {
    samples: withDeliv.length,
    runsPerDeliverable: median(withDeliv.map((p) => p.subagentRuns / p.deliverables)),
    buildsPerDeliverable: median(withDeliv.map((p) => p.builds / p.deliverables)),
    reviewRoundsPerDeliverable: median(withDeliv.map((p) => p.reviewRounds / p.deliverables)),
  }
  if (totals.deliverables > 0) {
    lines.push("")
    lines.push(
      `**Totals across ${plansWithRoot.length} ledgers**: ${totals.deliverables} deliverables, ${totals.builds} builds (${(totals.builds / totals.deliverables).toFixed(2)}/deliv), ${totals.reviewRounds} review rounds (${(totals.reviewRounds / totals.deliverables).toFixed(2)}/deliv), ${totals.subagentRuns} subagent runs (${(totals.subagentRuns / totals.deliverables).toFixed(1)}/deliv).`,
    )
    lines.push("")
    lines.push(
      `**Medians (n=${medians.samples} plans with deliverables)**: runs/D ${medians.runsPerDeliverable == null ? "-" : medians.runsPerDeliverable.toFixed(1)}, builds/D ${medians.buildsPerDeliverable == null ? "-" : medians.buildsPerDeliverable.toFixed(2)}, review rounds/D ${medians.reviewRoundsPerDeliverable == null ? "-" : medians.reviewRoundsPerDeliverable.toFixed(2)}.`,
    )
  }
  const md = lines.join("\n") + "\n"
  const json = {
    generatedAt: new Date().toISOString(),
    sessions: records.length,
    models: models.slice(0, 40),
    reviews,
    orchestration: {
      plans: plansWithRoot.map((p) => ({
        ...p,
        buildsPerDeliverable: p.deliverables ? p.builds / p.deliverables : null,
        reviewRoundsPerDeliverable: p.deliverables ? p.reviewRounds / p.deliverables : null,
      })),
      totals: {
        ...totals,
        buildsPerDeliverable: totals.deliverables ? totals.builds / totals.deliverables : null,
        reviewRoundsPerDeliverable: totals.deliverables ? totals.reviewRounds / totals.deliverables : null,
      },
      medians,
    },
  }
  ensureDir(DATA_DIR)
  writeFileSync(join(DATA_DIR, "kpi.json"), JSON.stringify(json, null, 2) + "\n")
  if (!bools.has("print")) {
    writeFileSync(join(DATA_DIR, "kpi.md"), md)
    console.log(md)
    console.log(`\nwritten → ${join(DATA_DIR, "kpi.md")} + data/kpi.json`)
  } else {
    console.log(md)
  }
}

if (import.meta.main) main()
