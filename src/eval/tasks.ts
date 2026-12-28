/** Load and validate eval task definitions from `tasks/*.json`. */
import { readdirSync, readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { TASKS_DIR, expandPath } from "../common.ts"
import type { Task } from "./types.ts"

/** Validate a parsed task object and throw with a readable message on the first problem. */
export function validateTask(t: any, source: string): Task {
  const need = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`${source}: ${msg}`)
  }
  need(typeof t?.id === "string" && /^[a-z0-9][a-z0-9.-]*$/.test(t.id), "id must be kebab-case")
  need(typeof t.repo === "string" && t.repo.length > 0, "repo is required (absolute path or ${PROJECTS_ROOT}/repo)")
  const repo = expandPath(t.repo)
  need(repo.startsWith("/"), `repo must be absolute after expansion (got "${repo}" from "${t.repo}"; set PROJECTS_ROOT)`)
  t.repo = repo
  need(typeof t.base === "string" && t.base.length > 0, "base commit-ish required")
  need(typeof t.fix === "string" && t.fix.length > 0, "fix commit-ish required")
  need(typeof t.prompt === "string" && t.prompt.length > 20, "prompt required (>=20 chars)")
  need(Array.isArray(t.check) && t.check.length > 0 && t.check.every((c: unknown) => typeof c === "string"), "check must be a non-empty argv array")
  need(t.testFiles === undefined || Array.isArray(t.testFiles), "testFiles must be an array")
  return t as Task
}

/** Load every task file in `dir` (sorted by id). */
export function loadTasks(dir: string = TASKS_DIR): Task[] {
  if (!existsSync(dir)) return []
  const tasks: Task[] = []
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const path = join(dir, file)
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"))
    } catch (err) {
      throw new Error(`${path}: invalid JSON (${(err as Error).message})`)
    }
    tasks.push(validateTask(parsed, path))
  }
  const ids = new Set<string>()
  for (const t of tasks) {
    if (ids.has(t.id)) throw new Error(`duplicate task id: ${t.id}`)
    ids.add(t.id)
  }
  return tasks
}

/** Filter tasks by id substrings, tags, and limit. */
export function filterTasks(
  tasks: Task[],
  opts: { ids?: string[]; tags?: string[]; limit?: number } = {},
): Task[] {
  let out = tasks
  if (opts.ids?.length) {
    const needles = opts.ids.map((s) => s.toLowerCase())
    out = out.filter((t) => needles.some((n) => t.id.toLowerCase().includes(n)))
  }
  if (opts.tags?.length) {
    const wanted = opts.tags.map((s) => s.toLowerCase())
    out = out.filter((t) => (t.tags ?? []).some((tag) => wanted.includes(tag.toLowerCase())))
  }
  if (opts.limit && opts.limit > 0) out = out.slice(0, opts.limit)
  return out
}
