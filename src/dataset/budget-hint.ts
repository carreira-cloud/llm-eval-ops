/**
 * Print the intake budget hint from the measured KPI medians (`data/kpi.json`).
 *
 * Usage: bun run budget-hint [--deliverables D]
 * Shows measured medians (runs/D, builds/D, review rounds/D) and the suggested
 * ceiling `E_runs ≈ max(6·D, runsPerDeliverable·D) + 18`, plus a per-tier
 * breakdown to paste into the `state.md` Budget block.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DATA_DIR, one, parseArgs } from "../common.ts"

interface KpiShape {
  generatedAt?: string
  orchestration?: {
    medians?: {
      samples: number
      runsPerDeliverable: number | null
      buildsPerDeliverable: number | null
      reviewRoundsPerDeliverable: number | null
    }
  }
}

function main() {
  const { values } = parseArgs()
  const D = Math.max(1, Number(one(values, "deliverables") ?? 5))
  const path = join(DATA_DIR, "kpi.json")
  if (!existsSync(path)) {
    console.error("no data/kpi.json yet — run `bun run dataset && bun run kpi` first")
    process.exit(1)
  }
  const kpi = JSON.parse(readFileSync(path, "utf8")) as KpiShape
  const m = kpi.orchestration?.medians
  if (!m || m.samples === 0 || m.runsPerDeliverable == null) {
    console.log("no measured plan medians yet (no state.md budget tables parsed). Using the static formula:")
    console.log(`  E_runs = max(6 * ${D}, <observed_runs_per_D> * ${D}) + 18`)
    console.log(`  suggested (static 6/D): max(${6 * D}, 0) + 18 = ${6 * D + 18}`)
    return
  }
  const runs = m.runsPerDeliverable
  const E = Math.max(6 * D, runs * D) + 18
  console.log(`medians from ${m.samples} plan(s) with deliverables (kpi generated ${kpi.generatedAt?.slice(0, 16) ?? "?"}):`)
  console.log(`  runs/deliverable: ${runs.toFixed(2)}  (builds/D ${m.buildsPerDeliverable?.toFixed(2) ?? "-"}, review rounds/D ${m.reviewRoundsPerDeliverable?.toFixed(2) ?? "-"})`)
  console.log("")
  console.log(`for D=${D}:`)
  console.log(`  E_runs = max(6*${D}, ${runs.toFixed(2)}*${D}) + 18 = max(${6 * D}, ${(runs * D).toFixed(1)}) + 18 = ${Math.ceil(E)}`)
  console.log(`  builds cap ≈ ${Math.max(2 * D + 1, Math.ceil((m.buildsPerDeliverable ?? 1.5) * D))}`)
  console.log(`  review-round pool ≈ ${Math.max(2 * D, Math.ceil((m.reviewRoundsPerDeliverable ?? 1.5) * D))}`)
}

main()
