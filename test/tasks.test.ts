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
