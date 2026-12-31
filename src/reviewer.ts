import type { ApprovalSource } from "./approval-source.js"
import type { AssistedPermissionsOptions, JudgeModelRef, PermissionMode } from "./config.js"
import {
  DECISION_QUESTIONS,
  interpretDecisionAnswers,
  type DecisionPreflightOutcome,
} from "./decision.js"
import { classifyAllowOrigin, type AllowOrigin } from "./permissions.js"
import { buildDecisionPrompt, buildJudgeRequest, renderPermissionRequest } from "./prompt.js"
import { renderTranscript } from "./transcript.js"
import type {
  AgentInfoLike,
  AssistedPermissionsContext,
  ModelListEntry,
  PermissionEvaluation,
  PermissionRequestSnapshot,
  PermissionRule,
  SessionMessage,
} from "./types.js"
import type { JudgeVerdict } from "./verdict.js"
import { parseJudgeVerdict } from "./verdict.js"
import type { SessionTracker } from "./tracker.js"
import { countHumanMessagesBefore } from "./transcript.js"
import { lowestThinkingVariant } from "./variant.js"

export const ACTION_TOO_LONG_MESSAGE =
  "This action is too long to review in full, so it requires explicit approval."
export const INVALID_VERDICT_MESSAGE =
  "The auto-approval judge could not make a valid recommendation."

export type DebugLogger = (message: string, detail?: unknown) => void

export interface ReviewOutcome {
  readonly allowed: boolean
  readonly reviewed: boolean
  readonly verdict?: JudgeVerdict
  readonly reason?: string
  readonly message?: string
  readonly failure?: string
  /** True when an allow from the default `{ action: "*", resource: "*", effect: "allow" }` rule was reviewed. */
  readonly convertedDefaultAllow?: boolean
  /** Who supplied (or is being asked to supply) the permission for this request. */
  readonly approvalSource?: ApprovalSource
}

export interface ReviewStats {
  readonly reviewed: number
  readonly approved: number
  readonly declined: number
  readonly failed: number
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function toSnapshot(event: PermissionEvaluation): PermissionRequestSnapshot {
  return {
    sessionID: event.sessionID,
    ...(event.agent ? { agent: event.agent } : {}),
    action: event.action,
    resources: [...event.resources],
    ...(event.metadata ? { metadata: event.metadata } : {}),
    ...(event.source ? { source: event.source } : {}),
  }
}

export class AssistedPermissionsReviewer {
  private readonly sessionModes = new Map<string, PermissionMode>()
  private defaultMode: PermissionMode
  private counts = { reviewed: 0, approved: 0, declined: 0, failed: 0 }

  constructor(
    private readonly ctx: AssistedPermissionsContext,
    private readonly tracker: SessionTracker,
    private readonly options: AssistedPermissionsOptions,
    private readonly logger: DebugLogger = () => {},
  ) {
    this.defaultMode = options.mode
  }

  getMode(sessionID?: string): PermissionMode {
    if (sessionID !== undefined) {
      const override = this.sessionModes.get(sessionID)
      if (override) return override
    }
    return this.defaultMode
  }

  setMode(mode: PermissionMode, sessionID?: string): PermissionMode {
    if (sessionID === undefined) {
      this.defaultMode = mode
    } else {
      this.sessionModes.set(sessionID, mode)
    }
    return this.getMode(sessionID)
  }

  clearSession(sessionID: string): void {
    this.sessionModes.delete(sessionID)
  }

  stats(): ReviewStats {
    return { ...this.counts }
  }

  async review(event: PermissionEvaluation): Promise<ReviewOutcome> {
    if (event.effect === "deny") return { allowed: false, reviewed: false }

    const mode = this.getMode(event.sessionID)
    if (mode === "manual") {
      if (event.effect === "allow") {
        return { allowed: true, reviewed: false, approvalSource: "policy" }
      }
      this.logger("manual approval mode; leaving request for the user", { action: event.action })
      return { allowed: false, reviewed: false, approvalSource: "human" }
    }

    if (mode === "allow-all") {
      if (event.effect === "allow") {
        return { allowed: true, reviewed: false, approvalSource: "policy" }
      }
      this.logger("allow-all mode; approving request", { action: event.action })
      return {
        allowed: true,
        reviewed: false,
        approvalSource: "policy",
        message: "Assisted Permissions approved (allow-all mode).",
      }
    }

    let convertedDefaultAllow = false
    if (event.effect === "allow") {
      const origin = await this.resolveAllowOrigin(event)
      if (origin === "specific") {
        this.logger("leaving a more-specific allow rule untouched", {
          action: event.action,
          resources: event.resources,
        })
        return { allowed: true, reviewed: false, approvalSource: "policy" }
      }
      convertedDefaultAllow = true
      this.logger("converting a default catch-all allow to ask for review", {
        action: event.action,
        resources: event.resources,
        origin,
      })
    }

    const outcome = await this.reviewRequest(event)
    return convertedDefaultAllow ? { ...outcome, convertedDefaultAllow: true } : outcome
  }

