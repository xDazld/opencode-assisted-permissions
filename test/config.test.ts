import test from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_OPTIONS, parseJudgeModel, resolveOptions } from "../src/config.ts"

test("defaults to assisted mode when options are omitted", () => {
  assert.equal(resolveOptions(undefined).mode, "assisted")
  assert.equal(resolveOptions({}).mode, "assisted")
  assert.equal(resolveOptions({}).timeoutMs, DEFAULT_OPTIONS.timeoutMs)
})

test("accepts Copilot-style mode aliases", () => {
  assert.equal(resolveOptions({ permissionMode: "allow-all" }).mode, "allow-all")
  assert.equal(resolveOptions({ defaultPermissionMode: "manual" }).mode, "manual")
  assert.equal(resolveOptions({ mode: "assisted" }).mode, "assisted")
})

test("invalid modes fail closed to manual", () => {
  assert.equal(resolveOptions({ mode: "auto" }).mode, "manual")
  assert.equal(resolveOptions({ mode: 42 }).mode, "manual")
})

test("parses judge model references", () => {
  assert.deepEqual(parseJudgeModel("anthropic/claude-sonnet-5-5"), {
    providerID: "anthropic",
    id: "claude-sonnet-5-5",
  })
  assert.deepEqual(parseJudgeModel("openai/gpt-5#high"), {
    providerID: "openai",
    id: "gpt-5",
    variant: "high",
  })
  assert.deepEqual(parseJudgeModel({ providerID: "acme", modelID: "judge" }), {
    providerID: "acme",
    id: "judge",
  })
  assert.equal(parseJudgeModel("no-slash"), undefined)
  assert.equal(parseJudgeModel(""), undefined)
  assert.equal(parseJudgeModel(123), undefined)
})

test("resolves aliases, instructions and always-ask actions", () => {
  const options = resolveOptions({
    judgeModel: "acme/judge",
    assistedApprovalInstructions: "Be careful with production.",
    excludeActions: ["shell", "custom"],
    alwaysAskActions: ["deploy"],
    timeoutMs: 1234.9,
    maxToolOutputChars: 0,
    debug: true,
  })
  assert.equal(options.model?.providerID, "acme")
  assert.equal(options.model?.id, "judge")
  assert.equal(options.instructions, "Be careful with production.")
  assert.deepEqual([...options.alwaysAskActions].sort(), ["custom", "deploy", "shell"])
  assert.equal(options.timeoutMs, 1234)
  assert.equal(options.maxToolOutputChars, 0)
  assert.equal(options.debug, true)
})

test("invalid numeric options fall back to defaults", () => {
  const options = resolveOptions({ timeoutMs: -1, maxActionChars: "lots", maxRetainedDecisions: -5 })
  assert.equal(options.timeoutMs, DEFAULT_OPTIONS.timeoutMs)
  assert.equal(options.maxActionChars, DEFAULT_OPTIONS.maxActionChars)
  assert.equal(options.maxRetainedDecisions, DEFAULT_OPTIONS.maxRetainedDecisions)
})

test("decision model options support auto-discovery, explicit models and off", () => {
  const auto = resolveOptions({})
  assert.equal(auto.decisionModel, undefined)
  assert.equal(auto.decisionThreshold, 0.9)
  assert.equal(auto.decisionTimeoutMs, 15_000)

  const explicit = resolveOptions({
    decisionModel: "opencode/jev-1.13",
    decisionThreshold: 0.8,
    decisionTimeoutMs: 5000,
  })
  assert.deepEqual(explicit.decisionModel, { providerID: "opencode", id: "jev-1.13" })
  assert.equal(explicit.decisionThreshold, 0.8)
  assert.equal(explicit.decisionTimeoutMs, 5000)

  assert.equal(resolveOptions({ decisionModel: "off" }).decisionModel, false)
  assert.equal(resolveOptions({ decisionModel: false }).decisionModel, false)
  assert.equal(resolveOptions({ useDecisionModel: false }).decisionModel, false)

  assert.equal(resolveOptions({ decisionThreshold: 1 }).decisionThreshold, DEFAULT_OPTIONS.decisionThreshold)
  assert.equal(resolveOptions({ decisionThreshold: 0 }).decisionThreshold, DEFAULT_OPTIONS.decisionThreshold)
})
