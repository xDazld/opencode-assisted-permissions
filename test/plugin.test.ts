import test from "node:test"
import assert from "node:assert/strict"
import { Effect, Stream } from "effect"
import plugin, { COMMAND_NAME, COPILOT_JUDGE_SYSTEM_PROMPT, PLUGIN_ID } from "../src/index.ts"

const BASE_POLICY = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

function makePluginContext(
  options: Record<string, unknown> = {},
  reply = "ALLOW: safe read-only command",
  agentPermissions: ReadonlyArray<any> = BASE_POLICY,
) {
  let evaluate: ((event: any) => Promise<void> | void) | undefined
  const generateCalls: any[] = []
  const synthetic: any[] = []
  const commands: any[] = []
  const rpcHandlers: Record<string, (input: unknown, context?: unknown) => unknown> = {}
  let disposed = 0
  const context: any = {
    options,
    location: {
      directory: "/repo",
      project: { id: "proj", directory: "/repo", canonical: "/repo" },
    },
    agent: {
      get: async ({ agentID }: { agentID: string }) => ({
        location: { directory: "/repo" },
        data: { id: agentID, permissions: agentPermissions },
      }),
    },
    session: {
      context: async () => [
        { id: "m1", type: "user", text: "Show me files." },
        { id: "m2", type: "assistant", content: [{ type: "text", text: "Ok." }] },
      ],
      get: async () => ({ model: { providerID: "test", id: "judge" } }),
      synthetic: async (input: any) => {
        synthetic.push(input)
      },
    },
    permission: {
      hook: async (name: string, callback: (event: any) => Promise<void> | void) => {
        assert.equal(name, "evaluate")
        evaluate = callback
        return { dispose: async () => void (disposed += 1) }
      },
    },
    experimental: {
      generate: {
        text: async (input: any) => {
          generateCalls.push(input)
          return { text: reply }
        },
      },
    },
    command: {
      transform: async (callback: (editor: any) => void) => {
        callback({ add: (definition: any) => commands.push(definition) })
        return { dispose: async () => void (disposed += 1) }
      },
    },
    rpc: {
      register: async (_definition: any, handlers: Record<string, (input: unknown, context?: unknown) => unknown>) => {
        Object.assign(rpcHandlers, handlers)
        return { dispose: async () => void (disposed += 1), events: { emit: async () => {} } }
      },
    },
    event: {
      subscribe: async function* () {
        // no events in this test
      },
    },
  }
  return {
    context,
    getEvaluate: () => evaluate,
    generateCalls,
    synthetic,
    commands,
    rpcHandlers,
    getDisposed: () => disposed,
  }
}

function makeEvent(overrides: Record<string, unknown> = {}): any {
  return {
    sessionID: "ses_1",
    agent: "build",
    action: "shell",
    resources: ["ls"],
    metadata: { tool: "shell" },
    source: { type: "tool", messageID: "m2", id: "call_1" },
    effect: "ask",
    ...overrides,
  }
}

test("exports the expected plugin id", () => {
  assert.equal(plugin.id, PLUGIN_ID)
  assert.equal(PLUGIN_ID, "opencode-assisted-permissions")
  assert.equal(typeof plugin.setup, "function")
})

test("setup registers the permission evaluate hook and auto-approves safe asks", async () => {
  const harness = makePluginContext({})
  const cleanup = await plugin.setup(harness.context)
  const evaluate = harness.getEvaluate()
  assert.equal(typeof evaluate, "function")

  const event = makeEvent()
  await evaluate!(event)
  assert.equal(event.effect, "allow")
  assert.match(event.message, /Assisted Permissions approved/)
  assert.equal(harness.generateCalls.length, 1)
  assert.equal(harness.generateCalls[0].system, COPILOT_JUDGE_SYSTEM_PROMPT.trimEnd())
  assert.ok(!harness.generateCalls[0].prompt.includes(COPILOT_JUDGE_SYSTEM_PROMPT.trimEnd()))
  assert.equal(harness.commands.length, 1)
  assert.equal(harness.commands[0].name, COMMAND_NAME)
  assert.equal(typeof harness.rpcHandlers.status, "function")
  assert.equal(typeof harness.rpcHandlers.setMode, "function")

  if (typeof cleanup === "function") await cleanup()
  assert.equal(harness.getDisposed(), 3)
})

test("setup fails closed when the judge throws", async () => {
  const harness = makePluginContext({})
  harness.context.experimental.generate.text = async () => {
    throw new Error("boom")
  }
  const cleanup = await plugin.setup(harness.context)
  const event = makeEvent()
  await harness.getEvaluate()!(event)
  assert.equal(event.effect, "ask")
  assert.match(event.message, /could not make a valid recommendation/)
  if (typeof cleanup === "function") await cleanup()
})

