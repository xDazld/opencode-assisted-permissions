import type { ApprovalSource } from "./approval-source.js"
import type { PermissionRequestSnapshot, PermissionRule } from "./types.js"

export type RetainedDecisionSource = "human_response" | "assisted_approval"
export type RetainedDecisionResult = "approved" | "denied"

export interface RetainedDecision {
  readonly sequence: number
  readonly source: RetainedDecisionSource
  readonly approvalSource?: ApprovalSource
  readonly result: RetainedDecisionResult
  readonly reply?: "once" | "always" | "reject"
  readonly reason?: string
  /** Number of human messages that existed when the decision was recorded, when known. */
  readonly precedingHumanMessageCount?: number
  readonly request: PermissionRequestSnapshot
}

export interface PermissionAskedData {
  readonly id?: string
  readonly sessionID?: string
  readonly action?: string
  readonly resources?: readonly string[]
  readonly save?: readonly string[]
  readonly metadata?: Record<string, unknown>
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string }
  readonly agent?: string
}

export interface PermissionRepliedData {
  readonly sessionID?: string
  readonly requestID?: string
  readonly reply?: "once" | "always" | "reject"
}

interface PendingPermission {
  readonly request: PermissionRequestSnapshot
  readonly save: readonly string[]
}

function asSnapshot(data: PermissionAskedData): PermissionRequestSnapshot | undefined {
  if (!data || typeof data.sessionID !== "string" || typeof data.action !== "string") return undefined
  if (!Array.isArray(data.resources)) return undefined
  return {
    sessionID: data.sessionID,
    ...(typeof data.agent === "string" ? { agent: data.agent } : {}),
    action: data.action,
    resources: data.resources.filter((entry): entry is string => typeof entry === "string"),
    ...(data.metadata ? { metadata: data.metadata } : {}),
    ...(data.source ? { source: data.source } : {}),
  }
}

/**
 * Retains session-scoped permission evidence so later judge calls can see prior human
 * permission answers and prior Assisted Permissions denials, matching the judge prompt's
 * `retained settlement records` model.
 */
export class SessionTracker {
  private readonly pending = new Map<string, PendingPermission>()
  private readonly decisions = new Map<string, RetainedDecision[]>()
  private readonly savedApprovals: PermissionRule[] = []
  private sequence = 0

  recordAsked(data: PermissionAskedData): void {
    const request = asSnapshot(data)
    if (!request || typeof data.id !== "string") return
    const save = Array.isArray(data.save)
      ? data.save.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
      : []
    this.pending.set(data.id, { request, save })
  }

  recordReplied(data: PermissionRepliedData): void {
    if (!data || typeof data.requestID !== "string") return
    const pending = this.pending.get(data.requestID)
    this.pending.delete(data.requestID)
    if (!pending) return
    const reply = data.reply === "once" || data.reply === "always" || data.reply === "reject" ? data.reply : undefined
    if (!reply) return
    if (reply === "always") {
      for (const resource of pending.save) {
        this.rememberSavedApproval({
          action: pending.request.action,
          resource,
          effect: "allow",
          saved: true,
        })
      }
    }
    this.append({
      sequence: ++this.sequence,
      source: "human_response",
      approvalSource: "human",
      result: reply === "reject" ? "denied" : "approved",
      reply,
      request: pending.request,
    })
  }

  /**
   * Rules reconstructed from "Allow always" replies in this plugin instance.
   * OpenCode applies saved project approvals during rule evaluation but does not
   * include them in Agent.Info.permissions or the permission event, so the plugin
   * must retain them from the permission.asked/permission.replied event stream.
   */
  getSavedApprovals(): readonly PermissionRule[] {
    return this.savedApprovals
  }

  private rememberSavedApproval(rule: PermissionRule): void {
    const existing = this.savedApprovals.findIndex(
      (entry) => entry.action === rule.action && entry.resource === rule.resource,
    )
    if (existing >= 0) this.savedApprovals.splice(existing, 1)
    this.savedApprovals.push(rule)
    if (this.savedApprovals.length > 200) this.savedApprovals.shift()
  }

  recordJudgeDecision(
    request: PermissionRequestSnapshot,
    result: RetainedDecisionResult,
    reason: string,
    precedingHumanMessageCount?: number,
  ): void {
    this.append({
      sequence: ++this.sequence,
      source: "assisted_approval",
      approvalSource: "assisted",
      result,
      reason,
      ...(precedingHumanMessageCount !== undefined ? { precedingHumanMessageCount } : {}),
      request,
    })
  }

  getDecisions(sessionID: string): readonly RetainedDecision[] {
    return this.decisions.get(sessionID) ?? []
  }

  getPendingCount(): number {
    return this.pending.size
  }

  private append(decision: RetainedDecision): void {
    const list = this.decisions.get(decision.request.sessionID) ?? []
    list.push(decision)
    this.decisions.set(decision.request.sessionID, list)
  }
}
