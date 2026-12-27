export interface PendingPermissionReason {
  readonly id: string
  readonly message: string
}

export interface PermissionReasonSource {
  readonly id?: string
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