test("setup converts a catch-all allow to ask when the judge declines it", async () => {
  const harness = makePluginContext({}, "DENY: not safe without confirmation")
  const cleanup = await plugin.setup(harness.context)
  const event = makeEvent({ effect: "allow" })
  await harness.getEvaluate()!(event)
  assert.equal(event.effect, "ask")
  assert.match(event.message, /Assisted Permissions declined: not safe without confirmation/)
  assert.equal(harness.generateCalls.length, 1)
  if (typeof cleanup === "function") await cleanup()
})

test("setup keeps a more-specific allow rule as allow without calling the judge", async () => {
  const harness = makePluginContext({}, "DENY: should not be called", [
    ...BASE_POLICY,
    { action: "shell", resource: "ls *", effect: "allow" },
  ])
  const cleanup = await plugin.setup(harness.context)
  const event = makeEvent({ effect: "allow", resources: ["ls -la"] })
  await harness.getEvaluate()!(event)
  assert.equal(event.effect, "allow")
  assert.equal(event.message, undefined)
  assert.equal(harness.generateCalls.length, 0)
  if (typeof cleanup === "function") await cleanup()
})

test("setup keeps a more-specific allow from an agent rule as allow", async () => {
  const harness = makePluginContext({}, "DENY: should not be called", [
    ...BASE_POLICY,
    { action: "read", resource: "*.txt", effect: "allow" },
  ])
  const cleanup = await plugin.setup(harness.context)
  const event = makeEvent({ effect: "allow", action: "read", resources: ["notes.txt"] })
  await harness.getEvaluate()!(event)
  assert.equal(event.effect, "allow")
  assert.equal(harness.generateCalls.length, 0)
  if (typeof cleanup === "function") await cleanup()
})

test("manual mode leaves catch-all allows untouched", async () => {
  const harness = makePluginContext({ mode: "manual" })
  const cleanup = await plugin.setup(harness.context)
  const event = makeEvent({ effect: "allow" })
  await harness.getEvaluate()!(event)
  assert.equal(event.effect, "allow")
  assert.equal(harness.generateCalls.length, 0)
  if (typeof cleanup === "function") await cleanup()
})

test("permission hook leaves manual mode asks untouched", async () => {
  const harness = makePluginContext({ mode: "manual" })
  const cleanup = await plugin.setup(harness.context)
  const event = makeEvent()
  await harness.getEvaluate()!(event)
  assert.equal(event.effect, "ask")
  assert.equal(event.message, undefined)
  assert.equal(harness.generateCalls.length, 0)
  if (typeof cleanup === "function") await cleanup()
})

test("command can switch a session to manual and back to assisted", async () => {
  const harness = makePluginContext({})
  const cleanup = await plugin.setup(harness.context)
  const command = harness.commands[0]

  await command.execute({ sessionID: "ses_1", prompt: { text: "manual" } })
  assert.match(harness.synthetic.at(-1).text, /set to: manual/)
  const manualEvent = makeEvent()
  await harness.getEvaluate()!(manualEvent)
  assert.equal(manualEvent.effect, "ask")
  assert.equal(harness.generateCalls.length, 0)

  await command.execute({ sessionID: "ses_1", prompt: { text: "assisted" } })
  const assistedEvent = makeEvent()
  await harness.getEvaluate()!(assistedEvent)
  assert.equal(assistedEvent.effect, "allow")
  if (typeof cleanup === "function") await cleanup()
})

test("command reports status and rejects unknown modes", async () => {
  const harness = makePluginContext({ mode: "allow-all" })
  const cleanup = await plugin.setup(harness.context)
  const command = harness.commands[0]

  await command.execute({ sessionID: "ses_1", prompt: { text: "" } })
  assert.match(harness.synthetic.at(-1).text, /mode for this session: allow-all/)

  await command.execute({ sessionID: "ses_1", prompt: { text: "nonsense" } })
  assert.match(harness.synthetic.at(-1).text, /Unknown Assisted Permissions argument/)
  if (typeof cleanup === "function") await cleanup()
})

test("rpc status and setMode update per-session mode", async () => {
  const harness = makePluginContext({})
  const cleanup = await plugin.setup(harness.context)

  const before = (await harness.rpcHandlers.status!({ sessionID: "ses_1" }, {})) as any
  assert.equal(before.mode, "assisted")
  assert.equal(before.defaultMode, "assisted")

  const changed = (await harness.rpcHandlers.setMode!({ sessionID: "ses_1", mode: "manual" }, {})) as any
  assert.equal(changed.mode, "manual")
  assert.equal(changed.defaultMode, "assisted")

  const after = (await harness.rpcHandlers.status!({ sessionID: "ses_1" }, {})) as any
  assert.equal(after.mode, "manual")
  if (typeof cleanup === "function") await cleanup()
})

