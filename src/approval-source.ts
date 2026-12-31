export const APPROVAL_SOURCES = ["policy", "human", "assisted"] as const

export type ApprovalSource = (typeof APPROVAL_SOURCES)[number]

/** Key under which permission-request metadata carries the approval source. */
export const APPROVAL_METADATA_KEY = "assistedPermissions"

export const APPROVAL_SOURCE_ICONS: Readonly<Record<ApprovalSource, string>> = {
  policy: "⚙",
  human: "◉",
  assisted: "△",
}

export const APPROVAL_SOURCE_LABELS: Readonly<Record<ApprovalSource, string>> = {
  policy: "Policy approval",
  human: "Human approval",
  assisted: "Assisted Permissions",
}

export const APPROVAL_ICONS = APPROVAL_SOURCE_ICONS
export const APPROVAL_LABELS = APPROVAL_SOURCE_LABELS

export function isApprovalSource(value: unknown): value is ApprovalSource {
  return typeof value === "string" && (APPROVAL_SOURCES as readonly string[]).includes(value)
}

export function approvalIcon(source: ApprovalSource): string {
  return APPROVAL_SOURCE_ICONS[source]
}

export function approvalLabel(source: ApprovalSource): string {
  return APPROVAL_SOURCE_LABELS[source]
}

export function approvalBadge(source: ApprovalSource): string {
  return `${approvalIcon(source)} ${approvalLabel(source)}`
}

/**
 * Best-effort classification from the message the server plugin sets on a
 * permission request. Explicit metadata also written by the plugin wins over
 * this, but the message keeps older requests (and clients that only forward
 * `message`) attributable.
 */
export function approvalSourceFromMessage(message: unknown): ApprovalSource | undefined {
  if (typeof message !== "string") return undefined
  const text = message.trim()
  if (!text) return undefined
  if (text.startsWith("Assisted Permissions approved (allow-all mode)")) return "policy"
  if (text.startsWith("Assisted Permissions does not review")) return "policy"
  if (text.startsWith("This action is too long")) return "policy"
  if (text.startsWith("Assisted Permissions")) return "assisted"
  if (text.startsWith("The auto-approval judge")) return "assisted"
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

export function approvalSourceFromMetadata(metadata: unknown): ApprovalSource | undefined {
  const record = asRecord(metadata)
  if (!record) return undefined
  const nested = asRecord(record[APPROVAL_METADATA_KEY])
  if (nested) {
    if (isApprovalSource(nested.source)) return nested.source
    if (isApprovalSource(nested.approvalSource)) return nested.approvalSource
  }
  if (isApprovalSource(record.approvalSource)) return record.approvalSource
  return undefined
}

/**
 * Resolves the source for a permission request. The plugin writes metadata
 * when the server hook sees a request that stays pending, so metadata is the
 * authoritative signal; message parsing is the fallback for requests produced
 * before the metadata was attached.
 */
export function resolveApprovalSource(
  input: { readonly metadata?: unknown; readonly message?: unknown } | undefined,
): ApprovalSource | undefined {
  if (!input) return undefined
  return approvalSourceFromMetadata(input.metadata) ?? approvalSourceFromMessage(input.message)
}

/**
 * Adds the source, its icon and label to a permission request's metadata.
 * Mutates the existing metadata object in place because OpenCode keeps the
 * original `metadata` reference from `permission.assert` when it publishes the
 * pending request to clients.
 */
export function annotateApprovalMetadata(metadata: unknown, source: ApprovalSource): void {
  const record = asRecord(metadata)
  if (!record) return
  const nested = asRecord(record[APPROVAL_METADATA_KEY]) ?? {}
  const next = {
    ...nested,
    source,
    icon: approvalIcon(source),
    label: approvalLabel(source),
  }
  try {
    record[APPROVAL_METADATA_KEY] = next
    record.approvalSource = source
  } catch {
    // Frozen metadata only loses the extra provenance; the message remains.
  }
}
