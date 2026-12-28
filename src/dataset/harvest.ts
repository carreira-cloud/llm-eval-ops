/**
 * Point 2 — harvest the session store into a flat, training-ready dataset.
 *
 * Reads OpenCode's SQLite session store (read-only) and the orchestration
 * ledger files, and writes `data/dataset.jsonl`: one record per session with
 * the task prompt, final answer, tool-call summary, tokens, diff size, role
 * (build / review / verifier) and — when one can be attributed — the review
 * verdict (accept / reject).
 *
 * Verdicts come from review text (`APPROVED` / `CHANGES_REQUESTED`) and are
 * attributed to build sessions by deliverable key (e.g. `D6`) inside the same
 * session family. This is a heuristic: `verdictSource` always names where it
 * came from, and nothing here changes the source data.
 */
import { Database } from "bun:sqlite"
import { mkdirSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join } from "node:path"
import { DATA_DIR, OPENCODE_DB, dateStr, ensureDir, one, parseArgs, projectsRoot, writeJsonl } from "../common.ts"

export type Role = "build" | "review" | "verifier" | "orchestrator" | "other"
export type Verdict = "accept" | "reject" | "pass" | "fail" | null

export interface SessionRecord {
  sessionId: string
  parentId: string | null
  rootId: string
  project: string
  title: string
  agent: string | null
  role: Role
  model: { providerID?: string; id?: string; variant?: string } | null
  modelLabel: string
  startedAt: string
  endedAt: string
  durationMs: number | null
  idleOutcome: string | null
  prompt: string
  finalText: string
  assistantTurns: number
  toolCalls: { total: number; ok: number; error: number; byName: Record<string, number> }
  tokens: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }
  cost: number
  diff: { files: number | null; additions: number | null; deletions: number | null }
  deliverableKey: string | null
  verdict: Verdict
  verdictSource: string | null
}

/** Classify an OpenCode agent name into a coarse role. */
export function classifyRole(agent: string | null): Role {
  if (!agent) return "other"
  const a = agent.toLowerCase()
  if (a.includes("review")) return "review"
  if (a.includes("verif") || a.includes("checker") || a.includes("evidence")) return "verifier"
  if (a.includes("orchestrat")) return "orchestrator"
  if (
    a.includes("build") ||
    a.includes("develop") ||
    a.includes("architect") ||
    a.includes("engineer") ||
    a.includes("devops") ||
    a.includes("prototyper") ||
    a.includes("sre") ||
    a === "general"
  )
    return "build"
  return "other"
}

/** Extract a deliverable key (`D6`, `D4b`, ...) from a session title, if present. */
export function deliverableKey(title: string): string | null {
  const m = title.match(/(?:^|[^A-Za-z0-9])(D\d+(?:[a-z]|\.[0-9]+)?)(?:[^A-Za-z0-9]|$)/i)
  return m ? m[1]!.toUpperCase() : null
}

/** Extract the last explicit review verdict from a list of text chunks. */
export function extractVerdict(role: Role, texts: string[]): { verdict: Verdict; source: string } {
  const joined = texts.join("\n")
  if (role === "review") {
    // Prefer the structured header the review prompts mandate (`VERDICT: …`);
    // fall back to the free-text heuristic only when the header is absent.
    const explicit = [...joined.matchAll(/VERDICT:\s*(APPROVED|CHANGES_REQUESTED)\b/g)]
    const explicitLast = explicit.at(-1)?.[1]
    if (explicitLast === "APPROVED") return { verdict: "accept", source: "review-verdict:APPROVED" }
    if (explicitLast === "CHANGES_REQUESTED") return { verdict: "reject", source: "review-verdict:CHANGES_REQUESTED" }
    const matches = [...joined.matchAll(/\b(APPROVED|CHANGES_REQUESTED)\b/g)]
    const last = matches.at(-1)?.[1]
    if (last === "APPROVED") return { verdict: "accept", source: "review-text:APPROVED" }
    if (last === "CHANGES_REQUESTED") return { verdict: "reject", source: "review-text:CHANGES_REQUESTED" }
  }
  if (role === "verifier") {
    const matches = [...joined.matchAll(/\bGate\b[^\n]{0,40}?\b(PASS|FAIL)\b/gi)]
    const last = matches.at(-1)?.[1]?.toUpperCase()
    if (last === "PASS") return { verdict: "pass", source: "verifier-text:PASS" }
    if (last === "FAIL") return { verdict: "fail", source: "verifier-text:FAIL" }
  }
  return { verdict: null, source: "" }
}

interface RawSession {
  id: string
  parent_id: string | null
  directory: string
  title: string | null
  agent: string | null
  model: string | null
  cost: number
  tokens_input: number
  tokens_output: number
  tokens_reasoning: number
  tokens_cache_read: number
  tokens_cache_write: number
  summary_additions: number | null
  summary_deletions: number | null
  summary_files: number | null
  time_created: number
  time_updated: number
  idle_outcome: string | null
}

