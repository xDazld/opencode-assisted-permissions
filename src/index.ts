import { annotateApprovalMetadata, type ApprovalSource } from "./approval-source.js"
import type { PermissionMode } from "./config.js"
import { PERMISSION_MODES, resolveOptions } from "./config.js"
import { AssistedPermissionsApi } from "./rpc.js"
import { AssistedPermissionsReviewer, INVALID_VERDICT_MESSAGE } from "./reviewer.js"
import { SessionTracker } from "./tracker.js"
import type { AssistedPermissionsContext, PermissionEvaluation } from "./types.js"
import { createEffectEntrypoint } from "./effect-adapter.js"

export { AssistedPermissionsApi } from "./rpc.js"
export {
  AssistedPermissionsReviewer,
  ACTION_TOO_LONG_MESSAGE,
  INVALID_VERDICT_MESSAGE,
  type ReviewOutcome,
  type ReviewStats,
} from "./reviewer.js"
export {
  APPROVAL_ICONS,
  APPROVAL_LABELS,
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
  type ApprovalSource,
} from "./approval-source.js"
export {
  DEFAULT_OPTIONS,
  PERMISSION_MODES,
  isPermissionMode,
  parseJudgeModel,
  resolveOptions,
  type AssistedPermissionsOptions,
  type JudgeModelRef,
  type PermissionMode,
} from "./config.js"
export {
  C4_ASSISTED_PERMISSIONS_POLICY,
  C4_AUTO_APPROVE_MESSAGE,
  C4_PREDICATE_INSTRUCTIONS,
  C4_PREDICATE_MESSAGES,
  C4_PREDICATE_NAMES,
  type C4PredicateName,
} from "./copilot-decision-prompt.js"
export {
  DECISION_IMMEDIATE_DENY_PREDICATES,
  DECISION_PREDICATE_NAMES,
  DECISION_PREDICATE_ORDER,
  DECISION_QUESTIONS,
  interpretDecisionAnswers,
  type DecisionPreflightOutcome,
  type DecisionProbabilities,
} from "./decision.js"
export {
  COPILOT_JUDGE_SYSTEM_PROMPT,
  buildDecisionPrompt,
  buildJudgePrompt,
  buildJudgeRequest,
  renderPermissionRequest,
  resolveOpenCodeTemporaryDirectory,
  TEMP_DIRECTORY_NOTE,
  VERDICT_FORMAT_REMINDER,
} from "./prompt.js"
export { parseJudgeVerdict, type JudgeVerdict } from "./verdict.js"
export { THINKING_LEVEL_ORDER, lowestThinkingVariant, type ThinkingVariant } from "./variant.js"
export { renderTranscript, truncateText, countHumanMessages, countHumanMessagesBefore } from "./transcript.js"
export { SessionTracker, type RetainedDecision } from "./tracker.js"
export {
  classifyAllowOrigin,
  findWinningRule,
  isCatchAllAllowRule,
  matchPermissionPattern,
  matchPermissionRule,
  type AllowOrigin,
} from "./permissions.js"
export {
  pendingPermissionBanner,
  pendingPermissionReasons,
  type PendingPermissionBanner,
  type PendingPermissionReason,
} from "./tui-reasons.js"
export type {
  AgentInfoLike,
  AssistedPermissionsContext,
  PermissionEvaluation,
  PermissionRule,
} from "./types.js"

export const PLUGIN_ID = "opencode-assisted-permissions"
export const COMMAND_NAME = "assisted-permissions"

function usageText(): string {
  return [
    "Assisted Permissions",
    `Usage: /${COMMAND_NAME} [status | ${PERMISSION_MODES.join(" | ")}]`,
    "Modes:",
    "- assisted: an LLM safety judge auto-approves requests it judges safe; others prompt you.",
    "- manual: require approval for each request (default OpenCode behavior).",
    "- allow-all: auto-approve all permission requests that are not explicitly denied.",
    "Assisted Permissions are not a security boundary and may approve dangerous or unintended actions.",
  ].join("\n")
}

