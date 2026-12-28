# Eval tasks

Each `*.json` file is one repo-specific eval task. The task is a **held-out
regression**: the agent starts at `base` (the state before a real fix) and the
check is the test file(s) from `fix`, pulled in **after** the agent finishes
so the model never sees the new assertions.

## Schema (`src/eval/types.ts`)

| field | meaning |
| --- | --- |
| `id` | kebab-case unique id (also the worktree label) |
| `repo` | absolute path to a git repo |
| `base` | commit-ish the agent starts from |
| `fix` | commit-ish where the change exists |
| `testFiles` | test files taken from `fix` after the agent run, before `check` |
| `testRef` | optional override commit for `testFiles` (default `fix`) |
| `prompt` | task prompt sent to the agent (no solution leak) |
| `check` | argv run in the worktree; exit 0 = pass |
| `tags` | slices for the report (`typescript`, `bugfix`, repo, ...) |
| `timeoutSeconds` / `checkTimeoutSeconds` | agent / check budgets (600 / 180 default) |

## Adding a task

1. Find a commit that added/changed code + tests: `git -C <repo> log --oneline --name-only -- test src | head`.
2. `base = <commit>~1`, `fix = <commit>`, `testFiles = [files changed under test/ that the commit added or extended]`.
3. Write a prompt describing the required behaviour (public API, symptoms, invariants) — not the implementation.
4. Validate: `bun run eval:verify --task <id>` → must print `OK` (base fails, fix passes).

`bun run eval:verify` is the task-quality gate: a task that passes at base is
vacuous; a task that fails at fix is unachievable. Seed set shipped with the
repo: 5 tasks in `agent-harness-console` + 3 in `opencode-rag` (all verified).
