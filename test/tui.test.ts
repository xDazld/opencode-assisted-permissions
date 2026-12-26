import test from "node:test"
import assert from "node:assert/strict"
import tuiPlugin, { TUI_PLUGIN_ID } from "../src/tui.ts"

function makeTuiContext() {
  const handlers = new Map<string, (event: any) => void>()
  const toasts: any[] = []
  const context: any = {
    data: {
      on: (type: string, handler: (event: any) => void) => {
        handlers.set(type, handler)
        return () => handlers.delete(type)
      },
    },
    ui: {
      toast: {
        show: (toast: any) => toasts.push(toast),
      },
    },
  }
  return { context, handlers, toasts }
}

test("tui plugin exposes its id", () => {
  assert.equal(tuiPlugin.id, TUI_PLUGIN_ID)
})

test("shows a toast with the permission message for assisted permission prompts", async () => {
  const harness = makeTuiContext()
  const cleanup = await tuiPlugin.setup(harness.context)
  const handler = harness.handlers.get("permission.asked")
  assert.equal(typeof handler, "function")

  handler!({
    type: "permission.asked",
    data: {
      id: "per_1",
      sessionID: "ses_1",
      action: "shell",
      resources: ["rm -rf dist"],
      message: "Assisted Permissions declined: destructive command needs confirmation",
    },
  })

  assert.equal(harness.toasts.length, 1)
  assert.equal(harness.toasts[0].title, "Assisted Permissions")
  assert.equal(
    harness.toasts[0].message,
    "Assisted Permissions declined: destructive command needs confirmation",
  )
  assert.equal(harness.toasts[0].variant, "warning")
  assert.equal(harness.toasts[0].sessionID, "ses_1")

  if (typeof cleanup === "function") await cleanup()
  assert.equal(harness.handlers.has("permission.asked"), false)
})

test("ignores permission requests without a message", async () => {
  const harness = makeTuiContext()
  const cleanup = await tuiPlugin.setup(harness.context)
  harness.handlers.get("permission.asked")!({
    type: "permission.asked",
    data: { id: "per_1", sessionID: "ses_1", action: "shell", resources: ["ls"] },
  })
  assert.equal(harness.toasts.length, 0)
  if (typeof cleanup === "function") await cleanup()
})

test("shows a generic permission reason toast for non-assisted messages", async () => {
  const harness = makeTuiContext()
  const cleanup = await tuiPlugin.setup(harness.context)
  harness.handlers.get("permission.asked")!({
    type: "permission.asked",
    data: {
      id: "per_1",
      sessionID: "ses_1",
      action: "shell",
      resources: ["ls"],
      message: "Blocked by custom policy",
    },
  })
  assert.equal(harness.toasts.length, 1)
  assert.equal(harness.toasts[0].title, "Permission reason")
  if (typeof cleanup === "function") await cleanup()
})