  private async reviewRequest(event: PermissionEvaluation): Promise<ReviewOutcome> {
    if (this.options.alwaysAskActions.has(event.action)) {
      return {
        allowed: false,
        reviewed: false,
        approvalSource: "policy",
        message: `Assisted Permissions does not review "${event.action}" requests; asking for confirmation.`,
      }
    }

    const requestJson = renderPermissionRequest(event, this.ctx.location)
    if (requestJson.length > this.options.maxActionChars) {
      return {
        allowed: false,
        reviewed: false,
        approvalSource: "policy",
        message: ACTION_TOO_LONG_MESSAGE,
        failure: "action-too-long",
      }
    }

    let messages: SessionMessage[]
    try {
      const loaded = await this.ctx.session.context({ sessionID: event.sessionID })
      messages = Array.isArray(loaded) ? loaded : []
    } catch (error) {
      return this.failClosed(`could not read session history: ${errorMessage(error)}`)
    }

    const transcript = renderTranscript(messages, {
      maxMessageChars: this.options.maxMessageChars,
      maxToolOutputChars: this.options.maxToolOutputChars,
      maxTranscriptChars: this.options.maxTranscriptChars,
    })

    const decisions = this.tracker.getDecisions(event.sessionID)
    const promptInput = {
      event,
      location: this.ctx.location,
      transcriptText: transcript.text,
      humanMessageCount: transcript.humanMessageCount,
      decisions,
      messages,
      options: this.options,
    }

    // Copilot's C4 Assisted Permissions path asks a decision model to settle
    // concrete risk predicates before requesting a generative verdict.
    const preflight = await this.runDecisionPreflight(promptInput)
    if (preflight?.kind === "allow") {
      this.counts.reviewed += 1
      this.counts.approved += 1
      this.logger("decision model auto-approved", { reason: preflight.reason })
      return {
        allowed: true,
        reviewed: true,
        approvalSource: "assisted",
        reason: preflight.reason,
        message: `Assisted Permissions approved: ${preflight.reason}`,
      }
    }
    if (preflight?.kind === "deny") {
      this.counts.reviewed += 1
      this.counts.declined += 1
      this.logger("decision model declined", {
        predicate: preflight.predicate,
        reason: preflight.reason,
      })
      const preceding =
        countHumanMessagesBefore(messages, event.source?.messageID) ?? transcript.humanMessageCount
      this.tracker.recordJudgeDecision(toSnapshot(event), "denied", preflight.reason, preceding)
      return {
        allowed: false,
        reviewed: true,
        approvalSource: "assisted",
        reason: preflight.reason,
        message: `Assisted Permissions declined: ${preflight.reason}`,
      }
    }
    if (preflight?.kind === "continue") {
      this.logger("decision model was inconclusive; falling back to the generative judge", {
        reason: preflight.reason,
      })
    }

    const request = buildJudgeRequest(promptInput)

    let rawReply: string
    try {
      const model = await this.resolveJudgeModel(event.sessionID)
      rawReply = await withTimeout(
        this.invokeJudge(request, model),
        this.options.timeoutMs,
        "Assisted Permissions judge request",
      )
    } catch (error) {
      return this.failClosed(`judge request failed: ${errorMessage(error)}`)
    }

    const verdict = parseJudgeVerdict(rawReply)
    if (!verdict) {
      return this.failClosed(INVALID_VERDICT_MESSAGE)
    }

    this.counts.reviewed += 1
    this.logger("judge verdict", { verdict: verdict.verdict, reason: verdict.reason })

    if (verdict.verdict === "ALLOW") {
      this.counts.approved += 1
      return {
        allowed: true,
        reviewed: true,
        approvalSource: "assisted",
        verdict,
        reason: verdict.reason,
        message: `Assisted Permissions approved: ${verdict.reason || "no reason given"}`,
      }
    }

    this.counts.declined += 1
    const preceding =
      countHumanMessagesBefore(messages, event.source?.messageID) ?? transcript.humanMessageCount
    this.tracker.recordJudgeDecision(toSnapshot(event), "denied", verdict.reason, preceding)
    return {
      allowed: false,
      reviewed: true,
      approvalSource: "assisted",
      verdict,
      reason: verdict.reason,
      message: `Assisted Permissions declined: ${verdict.reason || "no reason given"}`,
    }
  }

