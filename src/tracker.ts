import type { PermissionRequestSnapshot } from "./types.js"

export type RetainedDecisionSource = "human_response" | "assisted_approval"
export type RetainedDecisionResult = "approved" | "denied"

export interface RetainedDecision {
  readonly sequence: number
  readonly source: RetainedDecisionSource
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
  private sequence = 0

  recordAsked(data: PermissionAskedData): void {
    const request = asSnapshot(data)
    if (!request || typeof data.id !== "string") return
    this.pending.set(data.id, { request })
  }

  recordReplied(data: PermissionRepliedData): void {
    if (!data || typeof data.requestID !== "string") return
    const pending = this.pending.get(data.requestID)
    this.pending.delete(data.requestID)
    if (!pending) return
    const reply = data.reply === "once" || data.reply === "always" || data.reply === "reject" ? data.reply : undefined
    if (!reply) return
    this.append({
      sequence: ++this.sequence,
      source: "human_response",
      result: reply === "reject" ? "denied" : "approved",
      reply,
      request: pending.request,
    })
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
