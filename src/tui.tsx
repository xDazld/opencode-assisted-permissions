import { Plugin } from "@opencode/plugin/tui"
import { Show } from "solid-js"
import type { ApprovalSource } from "./approval-source.js"
import { pendingPermissionBanner, type PendingPermissionBanner } from "./tui-reasons.js"

export const TUI_PLUGIN_ID = "opencode-assisted-permissions.tui"

function bannerColor<Color>(
  theme: {
    readonly text: {
      readonly base: Color
      readonly feedback: {
        readonly warning: { readonly base: Color }
        readonly info?: { readonly base?: Color }
        readonly success?: { readonly base?: Color }
      }
    }
  },
  source: ApprovalSource,
): Color {
  const feedback = theme.text.feedback
  if (source === "assisted") return feedback.warning.base
  if (source === "policy") return feedback.info?.base ?? feedback.success?.base ?? feedback.warning.base
  return feedback.info?.base ?? theme.text.base
}

/**
 * OpenCode's TUI permission dialog builds its body from the action and tool
 * input/metadata and does not render `Permission.Request.message`. Render an
 * icon and label for the active pending permission request (the head of the
 * queue) with the Assisted Permissions reason in the `session.composer.top`
 * slot, directly above the permission prompt. The icon distinguishes whether
 * approval is governed by policy, supplied by the human, or reviewed by
 * Assisted Permissions. Only the active request is shown so parallel
 * permission requests stay in sync with the dialog.
 */
export default Plugin.define({
  id: TUI_PLUGIN_ID,
  setup(context) {
    const dispose = context.ui.slot({
      append: "session.composer.top",
      render: ({ sessionID }) => {
        const banners = (): PendingPermissionBanner[] => {
          // Mirror the TUI's permission queue order: the session's own requests
          // followed by its descendant sessions' requests when viewing a root
          // session.
          const session = context.data.session.get?.(sessionID)
          const family = session?.parentID
            ? []
            : (context.data.session.family?.(sessionID) ?? [])
          const requests = [sessionID, ...family.filter((id) => id !== sessionID)].flatMap(
            (id) => context.data.session.permission.list(id) ?? [],
          )
          const banner = pendingPermissionBanner(requests)
          return banner ? [banner] : []
        }

        return (
          <Show when={banners().length > 0}>
            <box flexDirection="column" paddingLeft={1} paddingRight={3} marginBottom={1}>
              {banners().map((banner) => (
                <box flexDirection="column" marginBottom={1}>
                  <text fg={bannerColor(context.theme, banner.source)}>
                    {banner.icon} {banner.label}
                  </text>
                  <Show when={banner.message}>
                    <text fg={context.theme.text.base} wrapMode="word">
                      {banner.message}
                    </text>
                  </Show>
                </box>
              ))}
            </box>
          </Show>
        )
      },
    })
    return () => dispose()
  },
})
