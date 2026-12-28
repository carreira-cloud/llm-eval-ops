import { describe, expect, test } from "bun:test"
import { loadTasks } from "../src/eval/tasks.ts"
import { expandPath } from "../src/common.ts"

describe("task loading", () => {
  test("seed tasks load, validate and expand ${PROJECTS_ROOT}", () => {
    const tasks = loadTasks()
    expect(tasks.length).toBeGreaterThanOrEqual(8)
    for (const t of tasks) {
      expect(t.repo.startsWith("/")).toBe(true)
      expect(t.base.length).toBeGreaterThan(0)
      expect(t.fix.length).toBeGreaterThan(0)
      expect(t.check.length).toBeGreaterThan(0)
    }
  })

  test("expandPath resolves ~ and env vars", () => {
    process.env.PROJECTS_ROOT = "/tmp/x-projects"
    expect(expandPath("${PROJECTS_ROOT}/repo")).toBe("/tmp/x-projects/repo")
    expect(expandPath("~/repo")).toEndWith("/repo")
  })
})

import { checkBudgetTable } from "../src/dataset/state-check.ts"

describe("budget table enforcement (state.md)", () => {
  const good = [
    "| unit | cap | used | remaining |",
    "| --- | --- | --- | --- |",
    "| deliverables | 5 | 2 | 3 |",
    "| builds | 13 | 4 | 9 |",
    "| review rounds | 15 | 3 | 12 |",
    "| subagent runs | 48 | 12 | 36 |",
  ].join("\n")
  test("accepts a complete budget table", () => {
    expect(checkBudgetTable(good)).toEqual({ ok: true, missing: [], malformed: [] })
  })
  test("reports missing rows", () => {
    const r = checkBudgetTable("| deliverables | 5 | 2 | 3 |")
    expect(r.ok).toBe(false)
    expect(r.missing).toEqual(["builds", "review rounds", "subagent runs"])
  })
  test("reports malformed numeric cells", () => {
    const bad = good.replace("| builds | 13 | 4 | 9 |", "| builds | n/a | - | - |")
    const r = checkBudgetTable(bad)
    expect(r.ok).toBe(false)
    expect(r.malformed.join(" ")).toContain("builds")
  })
})
