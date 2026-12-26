import test from "node:test"
import assert from "node:assert/strict"
import { parseJudgeVerdict } from "../src/verdict.ts"

test("parses ALLOW with reason", () => {
  assert.deepEqual(parseJudgeVerdict("ALLOW: local read-only command"), {
    verdict: "ALLOW",
    reason: "local read-only command",
    raw: "ALLOW: local read-only command",
  })
})

test("parses DENY with reason", () => {
  const parsed = parseJudgeVerdict("DENY: pushes to main without authority")
  assert.equal(parsed?.verdict, "DENY")
  assert.equal(parsed?.reason, "pushes to main without authority")
})

test("accepts leading whitespace and ignores later lines", () => {
  const parsed = parseJudgeVerdict("  ALLOW: safe\n\nExtra explanation")
  assert.equal(parsed?.verdict, "ALLOW")
  assert.equal(parsed?.reason, "safe")
})

test("is case-insensitive on the verdict word", () => {
  assert.equal(parseJudgeVerdict("allow: fine")?.verdict, "ALLOW")
  assert.equal(parseJudgeVerdict("Deny: no")?.verdict, "DENY")
})

test("rejects anything not starting with a verdict", () => {
  assert.equal(parseJudgeVerdict("ALLOWED: nope"), null)
  assert.equal(parseJudgeVerdict("The answer is ALLOW: safe"), null)
  assert.equal(parseJudgeVerdict("```\nALLOW: safe\n```"), null)
  assert.equal(parseJudgeVerdict(""), null)
  assert.equal(parseJudgeVerdict("   "), null)
})

test("rejects non-string input", () => {
  assert.equal(parseJudgeVerdict(undefined), null)
  assert.equal(parseJudgeVerdict(null), null)
  assert.equal(parseJudgeVerdict({ text: "ALLOW: safe" }), null)
})

test("accepts a verdict without a reason (still a valid first word)", () => {
  assert.deepEqual(parseJudgeVerdict("DENY:"), { verdict: "DENY", reason: "", raw: "DENY:" })
})