  private async resolveAllowOrigin(event: PermissionEvaluation): Promise<AllowOrigin> {
    let session: { readonly agent?: string; readonly permissions?: readonly PermissionRule[] } | undefined
    try {
      session = await this.ctx.session.get?.({ sessionID: event.sessionID })
    } catch (error) {
      this.logger("session lookup for permission rules failed", {
        sessionID: event.sessionID,
        error: errorMessage(error),
      })
    }

    const agentID = event.agent ?? session?.agent
    const agentRules = await this.loadAgentPermissionRules(agentID)
    const sessionRules = Array.isArray(session?.permissions) ? session.permissions : []
    // OpenCode applies saved "Allow always" project rules during evaluation but
    // does not expose them in Agent.Info.permissions or the permission event.
    const savedRules = this.tracker.getSavedApprovals()

    if (!agentRules && sessionRules.length === 0 && savedRules.length === 0) {
      this.logger("could not read the agent permission rules; treating an allow as catch-all", {
        agent: agentID,
      })
      return "unknown"
    }

    const rules: PermissionRule[] = [...(agentRules ?? []), ...sessionRules, ...savedRules]
    return classifyAllowOrigin(rules, event.action, event.resources)
  }

  private async loadAgentPermissionRules(agentID: string | undefined) {
    if (!agentID || !this.ctx.agent) return undefined
    try {
      const result = await this.ctx.agent.get?.({ agentID })
      const info =
        result && typeof result === "object" && "data" in result
          ? (result as { data?: unknown }).data
          : result
      if (info && typeof info === "object" && Array.isArray((info as { permissions?: unknown }).permissions)) {
        return (info as { permissions: NonNullable<AgentInfoLike["permissions"]> }).permissions
      }
    } catch (error) {
      this.logger("agent lookup for permission rules failed", { agentID, error: errorMessage(error) })
    }

    try {
      const listed = await this.ctx.agent.list?.()
      const agents = Array.isArray(listed)
        ? listed
        : listed && typeof listed === "object" && Array.isArray((listed as { data?: unknown }).data)
          ? (listed as { data: ReadonlyArray<AgentInfoLike> }).data
          : []
      const match = agents.find((entry) => entry?.id === agentID)
      if (match && Array.isArray(match.permissions)) return match.permissions
    } catch (error) {
      this.logger("agent list for permission rules failed", { agentID, error: errorMessage(error) })
    }
    return undefined
  }

  private async runDecisionPreflight(
    input: Parameters<typeof buildDecisionPrompt>[0],
  ): Promise<DecisionPreflightOutcome | undefined> {
    if (this.options.decisionModel === false) return undefined

    const generator = this.ctx.experimental?.generate?.decisions
      ? this.ctx.experimental.generate
      : this.ctx.generate?.decisions
        ? this.ctx.generate
        : undefined
    if (!generator || typeof generator.decisions !== "function") {
      this.logger("no decision generation API available; using the generative judge")
      return undefined
    }

    const model = await this.resolveDecisionModel()
    if (!model) {
      this.logger("no decision model available; using the generative judge")
      return undefined
    }

    const prompt = buildDecisionPrompt(input)
    let answers
    try {
      const result = await withTimeout(
        generator.decisions({
          model,
          input: [{ type: "text", text: prompt }],
          questions: DECISION_QUESTIONS,
        }),
        this.options.decisionTimeoutMs,
        "Assisted Permissions decision request",
      )
      answers = result?.answers
    } catch (error) {
      this.logger("decision model request failed; falling back to the generative judge", {
        error: errorMessage(error),
      })
      return undefined
    }

    return interpretDecisionAnswers(answers, this.options.decisionThreshold)
  }

