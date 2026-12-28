/** Git worktree helpers: an isolated checkout per task run, cleaned up afterwards. */
import { existsSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

export interface Worktree {
  dir: string
  remove: () => Promise<void>
}

/** Run a command and collect exit code, stdout and stderr. */
export async function sh(
  cmd: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<{ exit: number; stdout: string; stderr: string; timedOut: boolean; ms: number }> {
  const started = performance.now()
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
  })
  let timedOut = false
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        timedOut = true
        try {
          proc.kill("SIGTERM")
        } catch {
          /* already gone */
        }
        setTimeout(() => {
          try {
            proc.kill("SIGKILL")
          } catch {
            /* already gone */
          }
        }, 5000)
      }, opts.timeoutMs)
    : undefined
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  const exit = await proc.exited
  if (timer) clearTimeout(timer)
  return { exit, stdout, stderr, timedOut, ms: performance.now() - started }
}

/** Resolve a commit-ish to its full sha in `repo`. */
export async function resolveCommit(repo: string, ref: string): Promise<string> {
  const r = await sh(["git", "-C", repo, "rev-parse", "--verify", `${ref}^{commit}`])
  if (r.exit !== 0) throw new Error(`cannot resolve ${ref} in ${repo}: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

/**
 * Create a detached worktree of `repo` at `ref` under the temp dir.
 * Symlinks the repo's `node_modules` (if any) so test runners work without reinstall.
 */
export async function addWorktree(repo: string, ref: string, label: string): Promise<Worktree> {
  const sha = await resolveCommit(repo, ref)
  const dir = join(tmpdir(), "llm-eval-ops", `${label}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e5).toString(36)}`)
  const r = await sh(["git", "-C", repo, "worktree", "add", "--detach", dir, sha])
  if (r.exit !== 0) throw new Error(`worktree add failed: ${r.stderr.trim()}`)
  const nm = join(repo, "node_modules")
  if (existsSync(nm)) {
    try {
      symlinkSync(nm, join(dir, "node_modules"), "dir")
    } catch {
      /* best effort */
    }
  }
  const remove = async () => {
    const rm = await sh(["git", "-C", repo, "worktree", "remove", "--force", dir])
    if (rm.exit !== 0) await sh(["rm", "-rf", dir])
    await sh(["git", "-C", repo, "worktree", "prune"])
  }
  return { dir, remove }
}
