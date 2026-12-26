import { Plugin } from "@opencode/plugin/tui"
import { Show } from "solid-js"
import { pendingPermissionReasons } from "./tui-reasons.js"

export const TUI_PLUGIN_ID = "opencode-assisted-permissions.tui"

/**
 * OpenCode's TUI permission dialog builds its body from the action and tool
 * input/metadata and does not render `Permission.Request.message`. Render the
 * Assisted Permissions reasons in the `session.composer.top` slot, directly
 * above the permission prompt, for as long as the prompt is pending.
 */
export default Plugin.define({
  id: TUI_PLUGIN_ID,
  setup(context) {
    const dispose = context.ui.slot({
      append: "session.composer.top",
      render: ({ sessionID }) => {
        const reasons = () =>
          pendingPermissionReasons(context.data.session.permission.list(sessionID))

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
