/** Schema for a repo-specific eval task (`tasks/<id>.json`). */
export interface Task {
  /** Stable kebab-case id. */
  id: string
  /** Absolute path to the git repo the worktree is checked out from. */
  repo: string
  /** Commit-ish the agent starts from (the buggy/feature-less state). */
  base: string
  /** Commit-ish where the change exists; its test files are pulled in after the agent run. */
  fix: string
  /** Test files taken from `testRef ?? fix` and applied AFTER the agent run, before `check`. */
  testFiles?: string[]
  /** Commit to take `testFiles` from when it is not `fix` (e.g. a merged commit whose fix lives elsewhere). */
  testRef?: string
  /** The prompt sent to the agent (no solution, no file paths that give it away unless public API). */
  prompt: string
  /** Command argv run in the worktree after the test files are applied; exit 0 = pass. */
  check: string[]
  /** Per-task agent timeout, default 600 s. */
  timeoutSeconds?: number
  /** Per-task check timeout, default 180 s. */
  checkTimeoutSeconds?: number
  /** Free-form tags for slicing results (language, repo, kind). */
  tags?: string[]
  /** Notes on provenance (commit, date, why held out). */
  notes?: string
}

/** A lightweight row appended to `results/history.jsonl` per task run. */
export interface HistoryRow {
  runId: string
  ts: string
  model: string
  taskId: string
  pass: boolean
  checkExit: number | null
  agentExit: number | null
  timedOut: boolean
  agentMs: number
  checkMs: number
  durationMs: number
  tokensIn: number
  tokensOut: number
  toolCalls: number
  diffFiles: number
  sessionId: string | null
  tags: string[]
}

/** Detailed result for one (model, task) run, stored in `results/runs/<runId>.jsonl`. */
export interface RunDetail extends HistoryRow {
  checkCmd: string[]
  changedPaths: string[]
  diffAdditions: number
  diffDeletions: number
  tokensReasoning: number
  eventTypes: Record<string, number>
  finalText: string
  checkOutput: string
  agentOutputTail: string
}
