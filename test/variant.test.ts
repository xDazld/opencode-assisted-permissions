import test from "node:test"
import assert from "node:assert/strict"
import { lowestThinkingVariant, THINKING_LEVEL_ORDER } from "../src/variant.ts"

test("uses the canonical OpenCode reasoning-effort order", () => {
  assert.deepEqual(THINKING_LEVEL_ORDER, [
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ])
})

test("picks the lowest thinking level regardless of catalog order", () => {
  assert.equal(
    lowestThinkingVariant([{ id: "high" }, { id: "low" }, { id: "minimal" }, { id: "medium" }]),
    "minimal",
  )
  assert.equal(lowestThinkingVariant([{ id: "max" }, { id: "xhigh" }, { id: "none" }]), "none")
  assert.equal(lowestThinkingVariant([{ id: "high" }, { id: "medium" }]), "medium")
})

test("handles a single variant, unknown variants and empty input", () => {
  assert.equal(lowestThinkingVariant([{ id: "high" }]), "high")
  assert.equal(lowestThinkingVariant([{ id: "custom-a" }, { id: "custom-b" }]), "custom-a")
  assert.equal(lowestThinkingVariant([]), undefined)
  assert.equal(lowestThinkingVariant(undefined), undefined)
  assert.equal(lowestThinkingVariant([{}, { id: "" }]), undefined)
})
