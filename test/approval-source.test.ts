import test from "node:test"
import assert from "node:assert/strict"
import {
  APPROVAL_METADATA_KEY,
  APPROVAL_SOURCES,
  APPROVAL_SOURCE_ICONS,
  APPROVAL_SOURCE_LABELS,
  annotateApprovalMetadata,
  approvalBadge,
  approvalIcon,
  approvalLabel,
  approvalSourceFromMessage,
  approvalSourceFromMetadata,
  isApprovalSource,
  resolveApprovalSource,
} from "../src/approval-source.ts"

test("every approval source has a distinct icon, label and badge", () => {
  assert.deepEqual([...APPROVAL_SOURCES], ["policy", "human", "assisted"])
  assert.equal(new Set(APPROVAL_SOURCES.map(approvalIcon)).size, 3)
  assert.equal(new Set(APPROVAL_SOURCES.map(approvalLabel)).size, 3)
  for (const source of APPROVAL_SOURCES) {
    assert.equal(approvalIcon(source), APPROVAL_SOURCE_ICONS[source])
    assert.equal(approvalLabel(source), APPROVAL_SOURCE_LABELS[source])
    assert.equal(approvalBadge(source), `${APPROVAL_SOURCE_ICONS[source]} ${APPROVAL_SOURCE_LABELS[source]}`)
  }
  assert.equal(isApprovalSource("policy"), true)
  assert.equal(isApprovalSource("chain"), false)
  assert.equal(isApprovalSource(undefined), false)
})

test("approvalSourceFromMessage classifies Assisted Permissions messages", () => {
  assert.equal(
    approvalSourceFromMessage(
      "Assisted Permissions declined: destructive command needs confirmation",
    ),
    "assisted",
  )
  assert.equal(
    approvalSourceFromMessage("Assisted Permissions approved: safe read-only command"),
    "assisted",
  )
  assert.equal(
    approvalSourceFromMessage(
      "The auto-approval judge could not make a valid recommendation. (judge request failed) Asking the user to confirm.",
    ),
    "assisted",
  )
})

test("approvalSourceFromMessage classifies policy messages", () => {
  assert.equal(approvalSourceFromMessage("Assisted Permissions approved (allow-all mode)."), "policy")
  assert.equal(
    approvalSourceFromMessage(
      'Assisted Permissions does not review "shell" requests; asking for confirmation.',
    ),
    "policy",
  )
  assert.equal(
    approvalSourceFromMessage(
      "This action is too long to review in full, so it requires explicit approval.",
    ),
    "policy",
  )
})

test("approvalSourceFromMessage ignores plain and empty messages", () => {
  assert.equal(approvalSourceFromMessage(undefined), undefined)
  assert.equal(approvalSourceFromMessage(""), undefined)
  assert.equal(approvalSourceFromMessage("   "), undefined)
  assert.equal(approvalSourceFromMessage("Permission required"), undefined)
})

test("annotateApprovalMetadata writes the source, icon and label in place", () => {
  const metadata: Record<string, unknown> = { tool: "shell" }
  annotateApprovalMetadata(metadata, "assisted")
  assert.deepEqual(metadata, {
    tool: "shell",
    approvalSource: "assisted",
    [APPROVAL_METADATA_KEY]: {
      source: "assisted",
      icon: APPROVAL_SOURCE_ICONS.assisted,
      label: APPROVAL_SOURCE_LABELS.assisted,
    },
  })
  assert.equal(approvalSourceFromMetadata(metadata), "assisted")
  assert.equal(resolveApprovalSource({ metadata, message: "winner" }), "assisted")

  // Existing namespaced metadata is preserved when a later source is recorded.
  annotateApprovalMetadata(metadata, "policy")
  const nested = metadata[APPROVAL_METADATA_KEY] as Record<string, unknown>
  assert.equal(nested.source, "policy")
  assert.equal(nested.icon, APPROVAL_SOURCE_ICONS.policy)
  assert.equal(metadata.approvalSource, "policy")
  assert.equal(metadata.tool, "shell")
})

test("annotateApprovalMetadata tolerates missing, non-object and frozen metadata", () => {
  annotateApprovalMetadata(undefined, "human")
  annotateApprovalMetadata("nope", "human")
  annotateApprovalMetadata([], "human")
  const frozen = Object.freeze({ tool: "shell" })
  annotateApprovalMetadata(frozen, "human")
  assert.deepEqual(frozen, { tool: "shell" })
})

test("resolveApprovalSource prefers metadata over the message and falls back to the message", () => {
  const metadata = {}
  annotateApprovalMetadata(metadata, "policy")
  assert.equal(
    resolveApprovalSource({
      metadata,
      message: "Assisted Permissions declined: should be overridden by metadata",
    }),
    "policy",
  )
  assert.equal(
    resolveApprovalSource({
      metadata: {},
      message: "Assisted Permissions declined: metadata has no source",
    }),
    "assisted",
  )
  assert.equal(resolveApprovalSource({ metadata: { approvalSource: "human" } }), "human")
  assert.equal(resolveApprovalSource(undefined), undefined)
  assert.equal(resolveApprovalSource({}), undefined)
})