test("event tracking turns an Allow always reply into a saved approval the reviewer honors", async () => {
  const queue: any[] = []
  let wake: (() => void) | undefined
  const harness = makePluginContext({}, "DENY: should not be called")
  harness.context.event = {
    subscribe: async function* () {
      while (true) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
        while (queue.length > 0) yield queue.shift()
      }
    },
  }
  const cleanup = await plugin.setup(harness.context)

  queue.push({
    type: "permission.asked",
    data: {
      id: "perm_saved",
      sessionID: "ses_1",
      action: "shell",
      resources: ["ls -la"],
      save: ["ls *"],
      source: { type: "tool", messageID: "m2", id: "call_1" },
    },
  })
  queue.push({
    type: "permission.replied",
    data: { sessionID: "ses_1", requestID: "perm_saved", reply: "always" },
  })
  wake?.()
  await new Promise((resolve) => setTimeout(resolve, 20))

  const event = makeEvent({ effect: "allow", resources: ["ls -la"] })
  await harness.getEvaluate()!(event)
  assert.equal(event.effect, "allow")
  assert.equal(event.message, undefined)
  assert.equal(harness.generateCalls.length, 0)
  if (typeof cleanup === "function") await cleanup()
})

test("event tracking retains human permission replies for later judge prompts", async () => {
  const queue: any[] = []
  let wake: (() => void) | undefined
  const harness = makePluginContext({})
  harness.context.event = {
    subscribe: async function* () {
      while (true) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
        while (queue.length > 0) yield queue.shift()
      }
    },
  }
  const cleanup = await plugin.setup(harness.context)

  queue.push({
    type: "permission.asked",
    data: {
      id: "perm_1",
      sessionID: "ses_1",
      action: "shell",
      resources: ["git push origin main"],
      source: { type: "tool", messageID: "m2", id: "call_1" },
    },
  })
  queue.push({
    type: "permission.replied",
    data: { sessionID: "ses_1", requestID: "perm_1", reply: "reject" },
  })
  wake?.()
  // Give the background event loop a chance to consume the queued events.
  await new Promise((resolve) => setTimeout(resolve, 20))

  const event = makeEvent({ resources: ["git push origin main"] })
  await harness.getEvaluate()!(event)
  assert.equal(harness.generateCalls.length, 1)
  assert.match(harness.generateCalls[0].prompt, /Retained permission evidence/)
  assert.match(harness.generateCalls[0].prompt, /"source":"human_response"/)
  if (typeof cleanup === "function") await cleanup()
})

test("effect entrypoint forwards the judge policy through the raw generate.text system field", async () => {
  let evaluate: ((event: any) => any) | undefined
  const generateCalls: any[] = []
  const rawHost: any = {
    options: {},
    location: {
      directory: "/repo",
      project: { id: "proj", directory: "/repo", canonical: "/repo" },
    },
    agent: {
      get: () => Effect.succeed({ data: { id: "build", permissions: BASE_POLICY } }),
      list: () => Effect.succeed({ data: [] }),
    },
    session: {
      context: () => Effect.succeed([{ id: "m1", type: "user", text: "Show me files." }]),
      get: () => Effect.succeed({ model: { providerID: "test", id: "judge" } }),
      synthetic: () => Effect.succeed(undefined),
    },
    model: {
      list: () => Effect.succeed({ data: [] }),
      default: () => Effect.succeed({ data: undefined }),
    },
    permission: {
      hook: (_name: string, callback: (event: any) => any) => {
        evaluate = callback
        return Effect.succeed({ dispose: Effect.void })
      },
    },
    command: {
      transform: (callback: (editor: any) => void) => {
        callback({ add: () => {} })
        return Effect.succeed({ dispose: Effect.void })
      },
    },
    rpc: {
      register: () =>
        Effect.succeed({
          dispose: Effect.void,
          events: { emit: () => Effect.void },
        }),
    },
    event: {
      subscribe: () => Stream.empty,
    },
    experimental: {
      generate: {
        text: (input: any) => {
          generateCalls.push(input)
          return Effect.succeed({ text: "ALLOW: safe read-only command" })
        },
        decisions: () => Effect.succeed({ answers: [] }),
      },
    },
  }

  await Effect.runPromise(Effect.scoped(plugin.effect(rawHost)))
  assert.equal(typeof evaluate, "function")
  const event = makeEvent()
  await Effect.runPromise(evaluate!(event))
  assert.equal(event.effect, "allow")
  assert.equal(generateCalls.length, 1)
  assert.equal(generateCalls[0].system, COPILOT_JUDGE_SYSTEM_PROMPT.trimEnd())
  assert.match(generateCalls[0].prompt, /## Session context/)
  assert.ok(!generateCalls[0].prompt.includes(COPILOT_JUDGE_SYSTEM_PROMPT.trimEnd()))
})
