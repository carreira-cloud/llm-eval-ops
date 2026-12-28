import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { homedir } from "node:os"

/** Root of this repository (two levels up from src/). */
export const ROOT = dirname(dirname(new URL(import.meta.url).pathname))
/** Writable data dir: the harvested dataset, KPIs and pair exports. */
export const DATA_DIR = join(ROOT, "data")
/** Eval results dir: per-run JSONL, history and reports. */
export const RESULTS_DIR = join(ROOT, "results")
/** Tasks dir: one JSON file per eval task. */
export const TASKS_DIR = join(ROOT, "tasks")

/** OpenCode's session store (sessions, messages, parts, tokens). */
export const OPENCODE_DB = process.env.OPENCODE_DB ?? join(homedir(), ".local/share/opencode/opencode.db")
/** Agent Harness Console's SQLite ledger (plans, sessions, steps, artifacts). */
export const CONSOLE_DB = process.env.AHC_DB ?? join(homedir(), ".agent-harness/console.db")

/** Make a directory if missing and return it. */
export function ensureDir(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Parse `--key value` and boolean `--flag` CLI arguments into a map (repeatable keys become arrays). */
export function parseArgs(argv: string[] = process.argv.slice(2)): {
  values: Record<string, string[]>
  bools: Set<string>
} {
  const values: Record<string, string[]> = {}
  const bools = new Set<string>()
  const BOOLEAN_KEYS = new Set(["keep", "dry-run", "json", "help", "standalone", "all"])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith("--")) continue
    const key = arg.slice(2)
    if (BOOLEAN_KEYS.has(key) || i + 1 >= argv.length || argv[i + 1]!.startsWith("--")) {
      bools.add(key)
      continue
    }
    ;(values[key] ??= []).push(argv[++i]!)
  }
  return { values, bools }
}

/** First value of a CLI key, or undefined. */
export function one(values: Record<string, string[]>, key: string): string | undefined {
  return values[key]?.[0]
}

/** Read a JSONL file, skipping blank lines. */
export function readJsonl<T = any>(path: string): T[] {
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T)
}

/** Append records as JSONL, creating the file (and parent dirs) if needed. */
export function appendJsonl(path: string, records: unknown[]): void {
  ensureDir(dirname(path))
  appendFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""))
}

/** Write records as JSONL, replacing the file atomically enough for local use. */
export function writeJsonl(path: string, records: unknown[]): void {
  ensureDir(dirname(path))
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""))
}

/** Format a millisecond duration as a short human string. */
export function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "-"
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${(ms / 60_000).toFixed(1)}m`
}

/** Format a number as a compact token count (e.g. 12.3k). */
export function fmtTokens(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "-"
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`
  return `${(n / 1_000_000).toFixed(2)}m`
}

/** Local YYYY-MM-DD date string. */
export function dateStr(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Root directory holding the checked-out repositories (default `~/Projects`, override `PROJECTS_ROOT`). */
export function projectsRoot(): string {
  return process.env.PROJECTS_ROOT ?? join(homedir(), "Projects")
}

/** Expand `~`, `$VAR` and `${VAR}` in a path; `PROJECTS_ROOT` defaults to `~/Projects`. */
export function expandPath(input: string): string {
  let out = input
  out = out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, a: string, b: string) => {
    const name = a ?? b
    if (name === "PROJECTS_ROOT") return process.env.PROJECTS_ROOT ?? join(homedir(), "Projects")
    return process.env[name] ?? ""
  })
  if (out === "~" || out.startsWith("~/")) out = join(homedir(), out.slice(1))
  return out
}
