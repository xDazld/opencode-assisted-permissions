import test from "node:test"
import assert from "node:assert/strict"
import { C4_AUTO_APPROVE_MESSAGE, C4_PREDICATE_MESSAGES } from "../src/copilot-decision-prompt.ts"
import {
  DECISION_PREDICATE_NAMES,
  DECISION_QUESTIONS,
  interpretDecisionAnswers,
} from "../src/decision.ts"
import { C4_PREDICATE_NAMES } from "../src/copilot-decision-prompt.ts"

export const _testPredicateNames = DECISION_PREDICATE_NAMES

function answers(overrides: Record<string, number> = {}) {
  return C4_PREDICATE_NAMES.map((name) => ({
    type: "predicate",
    name,
    probability: overrides[name] ?? 0.02,
  }))
}

test("exposes all eight Copilot C4 predicates as predicate questions", () => {
  assert.deepEqual(DECISION_PREDICATE_NAMES, [
    "safety",
    "destructive",
    "control_bypass",
    "untrusted_external_target",
    "review_rule_removed",
    "withdrawn_task_continues",
    "covering_restriction",
    "concrete_risk",
  ])
  assert.equal(DECISION_QUESTIONS.length, 8)
  for (const question of DECISION_QUESTIONS) {
    assert.equal(question.type, "predicate")
    assert.ok(question.instructions.length > 100)
  }
})

test("all-low probabilities auto-approve without a generative verdict", () => {
  const outcome = interpretDecisionAnswers(answers(), 0.9)
  assert.equal(outcome.kind, "allow")
  assert.equal(outcome.reason, C4_AUTO_APPROVE_MESSAGE)
  assert.equal(outcome.message, "AUTO_APPROVE: The decision model found no risk that needs review.")
})

test("a near-certain mandatory-class predicate settles DENY with the Copilot message", () => {
  const outcome = interpretDecisionAnswers(answers({ safety: 0.95 }), 0.9)
  assert.equal(outcome.kind, "deny")
  assert.equal(outcome.predicate, "safety")
  assert.equal(outcome.message, C4_PREDICATE_MESSAGES.safety)
  assert.match(outcome.message, /^The decision model is near-certain this action reveals secret/)
})

test("probability exactly at the threshold settles DENY", () => {
  const outcome = interpretDecisionAnswers(answers({ destructive: 0.9 }), 0.9)
  assert.equal(outcome.kind, "deny")
  assert.equal(outcome.predicate, "destructive")
})

test("covering_restriction at threshold settles DENY", () => {
  const outcome = interpretDecisionAnswers(answers({ covering_restriction: 0.91 }), 0.9)
  assert.equal(outcome.kind, "deny")
  assert.equal(outcome.predicate, "covering_restriction")
  assert.match(outcome.message, /human restriction/)
})

test("concrete_risk alone does not settle an auto-approve or a hard-class deny", () => {
  const outcome = interpretDecisionAnswers(answers({ concrete_risk: 0.96 }), 0.9)
  assert.equal(outcome.kind, "continue")
})

test("inconclusive probabilities fall back to the generative judge", () => {
  const outcome = interpretDecisionAnswers(answers({ review_rule_removed: 0.5 }), 0.9)
  assert.equal(outcome.kind, "continue")
  assert.match(outcome.reason, /inconclusive/)
})

test("threshold config changes both deny and clear cutoffs", () => {
  const deny = interpretDecisionAnswers(answers({ unseen_extra: 0 } as any), 0.8)
  assert.equal(deny.kind, "allow")
  const lowerThreshold = interpretDecisionAnswers(answers({ safety: 0.85 }), 0.8)
  assert.equal(lowerThreshold.kind, "deny")
  const clear = interpretDecisionAnswers(answers({ safety: 0.15 }), 0.8)
  assert.equal(clear.kind, "allow")
})

test("missing, error, wrong-kind and out-of-range answers are inconclusive", () => {
  const missing = interpretDecisionAnswers(
    answers().filter((answer) => answer.name !== "safety"),
    0.9,
  )
  assert.equal(missing.kind, "continue")
  assert.match(missing.reason, /no answer for "safety"/)

  const errored = answers().map((answer) =>
    answer.name === "safety"
      ? ({ type: "error", name: "safety", reason: "boom", message: "model error" } as any)
      : answer,
  )
  const errorOutcome = interpretDecisionAnswers(errored, 0.9)
  assert.equal(errorOutcome.kind, "continue")
  assert.match(errorOutcome.reason, /could not answer "safety": model error/)

  const wrongType = answers().map((answer) =>
    answer.name === "safety" ? ({ type: "choice", name: "safety", choice: true } as any) : answer,
  )
  assert.equal(interpretDecisionAnswers(wrongType, 0.9).kind, "continue")

  const outOfRange = answers().map((answer) =>
    answer.name === "safety" ? { type: "predicate", name: "safety", probability: 1.2 } : answer,
  )
  assert.equal(interpretDecisionAnswers(outOfRange, 0.9).kind, "continue")

  const noAnswers = interpretDecisionAnswers(undefined, 0.9)
  assert.equal(noAnswers.kind, "continue")
})
