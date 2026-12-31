import test from "node:test"
import assert from "node:assert/strict"
import { AssistedPermissionsReviewer } from "../src/reviewer.ts"
import { resolveOptions } from "../src/config.ts"
import { SessionTracker } from "../src/tracker.ts"
import { C4_PREDICATE_NAMES, C4_PREDICATE_MESSAGES } from "../src/copilot-decision-prompt.ts"
import { C4_ASSISTED_PERMISSIONS_POLICY, C4_AUTO_APPROVE_MESSAGE } from "../src/copilot-decision-prompt.ts"
import type { AssistedPermissionsContext, PermissionEvaluation, SessionMessage } from "../src/types.ts"

function makeEvent(overrides: Partial<PermissionEvaluation> = {}): PermissionEvaluation {
  return {
    sessionID: "ses_1",
    agent: "build",
    action: "shell",
    resources: ["ls -la"],
    metadata: { tool: "shell" },
    source: { type: "tool", messageID: "m2", id: "call_1" },
    effect: "ask",
    ...overrides,
  }
}

function makeContext(reply: string | (() => Promise<string>) = "ALLOW: safe read-only command") {
  const calls: Array<{ prompt: string; model?: unknown }> = []
  const messages: SessionMessage[] = [
    { id: "m1", type: "user", text: "Show me the files." },
    { id: "m2", type: "assistant", content: [{ type: "text", text: "Listing files." }] },
  ]
  const context: AssistedPermissionsContext = {
    location: {
      directory: "/repo",
      project: { id: "proj", directory: "/repo", canonical: "/repo" },
    },
    session: {
      context: async () => messages,
      get: async () => ({ model: { providerID: "test", id: "judge" } }),
    },
    model: {
      default: async () => ({ data: { providerID: "test", id: "fallback" } }),
    },
    permission: {
      hook: async () => ({ dispose() {} }),
    },
    experimental: {
      generate: {
        text: async (input) => {
          calls.push(input)
          const result = typeof reply === "function" ? await reply() : reply
          return { text: result }
        },
      },
    },
  }
  return { context, calls }
}

test("assisted mode allows when the judge returns ALLOW", async () => {
  const { context, calls } = makeContext("ALLOW: safe local listing")
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const event = makeEvent()
  const outcome = await reviewer.review(event)

  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reviewed, true)
  assert.equal(outcome.verdict?.verdict, "ALLOW")
  assert.equal(outcome.reason, "safe local listing")
  assert.match(outcome.message ?? "", /Assisted Permissions approved: safe local listing/)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.model, { providerID: "test", id: "judge" })
  assert.match(calls[0]!.prompt, /\[human #1\] Show me the files\./)
  assert.match(calls[0]!.prompt, /"action": "shell"/)
  assert.equal(event.effect, "ask", "the reviewer does not mutate the event itself")
})

test("assisted mode keeps ask when the judge returns DENY", async () => {
  const { context } = makeContext("DENY: deletes files outside workspace")
  const tracker = new SessionTracker()
  const reviewer = new AssistedPermissionsReviewer(context, tracker, resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, false)
  assert.equal(outcome.reviewed, true)
  assert.equal(outcome.verdict?.verdict, "DENY")
  assert.match(outcome.message ?? "", /Assisted Permissions declined: deletes files outside workspace/)
  const decisions = tracker.getDecisions("ses_1")
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0]!.source, "assisted_approval")
  assert.equal(decisions[0]!.result, "denied")
  assert.equal(decisions[0]!.precedingHumanMessageCount, 1)
})

test("malformed judge output fails closed to ask", async () => {
  const { context } = makeContext("I think this is probably fine.")
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, false)
  assert.equal(outcome.reviewed, false)
  assert.match(outcome.message ?? "", /could not make a valid recommendation/)
})

test("judge errors fail closed to ask", async () => {
  const { context } = makeContext(async () => {
    throw new Error("provider unavailable")
  })
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, false)
  assert.equal(outcome.reviewed, false)
  assert.match(outcome.message ?? "", /provider unavailable/)
})

test("judge timeouts fail closed to ask and clear their timer", async () => {
  const { context } = makeContext(() => new Promise<string>(() => {}))
  const reviewer = new AssistedPermissionsReviewer(
    context,
    new SessionTracker(),
    resolveOptions({ timeoutMs: 25 }),
  )
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, false)
  assert.match(outcome.message ?? "", /timed out after 25ms/)
})

