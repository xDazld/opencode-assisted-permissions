import test from "node:test"
import assert from "node:assert/strict"
import { SessionTracker } from "../src/tracker.ts"

function ask(data: Record<string, unknown>) {
  return {
    id: "perm_1",
    sessionID: "ses_1",
    agent: "build",
    action: "shell",
    resources: ["ls -la"],
    save: ["ls *"],
    ...data,
  }
}

test("Allow always records saved approval rules from the request's save patterns", () => {
  const tracker = new SessionTracker()
  tracker.recordAsked(ask({ save: ["ls *", "git status *"] }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "perm_1", reply: "always" })

  assert.deepEqual(tracker.getSavedApprovals(), [
    { action: "shell", resource: "ls *", effect: "allow", saved: true },
    { action: "shell", resource: "git status *", effect: "allow", saved: true },
  ])
  const decisions = tracker.getDecisions("ses_1")
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0]!.reply, "always")
})

test("Allow once and deny do not create saved approval rules", () => {
  const tracker = new SessionTracker()
  tracker.recordAsked(ask({ id: "perm_once" }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "perm_once", reply: "once" })
  tracker.recordAsked(ask({ id: "perm_reject" }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "perm_reject", reply: "reject" })
  assert.deepEqual(tracker.getSavedApprovals(), [])
})

test("Allow always without save patterns creates no saved approval", () => {
  const tracker = new SessionTracker()
  tracker.recordAsked(ask({ save: undefined }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "perm_1", reply: "always" })
  assert.deepEqual(tracker.getSavedApprovals(), [])
})

test("duplicate saved approvals are deduplicated and moved to the end", () => {
  const tracker = new SessionTracker()
  tracker.recordAsked(ask({ id: "p1", save: ["ls *"] }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "p1", reply: "always" })
  tracker.recordAsked(ask({ id: "p2", save: ["git status *"] }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "p2", reply: "always" })
  tracker.recordAsked(ask({ id: "p3", save: ["ls *"] }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "p3", reply: "always" })

  assert.deepEqual(
    tracker.getSavedApprovals().map((rule) => rule.resource),
    ["git status *", "ls *"],
  )
})

test("retained decisions record whether a human or Assisted Permissions decided", () => {
  const tracker = new SessionTracker()
  tracker.recordAsked(ask({ id: "perm_1" }))
  tracker.recordReplied({ sessionID: "ses_1", requestID: "perm_1", reply: "once" })
  tracker.recordJudgeDecision(
    {
      sessionID: "ses_1",
      action: "shell",
      resources: ["git push origin main"],
      source: { type: "tool", messageID: "m2", id: "call_2" },
    },
    "denied",
    "needs confirmation",
  )
  const decisions = tracker.getDecisions("ses_1")
  assert.equal(decisions[0]!.approvalSource, "human")
  assert.equal(decisions[1]!.approvalSource, "assisted")
})
