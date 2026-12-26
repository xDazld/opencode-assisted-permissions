import { Plugin } from "@opencode/plugin/tui"

export const TUI_PLUGIN_ID = "opencode-assisted-permissions.tui"

/**
 * OpenCode's TUI permission dialog builds its body from the action and tool
 * input/metadata and does not render `Permission.Request.message`. The server
 * half sets that message with the Assisted Permissions reason, so the TUI half
 * mirrors it as a toast when a permission request arrives.
 */
export default Plugin.define({
  id: TUI_PLUGIN_ID,
  setup(context) {
    const stop = context.data.on("permission.asked", (event) => {
      const message = event.data.message?.trim()
      if (!message) return
      const isAssisted =
        message.includes("Assisted Permissions") || message.includes("auto-approval judge")
      context.ui.toast.show({
        title: isAssisted ? "Assisted Permissions" : "Permission reason",
        message,
        variant: "warning",
        duration: 10_000,
        sessionID: event.data.sessionID,
      })
    })
    return () => stop()
  },
})