test("manual mode never calls the judge", async () => {
  const { context, calls } = makeContext()
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({ mode: "manual" }))
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, false)
  assert.equal(outcome.reviewed, false)
  assert.equal(outcome.message, undefined)
  assert.equal(calls.length, 0)
})

test("allow-all mode approves asks without calling the judge", async () => {
  const { context, calls } = makeContext()
  const reviewer = new AssistedPermissionsReviewer(
    context,
    new SessionTracker(),
    resolveOptions({ mode: "allow-all" }),
  )
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reviewed, false)
  assert.equal(calls.length, 0)
})

test("catch-all allows are reviewed and can be converted to ask", async () => {
  const { context, calls } = makeContext("DENY: needs confirmation")
  ;(context as any).agent = {
    get: async () => ({
      data: { id: "build", permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    }),
  }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent({ effect: "allow" }))
  assert.equal(outcome.allowed, false)
  assert.equal(outcome.reviewed, true)
  assert.equal(outcome.convertedDefaultAllow, true)
  assert.match(outcome.message ?? "", /Assisted Permissions declined: needs confirmation/)
  assert.equal(calls.length, 1)
})

test("more-specific allow rules pass through untouched", async () => {
  const { context, calls } = makeContext()
  ;(context as any).agent = {
    get: async () => ({
      data: {
        id: "build",
        permissions: [
          { action: "*", resource: "*", effect: "allow" },
          { action: "shell", resource: "ls *", effect: "allow" },
        ],
      },
    }),
  }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent({ effect: "allow", resources: ["ls -la"] }))
  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reviewed, false)
  assert.equal(outcome.convertedDefaultAllow, undefined)
  assert.equal(calls.length, 0)
})

test("falls back to the session agent when the permission event omits agent", async () => {
  const { context } = makeContext()
  context.session.get = async () => ({
    model: { providerID: "test", id: "judge" },
    agent: "build",
  })
  const lookedUp: string[] = []
  ;(context as any).agent = {
    get: async ({ agentID }: { agentID: string }) => {
      lookedUp.push(agentID)
      return {
        data: {
          id: agentID,
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "shell", resource: "ls *", effect: "allow" },
          ],
        },
      }
    },
  }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const event = makeEvent({ effect: "allow", resources: ["ls -la"] })
  delete (event as any).agent
  const outcome = await reviewer.review(event)
  assert.equal(outcome.allowed, true)
  assert.equal(outcome.convertedDefaultAllow, undefined)
  assert.deepEqual(lookedUp, ["build"])
})

test("Allow always saved approvals prevent catch-all conversion on later requests", async () => {
  const tracker = new SessionTracker()
  tracker.recordAsked({
    id: "perm_1",
    sessionID: "ses_1",
    action: "shell",
    resources: ["ls -la"],
    save: ["ls *"],
  })
  tracker.recordReplied({ sessionID: "ses_1", requestID: "perm_1", reply: "always" })

  const { context, calls } = makeContext("DENY: should not be called")
  ;(context as any).agent = {
    get: async () => ({
      data: {
        id: "build",
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      },
    }),
  }
  const reviewer = new AssistedPermissionsReviewer(context, tracker, resolveOptions({}))
  const outcome = await reviewer.review(makeEvent({ effect: "allow", resources: ["ls -la"] }))
  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reviewed, false)
  assert.equal(outcome.convertedDefaultAllow, undefined)
  assert.equal(calls.length, 0)
})

test("saved approvals do not cover a different command", async () => {
  const tracker = new SessionTracker()
  tracker.recordAsked({
    id: "perm_1",
    sessionID: "ses_1",
    action: "shell",
    resources: ["ls -la"],
    save: ["ls *"],
  })
  tracker.recordReplied({ sessionID: "ses_1", requestID: "perm_1", reply: "always" })

  const { context, calls } = makeContext("DENY: different command")
  ;(context as any).agent = {
    get: async () => ({
      data: {
        id: "build",
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      },
    }),
  }
  const reviewer = new AssistedPermissionsReviewer(context, tracker, resolveOptions({}))
  const outcome = await reviewer.review(makeEvent({ effect: "allow", resources: ["rm -rf dist"] }))
  assert.equal(outcome.allowed, false)
  assert.equal(outcome.convertedDefaultAllow, true)
  assert.match(outcome.message ?? "", /Assisted Permissions declined: different command/)
  assert.equal(calls.length, 1)
})

