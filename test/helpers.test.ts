import { describe, expect, test } from "bun:test"
import { classifyRole, deliverableKey, extractVerdict } from "../src/dataset/harvest.ts"
import { parseOcJsonLines } from "../src/eval/runner.ts"
import { parseOrchestrationState } from "../src/dataset/kpi.ts"
import { filterTasks, validateTask } from "../src/eval/tasks.ts"
import type { Task } from "../src/eval/types.ts"

describe("dataset harvest helpers", () => {
  test("classifies agent names into roles", () => {
    expect(classifyRole("Code Reviewer")).toBe("review")
    expect(classifyRole("code-reviewer")).toBe("review")
    expect(classifyRole("Build Verifier")).toBe("verifier")
    expect(classifyRole("Reality Checker")).toBe("verifier")
    expect(classifyRole("Frontend Developer")).toBe("build")
    expect(classifyRole("build")).toBe("build")
    expect(classifyRole("Plan Orchestrator")).toBe("orchestrator")
    expect(classifyRole(null)).toBe("other")
  })

  test("extracts deliverable key from a session title", () => {
    expect(deliverableKey("D6 approve gate b925526")).toBe("D6")
    expect(deliverableKey("D1 build Onda 0 hygiene")).toBe("D1")
    expect(deliverableKey("D4b billing portal")).toBe("D4B")
    expect(deliverableKey("stripUserInfo scheme-less leak")).toBeNull()
    expect(deliverableKey("upgrade django 4.2")).toBeNull()
  })

  test("extracts the last review verdict", () => {
    expect(extractVerdict("review", ["**D6 = APPROVED** ✅"]).verdict).toBe("accept")
    expect(extractVerdict("review", ["APPROVED earlier...", "now CHANGES_REQUESTED 2×P1"]).verdict).toBe("reject")
    expect(extractVerdict("review", ["looks fine"]).verdict).toBeNull()
    expect(extractVerdict("build", ["APPROVED"]).verdict).toBeNull()
    expect(extractVerdict("verifier", ["Gate D6 PASS (0 mismatches)"]).verdict).toBe("pass")
    expect(extractVerdict("verifier", ["Gate D2 FAIL — mismatch"]).verdict).toBe("fail")
  })
})

describe("orchestration ledger parser", () => {
  test("parses the budget table into counts", () => {
    const md = [
      "| unit | cap | used | remaining |",
      "| --- | --- | --- | --- |",
      "| deliverables | 7 | 4 (D1–D3 closed; D4 in r1) | 3 |",
      "| subagent runs | 60 | 45 (+FINAL r3 continuation) | 15 |",
      "| review rounds | 21 | 6 (+D4 r1) | 15 |",
      "| builds | 17 | 6 (D1, D2 #1, D2 #2, D3, D4, chore-CORS-FU20) | 11 |",
    ].join("\n")
    const k = parseOrchestrationState(md)
    expect(k).toEqual({ plan: "", deliverables: 4, builds: 6, reviewRounds: 6, subagentRuns: 45 })
    expect(parseOrchestrationState("no tables here")).toBeNull()
  })
})

describe("opencode run json stream parser", () => {
  const sample = [
    '{"type":"step_start","timestamp":1,"sessionID":"ses_x","part":{"type":"step-start"}}',
    '{"type":"tool_use","timestamp":2,"sessionID":"ses_x","part":{"type":"tool","tool":"read"}}',
    '{"type":"tool_use","timestamp":3,"sessionID":"ses_x","part":{"type":"tool","tool":"edit"}}',
    '{"type":"text","timestamp":4,"sessionID":"ses_x","part":{"type":"text","text":"PONG"}}',
    '{"type":"step_finish","timestamp":5,"sessionID":"ses_x","part":{"type":"step-finish","tokens":{"input":16577,"output":3,"reasoning":4}}}',
  ].join("\n")
  test("counts tokens, tools, text and session id", () => {
    const p = parseOcJsonLines(sample)
    expect(p.tokensIn).toBe(16577)
    expect(p.tokensOut).toBe(3)
    expect(p.tokensReasoning).toBe(4)
    expect(p.toolCalls).toBe(2)
    expect(p.text).toBe("PONG")
    expect(p.sessionId).toBe("ses_x")
    expect(p.eventTypes.step_start).toBe(1)
  })
  test("ignores non-json noise", () => {
    const p = parseOcJsonLines("warming up...\n" + sample + "\npartial {")
    expect(p.text).toBe("PONG")
  })
})

describe("task validation and filtering", () => {
  const base: Task = {
    id: "demo-task",
    repo: "/tmp/repo",
    base: "HEAD~1",
    fix: "HEAD",
    prompt: "Fix the bug in the parser so the failing test passes without changing the API.",
    check: ["bun", "test"],
    tags: ["typescript", "bugfix"],
  }
  test("validates a well-formed task", () => {
    expect(validateTask(base, "demo").id).toBe("demo-task")
  })
  test("rejects malformed tasks", () => {
    expect(() => validateTask({ ...base, check: [] }, "demo")).toThrow()
    expect(() => validateTask({ ...base, base: "" }, "demo")).toThrow()
    expect(() => validateTask({ ...base, id: "Bad Id" }, "demo")).toThrow()
  })
  test("filters by id substring, tag and limit", () => {
    const other: Task = { ...base, id: "other-task", tags: ["go"] }
    expect(filterTasks([base, other], { ids: ["demo"] }).map((t) => t.id)).toEqual(["demo-task"])
    expect(filterTasks([base, other], { tags: ["go"] }).map((t) => t.id)).toEqual(["other-task"])
    expect(filterTasks([base, other], { limit: 1 }).map((t) => t.id)).toEqual(["demo-task"])
  })
})