/** Collect recent orchestration state.md files (used for cross-checking). */
function orchestrationLedgers(root = projectsRoot()): string[] {
  const out: string[] = []
  try {
    for (const project of readdirSync(root)) {
      const dir = join(root, project, ".orchestration")
      if (!existsSync(dir)) continue
      for (const plan of readdirSync(dir)) {
        const state = join(dir, plan, "state.md")
        try {
          if (statSync(state).isFile()) out.push(state)
        } catch {
          /* plan dir without state.md */
        }
      }
    }
  } catch {
    /* root unreadable: fine */
  }
  return out
}

export interface HarvestResult {
  records: SessionRecord[]
  stats: {
    sessions: number
    reviewVerdicts: number
    linkedBuilds: number
    since: string | null
    ledgers: number
  }
}

/**
 * Harvest sessions from the OpenCode store.
 * @param opts.sinceDays only include sessions touched in the last N days (0 = all)
 * @param opts.limit cap on sessions (newest first)
 */
export function harvest(opts: { sinceDays?: number; limit?: number; root?: string } = {}): HarvestResult {
  if (!existsSync(OPENCODE_DB)) throw new Error(`opencode DB not found: ${OPENCODE_DB}`)
  const db = new Database(OPENCODE_DB, { readonly: true })
  const sinceMs = opts.sinceDays && opts.sinceDays > 0 ? Date.now() - opts.sinceDays * 86_400_000 : 0

  // 1. Sessions (newest first).
  const sessions = db
    .query(
      `select id, parent_id, directory, title, agent, model, cost,
              tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
              summary_additions, summary_deletions, summary_files,
              time_created, time_updated, idle_outcome
       from session_v2
       where time_updated >= ?
       order by time_updated desc
       ${opts.limit ? "limit ?" : ""}`,
    )
    .all(...(opts.limit ? [sinceMs, opts.limit] : [sinceMs])) as RawSession[]
  db.close()

  // 2. First user message per session (the task prompt).
  const userDb = new Database(OPENCODE_DB, { readonly: true })
  const firstUser = new Map<string, { seq: number; text: string }>()
  for (const row of userDb
    .query(
      `select m.session_id, m.seq, m.data
       from session_message m
       where m.type = 'user' and m.session_id in (select value from json_each(?))`,
    )
    .all(JSON.stringify(sessions.map((s) => s.id))) as { session_id: string; seq: number; data: string }[]) {
    const cur = firstUser.get(row.session_id)
    if (!cur || row.seq < cur.seq) {
      try {
        firstUser.set(row.session_id, { seq: row.seq, text: String(JSON.parse(row.data).text ?? "") })
      } catch {
        /* malformed message row */
      }
    }
  }

  // 3. Assistant message counts per session.
  const turns = new Map<string, number>()
  for (const row of userDb
    .query(
      `select session_id, count(*) c from session_message
       where type = 'assistant' and session_id in (select value from json_each(?)) group by session_id`,
    )
    .all(JSON.stringify(sessions.map((s) => s.id))) as { session_id: string; c: number }[])
    turns.set(row.session_id, row.c)

  // 4. Last assistant text per session + all text chunks for verdict extraction.
  const lastText = new Map<string, string>()
  const reviewTexts = new Map<string, string[]>()
  for (const row of userDb
    .query(
      `select p.session_id, p.data, p.time_updated from session_part p
       join session_message m on m.id = p.message_id
       where p.type = 'text' and m.type = 'assistant'
         and p.session_id in (select value from json_each(?))
       order by p.time_updated asc`,
    )
    .all(JSON.stringify(sessions.map((s) => s.id))) as { session_id: string; data: string; time_updated: number }[]) {
    let text = ""
    try {
      text = String(JSON.parse(row.data).text ?? "")
    } catch {
      continue
    }
    if (!text) continue
    lastText.set(row.session_id, text)
    const arr = reviewTexts.get(row.session_id)
    if (arr) arr.push(text)
    else reviewTexts.set(row.session_id, [text])
  }

  // 5. Tool call summary per session.
  const tools = new Map<string, SessionRecord["toolCalls"]>()
  for (const row of userDb
    .query(
      `select p.session_id, p.data from session_part p
       where p.type = 'tool' and p.session_id in (select value from json_each(?))`,
    )
    .all(JSON.stringify(sessions.map((s) => s.id))) as { session_id: string; data: string }[]) {
    let parsed: any
    try {
      parsed = JSON.parse(row.data)
    } catch {
      continue
    }
    const acc = tools.get(row.session_id) ?? { total: 0, ok: 0, error: 0, byName: {} }
    acc.total += 1
    const status = parsed.state?.status
    if (status === "error") acc.error += 1
    else if (status === "completed") acc.ok += 1
    const name = String(parsed.name ?? "unknown")
    acc.byName[name] = (acc.byName[name] ?? 0) + 1
    tools.set(row.session_id, acc)
  }
  userDb.close()

  // 6. Build records, then link build sessions to sibling review verdicts.
  const byId = new Map(sessions.map((s) => [s.id, s]))
  const rootOf = (id: string): string => {
    let cur = byId.get(id)
    const seen = new Set<string>()
    while (cur?.parent_id && byId.has(cur.parent_id) && !seen.has(cur.parent_id)) {
      seen.add(cur.parent_id)
      cur = byId.get(cur.parent_id)
    }
    return cur?.id ?? id
  }

  const records: SessionRecord[] = sessions.map((s) => {
    let model: SessionRecord["model"] = null
    try {
      model = s.model ? JSON.parse(s.model) : null
    } catch {
      model = null
    }
    const role = classifyRole(s.agent)
    const texts = reviewTexts.get(s.id) ?? []
    const { verdict, source } = extractVerdict(role, texts)
    const startedAt = new Date(s.time_created).toISOString()
    const endedAt = new Date(s.time_updated).toISOString()
    return {
      sessionId: s.id,
      parentId: s.parent_id,
      rootId: rootOf(s.id),
      project: s.directory,
      title: s.title ?? "",
      agent: s.agent,
      role,
      model,
      modelLabel: model ? `${model.providerID ?? "?"}/${model.id ?? "?"}` : "unknown",
      startedAt,
      endedAt,
      durationMs: Math.max(0, s.time_updated - s.time_created),
      idleOutcome: s.idle_outcome,
      prompt: (firstUser.get(s.id)?.text ?? "").slice(0, 4000),
      finalText: (lastText.get(s.id) ?? "").slice(0, 4000),
      assistantTurns: turns.get(s.id) ?? 0,
      toolCalls: tools.get(s.id) ?? { total: 0, ok: 0, error: 0, byName: {} },
      tokens: {
        input: s.tokens_input ?? 0,
        output: s.tokens_output ?? 0,
        reasoning: s.tokens_reasoning ?? 0,
        cacheRead: s.tokens_cache_read ?? 0,
        cacheWrite: s.tokens_cache_write ?? 0,
      },
      cost: s.cost ?? 0,
      diff: {
        files: s.summary_files,
        additions: s.summary_additions,
        deletions: s.summary_deletions,
      },
      deliverableKey: deliverableKey(s.title ?? ""),
      verdict,
      verdictSource: verdict ? source : null,
    }
  })

  // Attribute the latest review verdict per (root family, deliverable key) to build sessions.
  const reviewByKey = new Map<string, { verdict: Verdict; at: string; sessionId: string }>()
  for (const r of records) {
    if (r.role !== "review" || !r.verdict || !r.deliverableKey) continue
    const key = `${r.rootId}:${r.deliverableKey}`
    const prev = reviewByKey.get(key)
    if (!prev || r.endedAt > prev.at) reviewByKey.set(key, { verdict: r.verdict, at: r.endedAt, sessionId: r.sessionId })
  }
  for (const r of records) {
    if (r.role !== "build" || !r.deliverableKey) continue
    const hit = reviewByKey.get(`${r.rootId}:${r.deliverableKey}`)
    if (hit && hit.at >= r.startedAt) {
      r.verdict = hit.verdict
      r.verdictSource = `sibling-review:${hit.sessionId}`
    }
  }

  const ledgers = orchestrationLedgers(opts.root)
  return {
    records,
    stats: {
      sessions: records.length,
      reviewVerdicts: records.filter((r) => r.role === "review" && r.verdict).length,
      linkedBuilds: records.filter((r) => r.role === "build" && r.verdictSource?.startsWith("sibling-review")).length,
      since: sinceMs ? new Date(sinceMs).toISOString() : null,
      ledgers: ledgers.length,
    },
  }
}