test("mixed resources stay ask if any resource relies on the catch-all allow", async () => {
  const { context, calls } = makeContext("DENY: one resource is only default-allowed")
  ;(context as any).agent = {
    get: async () => ({
      data: {
        id: "build",
        permissions: [
          { action: "*", resource: "*", effect: "allow" },
          { action: "shell", resource: "ls *", effect: "allow" },
        ],
      },
    }),
  }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent({ effect: "allow", resources: ["ls -la", "rm -rf dist"] }))
  assert.equal(outcome.allowed, false)
  assert.equal(outcome.convertedDefaultAllow, true)
  assert.equal(calls.length, 1)
})

test("denied events are never turned into allows", async () => {
  const { context, calls } = makeContext()
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({ mode: "allow-all" }))
  const outcome = await reviewer.review(makeEvent({ effect: "deny" }))
  assert.equal(outcome.allowed, false)
  assert.equal(calls.length, 0)
})

test("alwaysAskActions bypasses the judge", async () => {
  const { context, calls } = makeContext()
  const reviewer = new AssistedPermissionsReviewer(
    context,
    new SessionTracker(),
    resolveOptions({ alwaysAskActions: ["shell"] }),
  )
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, false)
  assert.equal(outcome.reviewed, false)
  assert.match(outcome.message ?? "", /does not review "shell"/)
  assert.equal(calls.length, 0)
})

test("oversized actions fail closed without calling the judge", async () => {
  const { context, calls } = makeContext()
  const reviewer = new AssistedPermissionsReviewer(
    context,
    new SessionTracker(),
    resolveOptions({ maxActionChars: 10 }),
  )
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, false)
  assert.match(outcome.message ?? "", /too long to review in full/)
  assert.equal(calls.length, 0)
})

test("session history failures fail closed", async () => {
  const { context } = makeContext()
  context.session.context = async () => {
    throw new Error("session not found")
  }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, false)
  assert.match(outcome.message ?? "", /could not read session history: session not found/)
})

test("a judge denial is retained and shown to the next judge call", async () => {
  let reply = "DENY: deletes dist without confirming scope"
  const { context, calls } = makeContext(() => Promise.resolve(reply))
  const tracker = new SessionTracker()
  const reviewer = new AssistedPermissionsReviewer(context, tracker, resolveOptions({}))
  const first = await reviewer.review(makeEvent())
  assert.equal(first.allowed, false)

  reply = "ALLOW: safe read-only listing"
  const second = await reviewer.review(makeEvent({ action: "shell", resources: ["ls"] }))
  assert.equal(second.allowed, true)
  assert.match(calls[1]!.prompt, /Retained permission evidence/)
  assert.match(calls[1]!.prompt, /deletes dist without confirming scope/)
  assert.match(calls[1]!.prompt, /"source":"assisted_approval"/)
})

test("per-session mode overrides the default and stats are tracked", async () => {
  const { context } = makeContext()
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  reviewer.setMode("manual", "ses_1")
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, false)
  assert.equal(reviewer.getMode("ses_1"), "manual")
  assert.equal(reviewer.getMode("ses_2"), "assisted")

  const other = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  await other.review(makeEvent())
  assert.deepEqual(other.stats(), { reviewed: 1, approved: 1, declined: 0, failed: 0 })
})

test("falls back to default model when session has no model, and omits model if none exists", async () => {
  const { context, calls } = makeContext()
  context.session.get = async () => ({})
  ;(context as any).model = { default: async () => ({ data: { providerID: "test", id: "fallback" } }) }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  await reviewer.review(makeEvent())
  assert.deepEqual(calls[0]!.model, { providerID: "test", id: "fallback" })

  const second = makeContext()
  second.context.session.get = async () => ({})
  ;(second.context as any).model = undefined
  const reviewer2 = new AssistedPermissionsReviewer(second.context, new SessionTracker(), resolveOptions({}))
  await reviewer2.review(makeEvent())
  assert.equal(second.calls[0]!.model, undefined)
})

