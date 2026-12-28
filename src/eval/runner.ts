/**
 * Point 3 — repo-specific eval runner.
 *
 * For every (model, task): checks out the task's `base` in a throwaway git
 * worktree, runs `opencode run --format json --auto --archived -m <model>`
 * with the task prompt, pulls the task's test files from `fix` afterwards
 * (the agent never sees them), runs the check command, and records pass/fail
 * plus tokens, duration, tool calls and diff size.
 *
 * Usage:
 *   bun run eval --model <provider/model>
 *   bun run eval --model <provider/model-a>,<provider/model-b> --tag typescript --limit 3
 *   bun run eval --model <provider/model> --task ahc-providers --keep
 */
import { appendFileSync, writeFileSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { RESULTS_DIR, ROOT, dateStr, ensureDir, fmtMs, fmtTokens, one, parseArgs } from "../common.ts"
import { loadTasks, filterTasks } from "./tasks.ts"
import type { HistoryRow, RunDetail, Task } from "./types.ts"
import { addWorktree, resolveCommit, sh } from "./worktree.ts"

export interface RunOptions {
  standalone?: boolean
  keep?: boolean
  runId?: string
  /** Override each task's `timeoutSeconds` (CLI `--timeout`, seconds). */
  timeoutSeconds?: number
  /** Override each task's `checkTimeoutSeconds` (CLI `--check-timeout`, seconds). */
  checkTimeoutSeconds?: number
}

/** Parse `opencode run --format json` line stream into tokens, tools, text and session id. */
export function parseOcJsonLines(stdout: string): {
  tokensIn: number
  tokensOut: number
  tokensReasoning: number
  toolCalls: number
  eventTypes: Record<string, number>
  text: string
  sessionId: string | null
} {
  let tokensIn = 0
  let tokensOut = 0
  let tokensReasoning = 0
  let toolCalls = 0
  const eventTypes: Record<string, number> = {}
  const texts: string[] = []
  let sessionId: string | null = null
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue
    let ev: any
    try {
      ev = JSON.parse(line)
    } catch {
      continue
    }
    const type = String(ev.type ?? "?")
    eventTypes[type] = (eventTypes[type] ?? 0) + 1
    if (typeof ev.sessionID === "string") sessionId = ev.sessionID
    const part = ev.part
    if (type === "tool_use" || part?.type === "tool") toolCalls += 1
    if (type === "text" && part?.text) texts.push(String(part.text))
    if (part?.type === "step-finish" && part.tokens) {
      tokensIn += Number(part.tokens.input ?? 0)
      tokensOut += Number(part.tokens.output ?? 0)
      tokensReasoning += Number(part.tokens.reasoning ?? 0)
    }
  }
  return { tokensIn, tokensOut, tokensReasoning, toolCalls, eventTypes, text: texts.join("\n"), sessionId }
}

/** Run one task against one model; returns the detailed result (never throws for agent/check failure). */
export async function runTask(model: string, task: Task, opts: RunOptions = {}): Promise<RunDetail> {
  const runId = opts.runId ?? `${dateStr()}-${Date.now().toString(36)}`
  const wt = await addWorktree(task.repo, task.base, task.id)
  let result: RunDetail
  try {
    const prompt = task.prompt
    const cmd = ["opencode", "run", "--format", "json", "--auto", "--archived", "--model", model]
    if (opts.standalone) cmd.push("--standalone")
    cmd.push(prompt)
    const timeoutSeconds = opts.timeoutSeconds ?? task.timeoutSeconds ?? 600
    const agent = await sh(cmd, { cwd: wt.dir, timeoutMs: timeoutSeconds * 1000 })
    const parsed = parseOcJsonLines(agent.stdout)

    // Pull the test files from the fix commit AFTER the agent has finished.
    if (task.testFiles?.length) {
      const sha = await resolveCommit(task.repo, task.testRef ?? task.fix)
      await sh(["git", "-C", wt.dir, "checkout", sha, "--", ...task.testFiles])
    }

    // Diff stats before the check runs (the check may itself touch files).
    const status = await sh(["git", "-C", wt.dir, "status", "--porcelain"])
    const changedPaths = status.stdout
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => l.slice(3).trim())
    const numstat = await sh(["git", "-C", wt.dir, "diff", "--numstat", "HEAD"])
    let additions = 0
    let deletions = 0
    for (const line of numstat.stdout.split("\n")) {
      const [add, del] = line.split("\t")
      if (add && add !== "-") additions += Number(add)
      if (del && del !== "-") deletions += Number(del)
    }

    const checkTimeoutSeconds = opts.checkTimeoutSeconds ?? task.checkTimeoutSeconds ?? 180
    const check = await sh(task.check, { cwd: wt.dir, timeoutMs: checkTimeoutSeconds * 1000 })
    const pass = check.exit === 0 && !check.timedOut

    result = {
      runId,
      ts: new Date().toISOString(),
      model,
      taskId: task.id,
      pass,
      checkExit: check.timedOut ? null : check.exit,
      agentExit: agent.timedOut ? null : agent.exit,
      timedOut: agent.timedOut,
      agentMs: Math.round(agent.ms),
      checkMs: Math.round(check.ms),
      durationMs: Math.round(agent.ms + check.ms),
      tokensIn: parsed.tokensIn,
      tokensOut: parsed.tokensOut,
      tokensReasoning: parsed.tokensReasoning,
      toolCalls: parsed.toolCalls,
      diffFiles: changedPaths.length,
      sessionId: parsed.sessionId,
      tags: task.tags ?? [],
      checkCmd: task.check,
      changedPaths: changedPaths.slice(0, 100),
      diffAdditions: additions,
      diffDeletions: deletions,
      eventTypes: parsed.eventTypes,
      finalText: parsed.text.slice(0, 2000),
      checkOutput: (check.stdout + "\n" + check.stderr).trim().slice(-2000),
      agentOutputTail: agent.stderr.trim().slice(-1000),
    }
  } finally {
    if (!opts.keep) await wt.remove()
    else console.log(`  kept worktree: ${wt.dir}`)
  }
  return result
}