  private async resolveDecisionModel(): Promise<JudgeModelRef | undefined> {
    if (this.options.decisionModel === false) return undefined
    if (this.options.decisionModel) return this.options.decisionModel

    try {
      const listed = await this.ctx.model?.list?.({ types: ["decision"] })
      const models: ReadonlyArray<ModelListEntry> = Array.isArray(listed)
        ? (listed as ReadonlyArray<ModelListEntry>)
        : listed && typeof listed === "object" && Array.isArray((listed as { data?: unknown }).data)
          ? (listed as { data: ReadonlyArray<ModelListEntry> }).data
          : []
      const usable = models.filter(
        (entry) =>
          entry &&
          typeof entry.providerID === "string" &&
          entry.providerID.length > 0 &&
          (typeof entry.id === "string" || typeof entry.modelID === "string"),
      )
      const selected = usable.find((entry) => entry.enabled !== false) ?? usable[0]
      if (!selected) return undefined
      const id = typeof selected.id === "string" && selected.id ? selected.id : selected.modelID!
      return { providerID: selected.providerID!, id }
    } catch (error) {
      this.logger("could not list decision models", { error: errorMessage(error) })
      return undefined
    }
  }

  private failClosed(reason: string): ReviewOutcome {
    this.counts.failed += 1
    this.logger("failing closed to manual approval", { reason })
    return {
      allowed: false,
      reviewed: false,
      approvalSource: "assisted",
      failure: reason,
      message: `${INVALID_VERDICT_MESSAGE} (${reason}) Asking the user to confirm.`,
    }
  }

  private async resolveJudgeModel(sessionID: string): Promise<JudgeModelRef | undefined> {
    let base: JudgeModelRef | undefined = this.options.model

    if (!base) {
      try {
        const session = await this.ctx.session.get?.({ sessionID })
        if (
          session?.model &&
          typeof session.model.providerID === "string" &&
          typeof session.model.id === "string" &&
          session.model.providerID &&
          session.model.id
        ) {
          base = {
            providerID: session.model.providerID,
            id: session.model.id,
            ...(typeof session.model.variant === "string" && session.model.variant
              ? { variant: session.model.variant }
              : {}),
          }
        }
      } catch (error) {
        this.logger("could not resolve the session model", { error: errorMessage(error) })
      }
    }

    if (!base) {
      try {
        const fallback = await this.ctx.model?.default?.()
        const info = fallback?.data
        if (
          info &&
          typeof info.providerID === "string" &&
          typeof info.id === "string" &&
          info.providerID &&
          info.id
        ) {
          base = {
            providerID: info.providerID,
            id: info.id,
            ...(typeof info.variant === "string" && info.variant ? { variant: info.variant } : {}),
          }
        }
      } catch (error) {
        this.logger("could not resolve the default model", { error: errorMessage(error) })
      }
    }

    if (!base) return undefined

    const variant = await this.resolveLowestThinkingVariant(base)
    if (variant) return { ...base, variant }
    return base
  }

  private async resolveLowestThinkingVariant(model: JudgeModelRef): Promise<string | undefined> {
    try {
      const listed = await this.ctx.model?.list?.()
      const models: ReadonlyArray<ModelListEntry> = Array.isArray(listed)
        ? (listed as ReadonlyArray<ModelListEntry>)
        : listed && typeof listed === "object" && Array.isArray((listed as { data?: unknown }).data)
          ? (listed as { data: ReadonlyArray<ModelListEntry> }).data
          : []
      const info = models.find(
        (entry) =>
          entry &&
          entry.providerID === model.providerID &&
          (entry.id === model.id || entry.modelID === model.id),
      )
      const lowest = lowestThinkingVariant(info?.variants)
      if (lowest) {
        this.logger("using the model's lowest thinking level for the generative judge", {
          model: `${model.providerID}/${model.id}`,
          variant: lowest,
        })
        return lowest
      }
    } catch (error) {
      this.logger("could not resolve the model's thinking levels", { error: errorMessage(error) })
    }
    return model.variant
  }

  private async invokeJudge(
    request: { readonly system: string; readonly prompt: string },
    model: JudgeModelRef | undefined,
  ): Promise<string> {
    const generator = this.ctx.experimental?.generate?.text
      ? this.ctx.experimental.generate
      : this.ctx.generate?.text
        ? this.ctx.generate
        : undefined
    if (!generator || typeof generator.text !== "function") {
      throw new Error("no model generation API is available")
    }
    const result = await generator.text({
      system: request.system,
      prompt: request.prompt,
      ...(model ? { model } : {}),
    })
    if (typeof result === "string") return result
    if (result && typeof result === "object" && typeof (result as { text?: unknown }).text === "string") {
      return (result as { text: string }).text
    }
    throw new Error("the judge returned no text")
  }
}