function main() {
  const { values } = parseArgs()
  const sinceDays = Number(one(values, "since-days") ?? 0)
  const limit = one(values, "limit") ? Number(one(values, "limit")) : undefined
  const root = one(values, "root")
  const result = harvest({ sinceDays, limit, root })
  ensureDir(DATA_DIR)
  writeJsonl(join(DATA_DIR, "dataset.jsonl"), result.records)
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(
    join(DATA_DIR, "dataset.meta.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), ...result.stats }, null, 2) + "\n",
  )
  const byRole: Record<string, number> = {}
  const byModel: Record<string, number> = {}
  for (const r of result.records) {
    byRole[r.role] = (byRole[r.role] ?? 0) + 1
    byModel[r.modelLabel] = (byModel[r.modelLabel] ?? 0) + 1
  }
  console.log(`dataset → data/dataset.jsonl (${result.records.length} sessions, ${dateStr()})`)
  console.log(`  roles: ${JSON.stringify(byRole)}`)
  console.log(`  review verdicts: ${result.stats.reviewVerdicts}, build sessions linked to a verdict: ${result.stats.linkedBuilds}`)
  console.log(`  top models: ${Object.entries(byModel).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([m, c]) => `${m}=${c}`).join(", ")}`)
}

if (import.meta.main) main()