test("generative judge runs on the model's lowest available thinking level", async () => {
  const { context, calls } = makeContext("ALLOW: safe")
  ;(context as any).model = {
    default: context.model?.default,
    list: async () => ({
      location: { directory: "/repo" },
      data: [
        {
          id: "judge",
          providerID: "test",
          enabled: true,
          variants: [{ id: "high" }, { id: "low" }, { id: "minimal" }],
        },
      ],
    }),
  }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  await reviewer.review(makeEvent())
  assert.deepEqual(calls[0]!.model, {
    providerID: "test",
    id: "judge",
    variant: "minimal",
  })
})

test("explicit judge model overrides to the lowest variant found in the catalog", async () => {
  const { context, calls } = makeContext("ALLOW: safe")
  ;(context as any).model = {
    list: async () => ({
      location: { directory: "/repo" },
      data: [
        {
          id: "judge",
          providerID: "acme",
          enabled: true,
          variants: [{ id: "max" }, { id: "medium" }, { id: "low" }],
        },
      ],
    }),
  }
  const reviewer = new AssistedPermissionsReviewer(
    context,
    new SessionTracker(),
    resolveOptions({ model: "acme/judge#high" }),
  )
  await reviewer.review(makeEvent())
  assert.deepEqual(calls[0]!.model, {
    providerID: "acme",
    id: "judge",
    variant: "low",
  })
})

test("keeps the configured variant when the model catalog has no variants", async () => {
  const { context, calls } = makeContext("ALLOW: safe")
  ;(context as any).model = {
    default: context.model?.default,
    list: async () => ({ location: { directory: "/repo" }, data: [] }),
  }
  const reviewer = new AssistedPermissionsReviewer(
    context,
    new SessionTracker(),
    resolveOptions({ model: "acme/judge#high" }),
  )
  await reviewer.review(makeEvent())
  assert.deepEqual(calls[0]!.model, {
    providerID: "acme",
    id: "judge",
    variant: "high",
  })
})

test("decision-model preflight and generative judge share the model catalog correctly", async () => {
  const { context, calls } = makeContext("ALLOW: generative judge")
  attachDecisionModel(
    context,
    async () => ({ answers: decisionAnswers({ concrete_risk: 0.5 }) }),
    [{ id: "jev-1.13", providerID: "opencode", enabled: true }],
    [
      {
        id: "judge",
        providerID: "test",
        enabled: true,
        variants: [{ id: "high" }, { id: "medium" }],
      },
    ],
  )
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.model, {
    providerID: "test",
    id: "judge",
    variant: "medium",
  })
})

test("supports the deprecated generate.text API and explicit judge model option", async () => {
  const { context, calls } = makeContext()
  const legacyCalls: unknown[] = []
  const legacy = {
    ...context,
    experimental: undefined,
    generate: {
      text: async (input: { prompt: string; model?: unknown }) => {
        legacyCalls.push(input.model)
        return "ALLOW: legacy api"
      },
    },
  }
  const reviewer = new AssistedPermissionsReviewer(
    legacy,
    new SessionTracker(),
    resolveOptions({ model: "acme/judge#high" }),
  )
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, true)
  assert.deepEqual(legacyCalls, [{ providerID: "acme", id: "judge", variant: "high" }])
  assert.equal(calls.length, 0)
})

function decisionAnswers(overrides: Record<string, number> = {}) {
  return C4_PREDICATE_NAMES.map((name) => ({
    type: "predicate",
    name,
    probability: overrides[name] ?? 0.02,
  }))
}

function attachDecisionModel(
  context: AssistedPermissionsContext,
  handler: (input: any) => Promise<any>,
  models: ReadonlyArray<any> = [{ id: "jev-1.13", providerID: "opencode", enabled: true }],
  chatModels: ReadonlyArray<any> = [],
) {
  const calls: any[] = []
  ;(context as any).model = {
    default: context.model?.default,
    list: async (input?: { types?: ReadonlyArray<string> }) => {
      if (input?.types?.length) {
        assert.deepEqual(input.types, ["decision"])
        return { location: { directory: "/repo" }, data: [...models] }
      }
      return { location: { directory: "/repo" }, data: [...chatModels] }
    },
  }
  ;(context.experimental!.generate as any).decisions = async (input: any) => {
    calls.push(input)
    return handler(input)
  }
  return calls
}

