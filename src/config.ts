export const PERMISSION_MODES = ["assisted", "manual", "allow-all"] as const

export type PermissionMode = (typeof PERMISSION_MODES)[number]

export interface JudgeModelRef {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export interface AssistedPermissionsOptions {
  /** Default permission mode for sessions without an explicit override. */
  readonly mode: PermissionMode
  /** Optional model used for the safety judge. Defaults to the session's model. */
  readonly model?: JudgeModelRef
  /**
   * Optional decision model used for the Copilot-style C4 predicate preflight.
   * `false` disables the preflight; `undefined` discovers the first available
   * decision model from the OpenCode model catalog.
   */
  readonly decisionModel?: JudgeModelRef | false
  /** Probability at or above which a decision-model predicate is treated as settled true. */
  readonly decisionThreshold: number
  /** Maximum time to wait for the decision-model preflight. */
  readonly decisionTimeoutMs: number
  /** User-authored instructions appended to the judge prompt. */
  readonly instructions: string
  /** Maximum time to wait for the judge's reply. */
  readonly timeoutMs: number
  /** Requests whose rendered JSON exceeds this are sent to the user. */
  readonly maxActionChars: number
  /** Maximum characters kept for one transcript message. */
  readonly maxMessageChars: number
  /** Maximum characters kept for one tool result. */
  readonly maxToolOutputChars: number
  /** Maximum characters kept for the whole rendered transcript. */
  readonly maxTranscriptChars: number
  /** Maximum retained permission decisions included in the judge prompt. */
  readonly maxRetainedDecisions: number
  /** Actions that Assisted Permissions never auto-approves. */
  readonly alwaysAskActions: ReadonlySet<string>
  readonly debug: boolean
}

export const DEFAULT_OPTIONS: AssistedPermissionsOptions = {
  mode: "assisted",
  decisionThreshold: 0.9,
  decisionTimeoutMs: 15_000,
  instructions: "",
  timeoutMs: 60_000,
  maxActionChars: 64_000,
  maxMessageChars: 20_000,
  maxToolOutputChars: 4_000,
  maxTranscriptChars: 200_000,
  maxRetainedDecisions: 50,
  alwaysAskActions: new Set<string>(),
  debug: false,
}

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === "string" && (PERMISSION_MODES as readonly string[]).includes(value)
}

function positiveNumber(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback
  return Math.floor(value)
}

function nonNegativeNumber(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback
  return Math.floor(value)
}

function probability(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value >= 1) return fallback
  return value
}

function decisionModelOption(value: unknown): JudgeModelRef | false | undefined {
  if (value === false) return false
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()
    if (normalized === "off" || normalized === "none" || normalized === "disabled" || normalized === "false") {
      return false
    }
  }
  return parseJudgeModel(value)
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : []
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0).map((entry) => entry.trim())
}

/**
 * Parses a judge model from either `{ providerID, id, variant? }`, an object using
 * `modelID`/`model`, or a `providerID/modelID` (optionally `#variant`) string.
 */
export function parseJudgeModel(value: unknown): JudgeModelRef | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const hash = trimmed.indexOf("#")
    const variant = hash >= 0 ? trimmed.slice(hash + 1).trim() || undefined : undefined
    const reference = hash >= 0 ? trimmed.slice(0, hash) : trimmed
    const slash = reference.indexOf("/")
    if (slash <= 0 || slash === reference.length - 1) return undefined
    const providerID = reference.slice(0, slash).trim()
    const id = reference.slice(slash + 1).trim()
    if (!providerID || !id) return undefined
    return variant ? { providerID, id, variant } : { providerID, id }
  }
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  const providerID = typeof record.providerID === "string" ? record.providerID.trim() : ""
  const id =
    typeof record.id === "string"
      ? record.id.trim()
      : typeof record.modelID === "string"
        ? record.modelID.trim()
        : typeof record.model === "string"
          ? record.model.trim()
          : ""
  if (!providerID || !id) return undefined
  const variant = typeof record.variant === "string" && record.variant.trim() ? record.variant.trim() : undefined
  return variant ? { providerID, id, variant } : { providerID, id }
}

/**
 * Resolves plugin options from `opencode.json(c)`.
 *
 * Accepted aliases mirror the Copilot settings this port was based on:
 * - `mode`, `permissionMode`, `defaultPermissionMode`
 * - `model`, `judgeModel`
 * - `instructions`, `assistedApprovalInstructions`
 * - `alwaysAskActions`, `excludeActions`
 */
export function resolveOptions(raw: Record<string, unknown> | undefined): AssistedPermissionsOptions {
  const input = raw ?? {}
  const rawMode = input.mode ?? input.permissionMode ?? input.defaultPermissionMode
  // Missing values use the assisted default; invalid values fail closed to manual approval.
  const mode: PermissionMode = rawMode === undefined ? DEFAULT_OPTIONS.mode : isPermissionMode(rawMode) ? rawMode : "manual"

  const model = parseJudgeModel(input.model ?? input.judgeModel)
  const rawDecisionModel = input.decisionModel ?? input.judgeDecisionModel
  const decisionModel =
    input.useDecisionModel === false
      ? false
      : rawDecisionModel === undefined
        ? undefined
        : decisionModelOption(rawDecisionModel)
  const instructionsValue = input.instructions ?? input.assistedApprovalInstructions
  const instructions = typeof instructionsValue === "string" ? instructionsValue : ""
  const alwaysAskActions = new Set([
    ...stringList(input.alwaysAskActions),
    ...stringList(input.excludeActions),
  ])

  return {
    mode,
    ...(model ? { model } : {}),
    ...(decisionModel !== undefined ? { decisionModel } : {}),
    decisionThreshold: probability(input.decisionThreshold, DEFAULT_OPTIONS.decisionThreshold),
    decisionTimeoutMs: positiveNumber(input.decisionTimeoutMs, DEFAULT_OPTIONS.decisionTimeoutMs),
    instructions,
    timeoutMs: positiveNumber(input.timeoutMs, DEFAULT_OPTIONS.timeoutMs),
    maxActionChars: positiveNumber(input.maxActionChars, DEFAULT_OPTIONS.maxActionChars),
    maxMessageChars: positiveNumber(input.maxMessageChars, DEFAULT_OPTIONS.maxMessageChars),
    maxToolOutputChars: nonNegativeNumber(input.maxToolOutputChars, DEFAULT_OPTIONS.maxToolOutputChars),
    maxTranscriptChars: positiveNumber(input.maxTranscriptChars, DEFAULT_OPTIONS.maxTranscriptChars),
    maxRetainedDecisions: nonNegativeNumber(input.maxRetainedDecisions, DEFAULT_OPTIONS.maxRetainedDecisions),
    alwaysAskActions,
    debug: input.debug === true,
  }
}
