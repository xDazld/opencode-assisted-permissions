import {
  approvalIcon,
  approvalLabel,
  resolveApprovalSource,
  type ApprovalSource,
} from "./approval-source.js"

export * from "./approval-source.js"

export interface PendingPermissionReason {
  readonly id: string
  readonly message: string
}

export interface PermissionReasonSource {
  readonly id?: string
  readonly message?: string
  readonly metadata?: unknown
}

export interface PendingPermissionBanner {
  readonly id: string
  readonly source: ApprovalSource
  readonly icon: string
  readonly label: string
  readonly message?: string
}

/**
 * Extracts the displayable reason for the permission request that OpenCode's
 * TUI permission dialog is currently presenting. The dialog shows pending
 * requests one at a time from the head of the queue, so only the first
 * request's reason is returned; later requests' reasons appear when they reach
 * the head of the queue. OpenCode's TUI ignores `Permission.Request.message`,
 * so the TUI plugin renders this reason directly above the prompt instead.
 */
export function pendingPermissionReasons(
  requests: ReadonlyArray<PermissionReasonSource> | undefined,
): PendingPermissionReason[] {
  const request = requests?.[0]
  if (!request || typeof request.message !== "string") return []
  const message = request.message.trim()
  if (!message) return []
  return [
    {
      id: typeof request.id === "string" && request.id ? request.id : "0",
      message,
    },
  ]
}

/**
 * Builds the icon badge for the head pending permission request. The source
 * comes from request metadata written by the server plugin, falling back to
 * the request message, and finally to `human` for a plain permission prompt.
 * Unlike `pendingPermissionReasons`, this also returns an entry for a request
 * with no reason message so every pending tool call gets an approval-source
 * icon.
 */
export function pendingPermissionBanner(
  requests: ReadonlyArray<PermissionReasonSource> | undefined,
): PendingPermissionBanner | undefined {
  const request = requests?.[0]
  if (!request) return undefined
  const source = resolveApprovalSource(request) ?? "human"
  const message = typeof request.message === "string" ? request.message.trim() : ""
  return {
    id: typeof request.id === "string" && request.id ? request.id : "0",
    source,
    icon: approvalIcon(source),
    label: approvalLabel(source),
    ...(message ? { message } : {}),
  }
}
