# llm-eval-ops

Measurement layer for local LLMs: a session-dataset/KPI harvester and a
repo-specific eval harness. Companion OpenCode plugin (TUI panel + orchestrator
skill and agent): [carreira-cloud/opencode-eval-ops](https://github.com/carreira-cloud/opencode-eval-ops).

- **Session dataset & KPIs** — harvests OpenCode's SQLite session store
  (read-only) into a flat JSONL dataset with prompt, final answer, tool-call
  summary, tokens, diff size, role (build/review/verifier) and the review
  verdict (accept/reject where attributable). Also aggregates the
  `.orchestration/*/state.md` budget tables into cost-per-deliverable KPIs.
- **Repo-specific eval harness** — runs held-out regression tasks (real
  commits: the agent starts at `base`, the `fix` commit's test files are
  applied *after* the run, then the check command decides pass/fail) against
  any OpenCode model (`<provider>/<model>`; passed as `--model` or `EVAL_MODEL`) via
  `opencode run --format json`, and reports a model × task pass matrix.

Everything is local, read-only on the source stores, and git-trackable: the
harvested data (`data/`) and run artifacts (`results/`) are gitignored.

## Commands

```bash
bun run dataset                    # harvest: data/dataset.jsonl + data/dataset.meta.json
bun run dataset --since-days 30    # narrower window (default: all sessions)
bun run kpi                        # data/kpi.md + data/kpi.json — tokens/model, reviewer acceptance, builds/rounds per deliverable
bun run export                     # data/{sft-candidates,rejected,pref-pairs}.jsonl
bun run eval:verify                # task quality gate: every task must fail at base and pass at fix
bun run eval --model <provider/model> --task rag-quirk-ids --timeout 1500
bun run eval --model <provider/model-a>,<provider/model-b> --tag bugfix
bun run eval:report                # results/report.md + results/report.json — pass matrix + pass@1 per model
bun run budget-hint                # measured medians + suggested E_runs ceiling for the state.md Budget block
bun run state-check <state.md>     # validates the mandatory Budget table (exit 1 names missing/malformed rows)
scripts/check-health.sh            # plugin/skill/agent registered? automations failed? kpi.json fresh?
bun test                           # unit tests for the parsers and task loader
```

`eval` flags: `--model <provider/model>[,<provider/model>...]` (required, or
`EVAL_MODEL`), `--task <substr>` (repeatable), `--tag <tag>`, `--limit N`,
`--runs N`, `--timeout <s>` (agent), `--check-timeout <s>`, `--keep`
(keep worktrees), `--standalone`, `--run-id <id>`, `--dry-run`.

Environment: `PROJECTS_ROOT` (default `~/Projects`) resolves task `repo`
values written as `${PROJECTS_ROOT}/<repo>` and the default scan root for
`.orchestration/*/state.md`; `EVAL_MODEL` supplies the model when `--model` is
omitted; `OPENCODE_DB` / `AHC_DB` override the default data-store paths.

## How to observe (the feedback loop)

| question | command / file |
| --- | --- |
| Which local model is best on our tasks? | `bun run eval --model <m1>,<m2> --limit 5` then `bun run eval:report` |
| Did a prompt/AGENTS.md/RAG/pack change regress? | rerun the same `--model/--task` slice, compare rows in `results/history.jsonl` (keyed by `runId` + `ts`) |
| Where does the model fail? | `results/runs/<runId>.jsonl` (`checkOutput`, `changedPaths`, `toolCalls`, `tokensIn`) |
| What does a build cost in tokens/time? | `bun run kpi` — token table by model×role, tool error rate, failed idles |
| What is the reviewer accept rate? | `bun run kpi` — reviewer acceptance table |
| How many builds / review rounds per deliverable? | `bun run kpi` — orchestration ledger table |
| Training data ready? | `data/sft-candidates.jsonl`, `data/rejected.jsonl`, `data/pref-pairs.jsonl` |

Runs are append-only: `results/history.jsonl` holds one lightweight row per
model × task (pass, duration, tokens, tool calls, diff files, session id) and
`results/runs/<runId>.jsonl` holds the detail (check output tail, changed
paths, event histogram, final text). The OpenCode session id in each row
links back to the full transcript in `~/.local/share/opencode/opencode.db`.

## Verdict capture, medians and health

- Review verdicts: the KPI prefers the structured `VERDICT: APPROVED |
  CHANGES_REQUESTED` header the review prompts mandate (`review-verdict:*`
  source) and falls back to the free-text heuristic (`review-text:*`) only when
  the header is absent. Verifier verdicts use `Gate … PASS|FAIL`.
- `data/kpi.json` exposes `orchestration.medians` (runs/deliverable, builds/deliverable,
  review rounds/deliverable + sample count) — `bun run budget-hint [--deliverables D]`
  prints them with the suggested `E_runs` ceiling for the orchestrator intake.
- `scripts/check-health.sh` verifies `eval-ops.panel.server` active, the skill and
  agent registered, no automation in `lastOutcome=failed`, and `data/kpi.json`
  younger than 48 h; exits non-zero (and notifies) otherwise — run it from a
  scheduled automation or a smoke playbook. It retries the `opencode api` calls (3×2 s) so a service
  restart is not read as a failure, and it **ignores its own** automation's
  `lastOutcome` (otherwise one transient failure would make the check fail
  forever).

## JSON outputs and the OpenCode panel

`bun run kpi` writes `data/kpi.json` (alongside `data/kpi.md`) and
`bun run eval:report` writes `results/report.json` (alongside the Markdown
report). The OpenCode TUI plugin [`opencode-eval-ops`](https://github.com/carreira-cloud/opencode-eval-ops)
renders them in a `session.panel` named `eval-ops.panel`: open it with
`/eval-ops` (aliases `/evalops`, `/kpi`) or the palette command
**Eval-ops: Open eval-ops KPIs**; `esc`/`q` closes, `r` reloads. It shows
dataset size/freshness, tokens/cost/tool-error by model×role, reviewer
acceptance, orchestration cost per deliverable, eval pass@1 per model and the
pass matrix; it auto-refreshes every 30 s. `EVAL_OPS_DIR` overrides the data
directory (default `~/Projects/llm-eval-ops`).

## Crons (OpenCode automations, Europe/Lisbon)

`automations.example.json` in this repo is a template for the three scheduled
automations (create them with the OpenCode automation tool / API; names start
with `eval-ops`). The `opencode-eval-ops` plugin's `/eval-ops-run [dataset|smoke|full]`
command triggers any of them immediately via the automation run-now API.


| when | name | what runs | cost |
| --- | --- | --- | --- |
| **daily 03:15** (`15 3 * * *`) | dataset + KPI | `harvest` → `kpi` → `export-pairs` (read-only on `opencode.db`) | ~30 s, no GPU |
| **Sunday 04:30** (`30 4 * * 0`) | weekly smoke | `eval:verify` → eval 2 tasks (`ahc-config`, `rag-quirk-ids`) × the build model → `eval:report` | ~30–60 min, `llm` slot |
| **day 1, 05:00** (`0 5 1 * *`) | monthly full | `eval:verify` → eval all 8 tasks × the build model → `eval:report` | 40–120 min, `llm` slot |

Rules: eval automations run only at night — the local `llm` group is
single-slot and the build model is the main provider, so an eval must never
overlap active work. `eval:verify` is chained before the eval: an invalid task
aborts the chain (and `eval:report` keeps reading the last valid history).
Missed runs (machine off) are not recovered — run them manually. Event-driven
gates (prompt/`AGENTS.md`/RAG config/pack/router/model change) stay manual:
`bun run eval --model ... --task ...`.

## When to run (cadence)

- **Eval (expensive: 5–15 min/task local, single `llm` slot)** — event-driven,
  same slice before/after: baseline once; after any change that alters model
  output (prompt/`AGENTS.md`/skills, `opencode-rag`/context-mode config,
  `llama-swap.yaml`, a new `.basalt` pack or re-quantisation, Basalt/Strata/
  llama.cpp/opencode upgrades, provider/slot changes); before promoting a model
  to build provider/reviewer or after adding an id; after any LoRA/DPO cycle
  and re-pack; monthly drift check or when the KPI shows rework/review-rounds
  rising; never during active local-model work; always `eval:verify` after
  editing tasks. Cheap smoke = 2 tasks (~15–30 min); full 8 tasks only for a
  decision.
- **Harvest + KPI (cheap, read-only)** — daily/weekly automated (fresh dataset;
  accumulation is not recoverable); before any model/process decision (pinning,
  budget, LoRA go/no-go); after each closed plan (new `state.md` budget table
  flows into the KPI).

## How the reports improve the orchestrator

The orchestrator decides **role→model matrix, per-plan budget, gates and
routing**. The reports give those decisions numbers instead of feel:

| report | signal | orchestrator decision |
| --- | --- | --- |
| `results/report.md` (matrix task×model, pass@1) | which local model wins on *our* tasks, and on which tag | update matrix/pinning: build vs reviewer vs fallback — no promotion on vibes |
| `results/report.md` (tags, `runs/*.jsonl`: `checkOutput`, tool calls, tokens) | where it fails (RAG vs prompt vs steps) | routing by task type, run budget/ceil, subagent brief, `AGENTS.md` edits |
| `data/kpi.md` — reviewer acceptance rate | approved vs changes-requested per model (beware small n: 100% at n=4 is not proof) | pick reviewer; calibrate review gates |
| `data/kpi.md` — builds/deliv, rounds/deliv from `state.md` | real cost per deliverable (e.g. 1.7 builds/deliv) | recalibrate the orchestrator's budget formula (caps for builds, review rounds, subagent runs) from measured medians |
| `data/kpi.md` — tokens/cost per role, tool error rate, failed idle | where remote money goes; where local fails | local vs remote routing; tool error rising → fix schema/tool/prompt before blaming the model |
| `data/dataset.jsonl` / `pref-pairs.jsonl` | accept/reject history | DPO/LoRA dataset when it justifies itself; which prompt phrasing earns APPROVED → orchestrator prompt hygiene |

Loop: read `data/kpi.md` weekly → adjust matrix/budget; read `results/report.md`
monthly → promote/demote models and routing; smoke eval before/after every
orchestrator/`AGENTS.md`/RAG edit.

## Layout

```
src/dataset/harvest.ts      # opencode.db → data/dataset.jsonl (records + verdicts)
src/dataset/kpi.ts          # KPIs from dataset.jsonl + .orchestration/*/state.md → kpi.md/kpi.json
src/dataset/export-pairs.ts # sft-candidates / rejected / pref-pairs
src/eval/types.ts           # Task, HistoryRow, RunDetail schemas
src/eval/tasks.ts           # load + validate tasks/*.json
src/eval/worktree.ts        # temp git worktree + command runner
src/eval/runner.ts          # run model × task through `opencode run --format json`
src/eval/verify-tasks.ts    # task quality gate (base fails, fix passes)
src/eval/report.ts          # pass matrix + pass@1 from results/history.jsonl → report.md/report.json
tasks/*.json                # seed tasks: 5 agent-harness-console + 3 opencode-rag (repo = ${PROJECTS_ROOT}/<repo>)
test/helpers.test.ts        # unit tests
```

## Tasks

Each `tasks/*.json` file is one held-out regression anchored in a real commit
(`base`, `fix`, `testFiles`, `prompt`, `check`, tags). See
[`tasks/README.md`](tasks/README.md) for the schema and the process for adding
a task; `bun run eval:verify` is the task-quality gate (base must fail, fix
must pass). The seed set ships 8 verified tasks; extend it with tasks derived
from the commits of the repositories you care about.

## Notes / limits

- Verdicts are a heuristic over review text (`APPROVED` / `CHANGES_REQUESTED`)
  attributed to build sessions by deliverable key (`D6`, ...) inside the same
  session family. `verdictSource` records where each verdict came from.
- Eval runs are slow on local models (context prefill grows each step, single
  `llm` slot): one task can take 5–15 min on a Basalt model. Use `--task` to
  slice and `--timeout` to bound.
- The worktree is detached at `base`; the repo's `node_modules` is symlinked
  in so `bun test` / `node --import tsx` work without reinstalling.
- Harvested session text may contain private content — keep `data/` and
  `results/` out of version control (they are gitignored).

## License

MIT
