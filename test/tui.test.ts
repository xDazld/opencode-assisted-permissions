import test from "node:test"
import assert from "node:assert/strict"
import tuiPlugin, { TUI_PLUGIN_ID } from "../src/tui.tsx"
import { pendingPermissionBanner, pendingPermissionReasons } from "../src/tui-reasons.ts"
import { APPROVAL_METADATA_KEY, APPROVAL_SOURCE_ICONS } from "../src/approval-source.ts"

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
        get: (_sessionID: string) => undefined,
        family: (_sessionID: string) => [],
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

test("pendingPermissionReasons shows only the head of the pending queue", () => {
  const reasons = pendingPermissionReasons([
    { id: "per_1", message: "  Assisted Permissions declined: destructive command  " },
    { id: "per_2", message: "Assisted Permissions declined: outside network target" },
    { id: "per_3", message: "The auto-approval judge could not make a valid recommendation." },
  ])
  assert.deepEqual(reasons, [
    { id: "per_1", message: "Assisted Permissions declined: destructive command" },
  ])
})

test("pendingPermissionReasons does not skip ahead when the active request has no message", () => {
  assert.deepEqual(
    pendingPermissionReasons([
      { id: "per_1" },
      { id: "per_2", message: "Assisted Permissions declined: outside network target" },
    ]),
    [],
  )
  assert.deepEqual(
    pendingPermissionReasons([
      { id: "per_1", message: "   " },
      { id: "per_2", message: "Assisted Permissions declined: outside network target" },
    ]),
    [],
  )
})

test("pendingPermissionReasons falls back to an index id when the request has none", () => {
  assert.deepEqual(pendingPermissionReasons([{ message: "no id" }]), [
    { id: "0", message: "no id" },
  ])
})

test("pendingPermissionReasons tolerates missing lists", () => {
  assert.deepEqual(pendingPermissionReasons(undefined), [])
  assert.deepEqual(pendingPermissionReasons([]), [])
})

test("pendingPermissionBanner shows an assisted icon for Assisted Permissions messages", () => {
  assert.deepEqual(
    pendingPermissionBanner([
      {
        id: "per_1",
        message: "  Assisted Permissions declined: destructive command  ",
      },
      { id: "per_2", message: "Assisted Permissions declined: outside network target" },
    ]),
    {
      id: "per_1",
      source: "assisted",
      icon: APPROVAL_SOURCE_ICONS.assisted,
      label: "Assisted Permissions",
      message: "Assisted Permissions declined: destructive command",
    },
  )
})

test("pendingPermissionBanner uses metadata and classifies policy messages", () => {
  assert.deepEqual(
    pendingPermissionBanner([
      {
        id: "per_1",
        message: "This action is too long to review in full, so it requires explicit approval.",
      },
    ]),
    {
      id: "per_1",
      source: "policy",
      icon: APPROVAL_SOURCE_ICONS.policy,
      label: "Policy approval",
      message: "This action is too long to review in full, so it requires explicit approval.",
    },
  )

  assert.deepEqual(
    pendingPermissionBanner([
      {
        id: "per_2",
        message: "Assisted Permissions declined: overridden by metadata",
        metadata: {
          [APPROVAL_METADATA_KEY]: {
            source: "policy",
            icon: APPROVAL_SOURCE_ICONS.policy,
            label: "Policy approval",
          },
        },
      },
    ]),
    {
      id: "per_2",
      source: "policy",
      icon: APPROVAL_SOURCE_ICONS.policy,
      label: "Policy approval",
      message: "Assisted Permissions declined: overridden by metadata",
    },
  )
})

test("pendingPermissionBanner defaults a plain prompt to human and works without a message", () => {
  assert.deepEqual(pendingPermissionBanner([{ id: "per_1" }]), {
    id: "per_1",
    source: "human",
    icon: APPROVAL_SOURCE_ICONS.human,
    label: "Human approval",
  })
  assert.deepEqual(pendingPermissionBanner([{ message: "   " }]), {
    id: "0",
    source: "human",
    icon: APPROVAL_SOURCE_ICONS.human,
    label: "Human approval",
  })
})

test("pendingPermissionBanner only shows the head of the queue and tolerates missing lists", () => {
  assert.equal(pendingPermissionBanner(undefined), undefined)
  assert.equal(pendingPermissionBanner([]), undefined)
  assert.equal(
    pendingPermissionBanner([
      { id: "per_1" },
      { id: "per_2", message: "Assisted Permissions declined: not shown yet" },
    ])?.id,
    "per_1",
  )
})