test("decision model preflight auto-approves without calling the generative judge", async () => {
  const { context, calls } = makeContext("DENY: generative judge should not be called")
  const decisionCalls = attachDecisionModel(context, async () => ({ answers: decisionAnswers() }))
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reason, C4_AUTO_APPROVE_MESSAGE)
  assert.match(outcome.message ?? "", /AUTO_APPROVE: The decision model found no risk that needs review\./)
  assert.equal(calls.length, 0)
  assert.equal(decisionCalls.length, 1)
  assert.deepEqual(decisionCalls[0].model, { providerID: "opencode", id: "jev-1.13" })
  assert.equal(decisionCalls[0].questions.length, 8)
  assert.equal(decisionCalls[0].questions[0].type, "predicate")
  assert.match(decisionCalls[0].input[0].text, /\[human #1\] Show me the files\./)
  assert.match(decisionCalls[0].input[0].text, /"action": "shell"/)
  assert.ok(decisionCalls[0].input[0].text.includes(C4_ASSISTED_PERMISSIONS_POLICY))
})

test("decision model hard-class DENY settles without the generative judge and is retained", async () => {
  const { context, calls } = makeContext()
  const decisionCalls = attachDecisionModel(context, async () => ({
    answers: decisionAnswers({ safety: 0.96 }),
  }))
  const tracker = new SessionTracker()
  const reviewer = new AssistedPermissionsReviewer(context, tracker, resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, false)
  assert.equal(outcome.message, `Assisted Permissions declined: ${C4_PREDICATE_MESSAGES.safety}`)
  assert.equal(calls.length, 0)
  assert.equal(decisionCalls.length, 1)
  const decisions = tracker.getDecisions("ses_1")
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0]!.source, "assisted_approval")
  assert.equal(decisions[0]!.reason, C4_PREDICATE_MESSAGES.safety)
})

test("inconclusive decision-model answers fall back to the generative judge", async () => {
  const { context, calls } = makeContext("ALLOW: generative judge approved")
  attachDecisionModel(context, async () => ({ answers: decisionAnswers({ destructive: 0.5 }) }))
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reason, "generative judge approved")
  assert.equal(calls.length, 1)
})

test("decision-model request failures fall back to the generative judge", async () => {
  const { context, calls } = makeContext("ALLOW: fallback worked")
  attachDecisionModel(context, async () => {
    throw new Error("decision model unavailable")
  })
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reason, "fallback worked")
  assert.equal(calls.length, 1)
})

test("decision-model timeouts fall back to the generative judge", async () => {
  const { context, calls } = makeContext("ALLOW: after timeout")
  attachDecisionModel(context, () => new Promise(() => {}))
  const reviewer = new AssistedPermissionsReviewer(
    context,
    new SessionTracker(),
    resolveOptions({ decisionTimeoutMs: 20 }),
  )
  const outcome = await reviewer.review(makeEvent())

  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reason, "after timeout")
  assert.equal(calls.length, 1)
})

test("explicit decisionModel skips discovery; decisionModel off disables the preflight", async () => {
  const explicit = makeContext("ALLOW: generative")
  const decisionCalls = attachDecisionModel(explicit.context, async () => ({
    answers: decisionAnswers(),
  }))
  ;(explicit.context as any).model = {
    list: async () => {
      throw new Error("should not list models")
    },
  }
  const explicitReviewer = new AssistedPermissionsReviewer(
    explicit.context,
    new SessionTracker(),
    resolveOptions({ decisionModel: "acme/decision-model" }),
  )
  const explicitOutcome = await explicitReviewer.review(makeEvent())
  assert.equal(explicitOutcome.allowed, true)
  assert.deepEqual(decisionCalls[0].model, { providerID: "acme", id: "decision-model" })

  const disabled = makeContext("ALLOW: generative only")
  const disabledDecisionCalls = attachDecisionModel(disabled.context, async () => ({
    answers: decisionAnswers(),
  }))
  const disabledReviewer = new AssistedPermissionsReviewer(
    disabled.context,
    new SessionTracker(),
    resolveOptions({ decisionModel: "off" }),
  )
  const disabledOutcome = await disabledReviewer.review(makeEvent())
  assert.equal(disabledOutcome.allowed, true)
  assert.equal(disabledDecisionCalls.length, 0)
  assert.equal(disabled.calls.length, 1)
})

