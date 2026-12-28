/**
 * Verify that every task in `tasks/` is well-formed:
 *   - the check FAILS at `base` (after pulling `testFiles` from `fix`), and
 *   - the check PASSES at `fix`.
 *
 * This catches broken tasks before an expensive eval run: a task that passes
 * at base is vacuous, and one that fails at fix is unachievable.
 *
 * Usage: bun run eval:verify [--task <substr>]
 */
import { RESULTS_DIR, ensureDir, fmtMs, one, parseArgs } from "../common.ts"
import { loadTasks, filterTasks } from "./tasks.ts"
import type { Task } from "./types.ts"
import { addWorktree, resolveCommit, sh } from "./worktree.ts"

interface Verdict {
  id: string
  baseFails: boolean
  fixPasses: boolean
  ok: boolean
  baseExit: number | null
  fixExit: number | null
  ms: number
  detail: string
}

async function verifyTask(task: Task): Promise<Verdict> {
  const started = performance.now()
  const timeout = (task.checkTimeoutSeconds ?? 180) * 1000
  // base + testFiles from fix → must FAIL
  const baseWt = await addWorktree(task.repo, task.base, `${task.id}-base`)
  let baseExit: number | null = null
  let baseDetail = ""
  try {
    if (task.testFiles?.length) {
      const sha = await resolveCommit(task.repo, task.testRef ?? task.fix)
      await sh(["git", "-C", baseWt.dir, "checkout", sha, "--", ...task.testFiles])
    }
    const r = await sh(task.check, { cwd: baseWt.dir, timeoutMs: timeout })
    baseExit = r.timedOut ? null : r.exit
    baseDetail = (r.stdout + r.stderr).trim().slice(-600)
  } finally {
    await baseWt.remove()
  }
  // fix → must PASS
  const fixWt = await addWorktree(task.repo, task.fix, `${task.id}-fix`)
  let fixExit: number | null = null
  let fixDetail = ""
  try {
    const r = await sh(task.check, { cwd: fixWt.dir, timeoutMs: timeout })
    fixExit = r.timedOut ? null : r.exit
    fixDetail = (r.stdout + r.stderr).trim().slice(-600)
  } finally {
    await fixWt.remove()
  }
  const baseFails = baseExit !== 0 // non-zero or timeout counts as "fails"
  const fixPasses = fixExit === 0
  return {
    id: task.id,
    baseFails,
    fixPasses,
    ok: baseFails && fixPasses,
    baseExit,
    fixExit,
    ms: Math.round(performance.now() - started),
    detail: fixPasses ? "" : fixDetail,
  }
}

async function main() {
  const { values } = parseArgs()
  const tasks = filterTasks(loadTasks(), { ids: values.task })
  if (tasks.length === 0) {
    console.error("no tasks matched")
    process.exit(1)
  }
  let bad = 0
  const rows: Verdict[] = []
  for (const task of tasks) {
    process.stdout.write(`  verify ${task.id} ... `)
    const v = await verifyTask(task)
    rows.push(v)
    console.log(
      `${v.ok ? "OK" : "BROKEN"}  base=${v.baseExit ?? "timeout"} fix=${v.fixExit ?? "timeout"}  ${fmtMs(v.ms)}${v.ok ? "" : "  " + v.detail.split("\n")[0]}`,
    )
    if (!v.ok) bad += 1
  }
  ensureDir(RESULTS_DIR)
  await Bun.write(`${RESULTS_DIR}/task-verify.json`, JSON.stringify(rows, null, 2) + "\n")
  console.log(`\n${rows.length - bad}/${rows.length} tasks valid → ${RESULTS_DIR}/task-verify.json`)
  if (bad > 0) process.exit(1)
}

if (import.meta.main) main()
