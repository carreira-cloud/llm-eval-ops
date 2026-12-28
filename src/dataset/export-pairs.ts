/**
 * Export training candidates from the harvested dataset.
 *
 * - `data/sft-candidates.jsonl`: build sessions that a review marked accepted
 *   (prompt → final answer + session reference).
 * - `data/rejected.jsonl`: build sessions a review rejected (the negative pool).
 * - `data/pref-pairs.jsonl`: same deliverable key + accepted/rejected finals
 *   where both exist (a small preference-pair seed for DPO/ORPO).
 *
 * The exports are heuristics over review text verdicts; they are a seed, not
 * a curated training set — inspect a sample before training on them.
 */
import { join } from "node:path"
import { DATA_DIR, ensureDir, parseArgs, readJsonl, writeJsonl } from "../common.ts"
import type { SessionRecord } from "./harvest.ts"

function main() {
  const { bools } = parseArgs()
  const records = readJsonl<SessionRecord>(join(DATA_DIR, "dataset.jsonl"))
  const builds = records.filter((r) => r.role === "build" && r.verdict && r.finalText.length > 0)

  const accepted = builds.filter((r) => r.verdict === "accept")
  const rejected = builds.filter((r) => r.verdict === "reject")

  const toCandidate = (r: SessionRecord) => ({
    sessionId: r.sessionId,
    project: r.project,
    title: r.title,
    deliverableKey: r.deliverableKey,
    model: r.modelLabel,
    prompt: r.prompt,
    completion: r.finalText,
    toolCalls: r.toolCalls.total,
    tokens: r.tokens,
    verdict: r.verdict,
    verdictSource: r.verdictSource,
    startedAt: r.startedAt,
  })

  // Preference pairs: same project + deliverable key, one accept and one reject.
  const pairKey = (r: SessionRecord) => `${r.project}\u0000${r.deliverableKey ?? r.title}`
  const approvedByKey = new Map<string, SessionRecord>()
  for (const r of accepted) approvedByKey.set(pairKey(r), r)
  const pairs: { key: string; prompt: string; chosen: string; rejected: string; chosenSession: string; rejectedSession: string }[] = []
  for (const r of rejected) {
    const chosen = approvedByKey.get(pairKey(r))
    if (!chosen) continue
    pairs.push({
      key: r.deliverableKey ?? r.title,
      prompt: chosen.prompt || r.prompt,
      chosen: chosen.finalText,
      rejected: r.finalText,
      chosenSession: chosen.sessionId,
      rejectedSession: r.sessionId,
    })
  }

  ensureDir(DATA_DIR)
  writeJsonl(join(DATA_DIR, "sft-candidates.jsonl"), accepted.map(toCandidate))
  writeJsonl(join(DATA_DIR, "rejected.jsonl"), rejected.map(toCandidate))
  writeJsonl(join(DATA_DIR, "pref-pairs.jsonl"), pairs)
  console.log(`sft-candidates: ${accepted.length}`)
  console.log(`rejected: ${rejected.length}`)
  console.log(`pref-pairs: ${pairs.length}`)
  if (!bools.has("quiet")) console.log(`written → ${DATA_DIR}/{sft-candidates,rejected,pref-pairs}.jsonl`)
}

if (import.meta.main) main()