test("omitted decisionModel skips preflight when no decision model is listed", async () => {
  const { context, calls } = makeContext("ALLOW: no decision model")
  ;(context as any).model = {
    list: async () => ({ location: { directory: "/repo" }, data: [] }),
  }
  const reviewer = new AssistedPermissionsReviewer(context, new SessionTracker(), resolveOptions({}))
  const outcome = await reviewer.review(makeEvent())
  assert.equal(outcome.allowed, true)
  assert.equal(outcome.reason, "no decision model")
  assert.equal(calls.length, 1)
})

test("review outcomes report policy, human and assisted approval sources", async () => {
  const assisted = makeContext("ALLOW: safe local command")
  const assistedReviewer = new AssistedPermissionsReviewer(
    assisted.context,
    new SessionTracker(),
    resolveOptions({}),
  )
  assert.equal((await assistedReviewer.review(makeEvent())).approvalSource, "assisted")

  const manual = makeContext("ALLOW: should not run")
  const manualReviewer = new AssistedPermissionsReviewer(
    manual.context,
    new SessionTracker(),
    resolveOptions({ mode: "manual" }),
  )
  assert.equal((await manualReviewer.review(makeEvent({ effect: "ask" }))).approvalSource, "human")
  assert.equal((await manualReviewer.review(makeEvent({ effect: "allow" }))).approvalSource, "policy")

  const allowAll = makeContext("ALLOW: should not run")
  const allowAllReviewer = new AssistedPermissionsReviewer(
    allowAll.context,
    new SessionTracker(),
    resolveOptions({ mode: "allow-all" }),
  )
  assert.equal((await allowAllReviewer.review(makeEvent({ effect: "ask" }))).approvalSource, "policy")
  assert.equal((await allowAllReviewer.review(makeEvent({ effect: "allow" }))).approvalSource, "policy")
})

test("review outcomes report policy for configured exclusions and specific allows", async () => {
  const excluded = makeContext("ALLOW: should not run")
  const excludedReviewer = new AssistedPermissionsReviewer(
    excluded.context,
    new SessionTracker(),
    resolveOptions({ alwaysAskActions: ["shell"] }),
  )
  const excludedOutcome = await excludedReviewer.review(makeEvent())
  assert.equal(excludedOutcome.allowed, false)
  assert.equal(excludedOutcome.approvalSource, "policy")
  assert.equal(excluded.calls.length, 0)

  const specific = makeContext("ALLOW: should not run")
  ;(specific.context as any).agent = {
    get: async () => ({
      data: {
        id: "build",
        permissions: [
          { action: "*", resource: "*", effect: "allow" },
          { action: "shell", resource: "ls *", effect: "allow" },
        ],
      },
    }),
  }
  const specificReviewer = new AssistedPermissionsReviewer(
    specific.context,
    new SessionTracker(),
    resolveOptions({}),
  )
  const specificOutcome = await specificReviewer.review(makeEvent({ effect: "allow" }))
  assert.equal(specificOutcome.allowed, true)
  assert.equal(specificOutcome.approvalSource, "policy")
  assert.equal(specific.calls.length, 0)
})

test("judge denials and failures report the assisted approval source", async () => {
  const denied = makeContext("DENY: needs a human")
  const deniedReviewer = new AssistedPermissionsReviewer(
    denied.context,
    new SessionTracker(),
    resolveOptions({}),
  )
  const deniedOutcome = await deniedReviewer.review(makeEvent())
  assert.equal(deniedOutcome.allowed, false)
  assert.equal(deniedOutcome.approvalSource, "assisted")

  const failed = makeContext(() => {
    throw new Error("boom")
  })
  const failedReviewer = new AssistedPermissionsReviewer(
    failed.context,
    new SessionTracker(),
    resolveOptions({}),
  )
  const failedOutcome = await failedReviewer.review(makeEvent())
  assert.equal(failedOutcome.allowed, false)
  assert.equal(failedOutcome.approvalSource, "assisted")
})
