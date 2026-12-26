import test from "node:test"
import assert from "node:assert/strict"
import tuiPlugin, { TUI_PLUGIN_ID } from "../src/tui.tsx"
import { pendingPermissionReasons } from "../src/tui-reasons.ts"

function makeTuiContext(permissions: any[] = []) {
  const slots: any[] = []
  const context: any = {
    theme: {
      text: {
        base: "#ffffff",
        feedback: { warning: { base: "#ffff00" } },
      },
    },
    data: {
      session: {
        permission: {
          list: (_sessionID: string) => permissions,
        },
      },
    },
    ui: {
      slot: (claim: any) => {
        slots.push(claim)
        return () => {
          slots.splice(slots.indexOf(claim), 1)
        }
      },
    },
  }
  return { context, slots }
}

test("tui plugin exposes its id", () => {
  assert.equal(tuiPlugin.id, TUI_PLUGIN_ID)
})

test("registers a reason banner directly above the session composer/permission prompt", async () => {
  const harness = makeTuiContext()
  const cleanup = await tuiPlugin.setup(harness.context)
  assert.equal(harness.slots.length, 1)
  assert.equal(harness.slots[0].append, "session.composer.top")
  assert.equal(typeof harness.slots[0].render, "function")
  // Rendering uses the OpenTUI/Solid JSX runtime supplied by OpenCode's TUI process.
  // The reactive data extraction is covered by pendingPermissionReasons tests below.

  if (typeof cleanup === "function") await cleanup()
  assert.equal(harness.slots.length, 0)
})

test("pendingPermissionReasons filters empty messages, trims text and keeps request order", () => {
  const reasons = pendingPermissionReasons([
    { id: "per_1", message: "  Assisted Permissions declined: destructive command  " },
    { id: "per_2", message: "   " },
    { id: "per_3" },
    { id: "per_4", message: "The auto-approval judge could not make a valid recommendation." },
    { message: "no id" },
  ])
  assert.deepEqual(reasons, [
    { id: "per_1", message: "Assisted Permissions declined: destructive command" },
    {
      id: "per_4",
      message: "The auto-approval judge could not make a valid recommendation.",
    },
    { id: "2", message: "no id" },
  ])
})

test("pendingPermissionReasons tolerates missing lists", () => {
  assert.deepEqual(pendingPermissionReasons(undefined), [])
  assert.deepEqual(pendingPermissionReasons([]), [])
})