async function registerCommand(
  ctx: AssistedPermissionsContext,
  reviewer: AssistedPermissionsReviewer,
  logger: (message: string, detail?: unknown) => void,
): Promise<{ dispose?(): Promise<void> | void } | undefined> {
  if (!ctx.command?.transform) return undefined
  try {
    return await ctx.command.transform((editor) => {
      editor.add({
        name: COMMAND_NAME,
        description: "Show or set the Assisted Permissions mode for this session (assisted, manual, allow-all)",
        execute: async ({ sessionID, prompt }) => {
          const argument = (prompt?.text ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? ""
          let text: string
          if (!argument || argument === "status") {
            const mode = reviewer.getMode(sessionID)
            text = `Assisted Permissions mode for this session: ${mode}\n\n${usageText()}`
          } else if ((PERMISSION_MODES as readonly string[]).includes(argument)) {
            const mode = reviewer.setMode(argument as PermissionMode, sessionID)
            text = `Assisted Permissions mode for this session set to: ${mode}`
          } else {
            text = `Unknown Assisted Permissions argument "${argument}".\n\n${usageText()}`
          }
          try {
            await ctx.session.synthetic?.({
              sessionID,
              text,
              description: "Assisted Permissions",
              resume: false,
            })
          } catch (error) {
            logger("could not publish command response", error)
          }
        },
      })
    })
  } catch (error) {
    logger("could not register the command", error)
    return undefined
  }
}

async function registerRpc(
  ctx: AssistedPermissionsContext,
  reviewer: AssistedPermissionsReviewer,
  logger: (message: string, detail?: unknown) => void,
): Promise<{ dispose?(): Promise<void> | void } | undefined> {
  if (!ctx.rpc?.register) return undefined
  try {
    return await ctx.rpc.register(AssistedPermissionsApi, {
      status: async (input) => {
        const { sessionID } = (input ?? {}) as { sessionID?: string }
        const stats = reviewer.stats()
        return {
          mode: reviewer.getMode(sessionID),
          defaultMode: reviewer.getMode(),
          reviewed: stats.reviewed,
          approved: stats.approved,
          declined: stats.declined,
          failed: stats.failed,
        }
      },
      setMode: async (input) => {
        const { sessionID, mode } = (input ?? {}) as { sessionID?: string; mode: PermissionMode }
        reviewer.setMode(mode, sessionID)
        return {
          mode: reviewer.getMode(sessionID),
          defaultMode: reviewer.getMode(),
        }
      },
    })
  } catch (error) {
    logger("could not register RPC methods", error)
    return undefined
  }
}

function startEventTracking(
  ctx: AssistedPermissionsContext,
  tracker: SessionTracker,
  logger: (message: string, detail?: unknown) => void,
): AbortController {
  const controller = new AbortController()
  if (!ctx.event?.subscribe) return controller

  void (async () => {
    try {
      const iterator = ctx.event!.subscribe({
        types: ["permission.asked", "permission.replied"],
        signal: controller.signal,
      })
      for await (const event of iterator) {
        if (controller.signal.aborted) break
        if (event.type === "permission.asked") {
          tracker.recordAsked((event.data ?? {}) as any)
        } else if (event.type === "permission.replied") {
          tracker.recordReplied((event.data ?? {}) as any)
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) logger("event tracking stopped", error)
    }
  })()

  return controller
}

const plugin = {
  id: PLUGIN_ID,
  async setup(ctx: AssistedPermissionsContext) {
    const context = ctx as unknown as AssistedPermissionsContext
    const options = resolveOptions(context.options)
    const logger = options.debug
      ? (message: string, detail?: unknown) => {
          console.debug(`[${PLUGIN_ID}] ${message}`, detail ?? "")
        }
      : () => {}

    const tracker = new SessionTracker()
    const reviewer = new AssistedPermissionsReviewer(context, tracker, options, logger)
    const eventController = startEventTracking(context, tracker, logger)
    const approvalSources = new Map<string, ApprovalSource>()
    const toolSourceKey = (messageID: string, id: string) => `${messageID}\u0000${id}`

    const permissionRegistration = await ctx.permission.hook("evaluate", async (event) => {
      const permissionEvent = event as PermissionEvaluation
      const originalEffect = permissionEvent.effect
      try {
        const outcome = await reviewer.review(permissionEvent)
        if (outcome.approvalSource && permissionEvent.source?.type === "tool") {
          approvalSources.set(
            toolSourceKey(permissionEvent.source.messageID, permissionEvent.source.id),
            outcome.approvalSource,
          )
          if (approvalSources.size > 1000) {
            const oldest = approvalSources.keys().next().value
            if (oldest !== undefined) approvalSources.delete(oldest)
          }
        }
        if (!outcome.allowed && outcome.approvalSource) {
          annotateApprovalMetadata(permissionEvent.metadata, outcome.approvalSource)
        }
        if (originalEffect === "allow") {
          if (!outcome.convertedDefaultAllow) return
          if (outcome.allowed) {
            permissionEvent.effect = "allow"
            return
          }
          permissionEvent.effect = "ask"
          if (outcome.message) permissionEvent.message = outcome.message
          return
        }
        if (permissionEvent.effect !== "ask") return
        if (outcome.allowed) {
          permissionEvent.effect = "allow"
          if (outcome.message) permissionEvent.message = outcome.message
        } else if (outcome.message) {
          permissionEvent.effect = "ask"
          permissionEvent.message = outcome.message
        }
      } catch (error) {
        // Fail closed: never weaken an ask (or a converted default allow) into an allow.
        if (permissionEvent.effect === "ask" || originalEffect === "allow") {
          permissionEvent.effect = "ask"
          permissionEvent.message = `${INVALID_VERDICT_MESSAGE} (${error instanceof Error ? error.message : String(error)}) Asking the user to confirm.`
        }
        logger("permission evaluation failed", error)
      }
    })

    const commandRegistration = await registerCommand(context, reviewer, logger)
    const rpcRegistration = await registerRpc(context, reviewer, logger)
    const toolRegistration = context.tool?.hook
      ? await context.tool
          .hook("execute.after", (event) => {
            const key = toolSourceKey(event.messageID, event.id)
            const source = approvalSources.get(key)
            if (!source) return
            const target = event.status === "completed" ? event.result : event.error
            if (!target || typeof target !== "object") return
            if (!target.metadata || typeof target.metadata !== "object" || Array.isArray(target.metadata)) {
              target.metadata = {}
            }
            annotateApprovalMetadata(target.metadata, source)
            approvalSources.delete(key)
          })
          .catch((error) => {
            logger("could not register the tool hook", error)
            return undefined
          })
      : undefined

    return async () => {
      eventController.abort()
      await Promise.allSettled([
        permissionRegistration?.dispose?.(),
        commandRegistration?.dispose?.(),
        rpcRegistration?.dispose?.(),
        toolRegistration?.dispose?.(),
      ])
    }
  },
}

export default {
  ...plugin,
  effect: createEffectEntrypoint(plugin.setup),
}
