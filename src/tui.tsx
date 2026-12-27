import { Plugin } from "@opencode/plugin/tui"
import { Show } from "solid-js"
import { pendingPermissionReasons } from "./tui-reasons.js"

export const TUI_PLUGIN_ID = "opencode-assisted-permissions.tui"

/**
 * OpenCode's TUI permission dialog builds its body from the action and tool
 * input/metadata and does not render `Permission.Request.message`. Render the
 * Assisted Permissions reason for the request the dialog is currently showing
 * (the head of the pending queue) in the `session.composer.top` slot, directly
 * above the permission prompt. Only the active request's reason is shown so
 * parallel permission requests are presented one at a time in sync with the
 * dialog.
 */
export default Plugin.define({
  id: TUI_PLUGIN_ID,
  setup(context) {
    const dispose = context.ui.slot({
      append: "session.composer.top",
      render: ({ sessionID }) => {
        const reasons = () => {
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
          return pendingPermissionReasons(requests)
        }

        return (
          <Show when={reasons().length > 0}>
            <box flexDirection="column" paddingLeft={1} paddingRight={3} marginBottom={1}>
              {reasons().map((reason) => (
                <box flexDirection="column" marginBottom={1}>
                  <text fg={context.theme.text.feedback.warning.base}>△ Assisted Permissions</text>
                  <text fg={context.theme.text.base} wrapMode="word">
                    {reason.message}
                  </text>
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
