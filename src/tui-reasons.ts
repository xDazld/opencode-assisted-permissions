export interface PendingPermissionReason {
  readonly id: string
  readonly message: string
}

export interface PermissionReasonSource {
  readonly id?: string
  readonly message?: string
}

/**
 * Extracts the displayable reason from pending permission requests. OpenCode's
 * TUI permission dialog ignores `Permission.Request.message`, so the TUI plugin
 * renders these reasons directly above the prompt instead.
 */
export function pendingPermissionReasons(
  requests: ReadonlyArray<PermissionReasonSource> | undefined,
): PendingPermissionReason[] {
  const reasons: PendingPermissionReason[] = []
  for (const request of requests ?? []) {
    if (!request || typeof request.message !== "string") continue
    const message = request.message.trim()
    if (!message) continue
    reasons.push({
      id: typeof request.id === "string" && request.id ? request.id : String(reasons.length),
      message,
    })
  }
  return reasons
}
