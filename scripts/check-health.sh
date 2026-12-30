#!/usr/bin/env bash
# Health check for the eval-ops stack: OpenCode plugin/skill/agent registration,
# automation outcomes and KPI freshness. Exit 1 on any failed check (and send a
# desktop notification when notify-send is available).
# Usage: scripts/check-health.sh   (EVAL_OPS_DIR overrides the data dir)
set -uo pipefail
FAIL=0
ok() { echo "ok   $*"; }
fail() { echo "FAIL $*"; FAIL=1; }
# Retry the API call briefly: the background service can be restarting (e.g. at boot
# or right after an update) and a single refusal would fail the check needlessly.
api() {
  local attempt=1 out=""
  while [ "$attempt" -le 3 ]; do
    if out="$(opencode api "$@" 2>/dev/null)" && [ -n "$out" ]; then
      printf '%s' "$out"
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 2
  done
  return 1
}

plugin="$(api GET /api/plugin | jq -r '.data[]? | select(.id=="eval-ops.panel.server") | .state.status' | head -1)"
[ "$plugin" = "active" ] && ok "plugin eval-ops.panel.server active" || fail "plugin eval-ops.panel.server not active (got: ${plugin:-none})"

skill="$(api GET /api/skill | jq -r '.data[]? | select(.id=="opencode-subagent-orchestrator") | .id' | head -1)"
[ -n "$skill" ] && ok "skill opencode-subagent-orchestrator registered" || fail "skill opencode-subagent-orchestrator missing"

agent="$(api GET /api/agent | jq -r '.data[]? | select(.id=="Plan Orchestrator") | .id' | head -1)"
[ -n "$agent" ] && ok "agent Plan Orchestrator registered" || fail "agent Plan Orchestrator missing"

automations="$(api GET /api/experimental/automation)"
count="$(jq -r '.data | length' <<<"${automations:-{\}}" 2>/dev/null || echo 0)"
[ "${count:-0}" -gt 0 ] && ok "automations registered: ${count}" || fail "no automations registered"
# Exclude this health-check automation itself: its own lastOutcome=failed would
# otherwise keep the check failing forever after a single transient failure
# (self-referential poison loop).
failed="$(jq -r '.data[]? | select(.lastOutcome=="failed") | select(.name | test("health check") | not) | .name' <<<"${automations:-{\}}" 2>/dev/null | paste -sd '; ' -)"
[ -z "$failed" ] && ok "no other automation in lastOutcome=failed" || fail "automation(s) failed: ${failed}"

DATA_DIR="${EVAL_OPS_DIR:-$HOME/Projects/llm-eval-ops}/data"
if [ -f "$DATA_DIR/kpi.json" ]; then
  ts="$(jq -r '.generatedAt // empty' "$DATA_DIR/kpi.json")"
  if [ -n "$ts" ]; then
    age=$(( $(date +%s) - $(date -d "$ts" +%s) ))
    [ "$age" -lt 172800 ] && ok "kpi.json fresh (age ${age}s)" || fail "kpi.json stale (age ${age}s)"
  else fail "kpi.json has no generatedAt"; fi
else fail "data/kpi.json missing ($DATA_DIR)"; fi

if [ "$FAIL" -ne 0 ]; then
  command -v notify-send >/dev/null 2>&1 && notify-send -a opencode "eval-ops health" "check-health failed — see terminal" || true
  exit 1
fi
echo "eval-ops health: OK"
