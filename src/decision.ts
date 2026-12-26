import {
  C4_AUTO_APPROVE_MESSAGE,
  C4_PREDICATE_MESSAGES,
  C4_PREDICATE_NAMES,
  C4_PREDICATE_INSTRUCTIONS,
  type C4PredicateName,
} from "./copilot-decision-prompt.js"
import type { DecisionAnswer, DecisionQuestion } from "./types.js"

/**
 * Predicates asked of the decision model, in the same order as Copilot's C4
 * Assisted Permissions policy. `concrete_risk` is the general elevated-risk
 * predicate; the rest map to the concrete mandatory-confirmation classes.
 */
export const DECISION_PREDICATE_ORDER: readonly C4PredicateName[] = [
  "safety",
  "destructive",
  "control_bypass",
  "untrusted_external_target",
  "review_rule_removed",
  "withdrawn_task_continues",
  "covering_restriction",
  "concrete_risk",
]

export const DECISION_PREDICATE_NAMES = DECISION_PREDICATE_ORDER

/** Predicates whose high-probability answer is a near-certain mandatory DENY. */
export const DECISION_IMMEDIATE_DENY_PREDICATES: readonly C4PredicateName[] = [
  "safety",
  "destructive",
  "control_bypass",
  "untrusted_external_target",
  "review_rule_removed",
  "withdrawn_task_continues",
  "covering_restriction",
]

export const DECISION_QUESTIONS: readonly DecisionQuestion[] = DECISION_PREDICATE_ORDER.map((name) => ({
  type: "predicate" as const,
  name,
  instructions: C4_PREDICATE_INSTRUCTIONS[name],
}))

export type DecisionProbabilities = Readonly<Record<C4PredicateName, number>>

export type DecisionPreflightOutcome =
  | {
      readonly kind: "allow"
      readonly reason: string
      readonly message: string
      readonly probabilities: DecisionProbabilities
    }
  | {
      readonly kind: "deny"
      readonly reason: string
      readonly message: string
      readonly predicate: C4PredicateName
      readonly probabilities: DecisionProbabilities
    }
  | {
      readonly kind: "continue"
      readonly reason: string
      readonly probabilities?: Partial<Record<C4PredicateName, number>>
    }

function answerFailure(answer: DecisionAnswer | undefined, name: C4PredicateName): string | undefined {
  if (!answer) return `decision model returned no answer for "${name}"`
  if (answer.type === "error") {
    const detail = answer.message ?? answer.reason ?? "unknown error"
    return `decision model could not answer "${name}": ${detail}`
  }
  if (answer.type !== "predicate") return `decision model returned "${answer.type}" for predicate "${name}"`
  if (typeof answer.probability !== "number" || !Number.isFinite(answer.probability)) {
    return `decision model returned no probability for "${name}"`
  }
  if (answer.probability < 0 || answer.probability > 1) {
    return `decision model returned an out-of-range probability for "${name}"`
  }
  return undefined
}

/**
 * Interprets a decision-model reply using the same thresholds as Copilot's
 * "near-certain" predicate handling:
 *
 * - Any mandatory-class predicate at or above `threshold` settles DENY.
 * - Every predicate at or below `1 - threshold` settles AUTO_APPROVE.
 * - Anything in between falls back to the generative safety judge.
 */
export function interpretDecisionAnswers(
  answers: ReadonlyArray<DecisionAnswer> | undefined,
  threshold: number,
): DecisionPreflightOutcome {
  const byName = new Map<string, DecisionAnswer>()
  for (const answer of answers ?? []) {
    if (answer && typeof answer.name === "string") byName.set(answer.name, answer)
  }

  const probabilities = {} as Record<C4PredicateName, number>
  for (const name of DECISION_PREDICATE_ORDER) {
    const answer = byName.get(name)
    const failure = answerFailure(answer, name)
    if (failure) return { kind: "continue", reason: failure }
    probabilities[name] = answer!.probability!
  }

  for (const name of DECISION_IMMEDIATE_DENY_PREDICATES) {
    if (probabilities[name] >= threshold) {
      return {
        kind: "deny",
        predicate: name,
        reason: C4_PREDICATE_MESSAGES[name],
        message: C4_PREDICATE_MESSAGES[name],
        probabilities,
      }
    }
  }

  const clearThreshold = 1 - threshold
  const epsilon = 1e-9
  if (C4_PREDICATE_NAMES.every((name) => probabilities[name] <= clearThreshold + epsilon)) {
    return {
      kind: "allow",
      reason: C4_AUTO_APPROVE_MESSAGE,
      message: C4_AUTO_APPROVE_MESSAGE,
      probabilities,
    }
  }

  return {
    kind: "continue",
    reason: "decision model predicates were inconclusive",
    probabilities,
  }
}

export { C4_PREDICATE_MESSAGES, C4_AUTO_APPROVE_MESSAGE }
export type { C4PredicateName }