function historyRow(r: RunDetail): HistoryRow {
  const { checkCmd, changedPaths, diffAdditions, diffDeletions, tokensReasoning, eventTypes, finalText, checkOutput, agentOutputTail, ...row } = r
  return row
}

async function main() {
  const { values, bools } = parseArgs()
  if (bools.has("help")) {
    console.log(
      "usage: bun run eval --model <provider/model>[,<provider/model>...] [--task <substr>]... [--tag <tag>]... [--limit N] [--runs N] [--keep] [--standalone] [--timeout N] [--dry-run]\n\n--model <provider/model> is required (or set EVAL_MODEL=<provider/model>[,<provider/model>...]).",
    )
    return
  }
  const modelsRaw = (values.model?.join(",") ?? process.env.EVAL_MODEL ?? "").trim()
  const models = modelsRaw.split(",").map((m) => m.trim()).filter(Boolean)
  if (models.length === 0) {
    console.error("no model given — pass --model <provider/model> (or set EVAL_MODEL)")
    process.exit(1)
  }
  const tasks = filterTasks(loadTasks(), {
    ids: values.task,
    tags: values.tag,
    limit: one(values, "limit") ? Number(one(values, "limit")) : undefined,
  })
  if (tasks.length === 0) {
    console.error(`no tasks matched (tasks dir: ${join(ROOT, "tasks")})`)
    process.exit(1)
  }
  const runs = Math.max(1, Number(one(values, "runs") ?? 1))
  const runId = one(values, "run-id") ?? `${dateStr()}-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`

  if (bools.has("dry-run")) {
    for (const m of models) for (const t of tasks) console.log(`would run ${m} × ${t.id} (base ${t.base})`)
    return
  }

  ensureDir(RESULTS_DIR)
  mkdirSync(join(RESULTS_DIR, "runs"), { recursive: true })
  const runFile = join(RESULTS_DIR, "runs", `${runId}.jsonl`)
  const historyFile = join(RESULTS_DIR, "history.jsonl")

  console.log(`run ${runId}: ${models.length} model(s) × ${tasks.length} task(s) × ${runs} run(s)\n`)
  for (const model of models) {
    let passed = 0
    let total = 0
    const modelStarted = performance.now()
    for (const task of tasks) {
      for (let i = 0; i < runs; i++) {
        process.stdout.write(`  ${model} × ${task.id} ... `)
        const r = await runTask(model, task, {
          keep: bools.has("keep"),
          standalone: bools.has("standalone"),
          runId,
          timeoutSeconds: one(values, "timeout") ? Number(one(values, "timeout")) : undefined,
          checkTimeoutSeconds: one(values, "check-timeout") ? Number(one(values, "check-timeout")) : undefined,
        })
        appendFileSync(runFile, JSON.stringify(r) + "\n")
        appendFileSync(historyFile, JSON.stringify(historyRow(r)) + "\n")
        total += 1
        if (r.pass) passed += 1
        console.log(
          `${r.pass ? "PASS" : "FAIL"}  ${fmtMs(r.durationMs)}  ${fmtTokens(r.tokensIn)}→${fmtTokens(r.tokensOut)}  tools=${r.toolCalls}  diff=${r.diffFiles}f`,
        )
      }
    }
    console.log(`→ ${model}: ${passed}/${total} passed (${((passed / total) * 100).toFixed(0)}%) in ${fmtMs(performance.now() - modelStarted)}\n`)
  }
}

if (import.meta.main) main()
