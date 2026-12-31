# OpenCode Assisted Permissions

A port of GitHub Copilot's **Assisted Permissions** feature to an OpenCode V2 server plugin. The plugin hooks OpenCode's `permission.evaluate` hook, sends requests that would otherwise prompt the user to an LLM safety judge, and turns `ask` into `allow` only when the judge replies `ALLOW`.

> Assisted Permissions use a probabilistic LLM review to reduce approval prompts. They are **not a security boundary** and may approve dangerous or unintended actions. Use permission rules, sandboxing, least-privilege credentials and egress controls for enforceable protection.

## Reference

Ported from GitHub Copilot CLI `1.0.129` at

```
/home/dazld/.cache/copilot/pkg/linux-x64/1.0.129
```

The judge policy text in `src/copilot-judge-prompt.ts` was extracted from the Copilot runtime (`prebuilds/linux-x64/runtime.node`, `src/runtime/src/permissions_base/auto_approval.rs`), with the product reference changed from GitHub Copilot to OpenCode. The behavior mirrors Copilot's Assisted Permissions loop:

- Permission modes: `assisted`, `manual`, `allow-all`.
- `assisted`: an LLM safety judge reviews `ask` requests using the session transcript, proposed action and retained permission decisions.
- Copilot's **C4 Assisted Permissions** decision-model preflight is included: when an OpenCode decision model is available, the plugin asks the C4 risk predicates first. Near-certain mandatory-class answers settle `DENY` or auto-approve with `AUTO_APPROVE: The decision model found no risk that needs review.`; inconclusive answers, timeouts and decision-model errors fall back to the generative judge.
- The generative judge is a chat/completion model. A judge reply is accepted only when the first word is `ALLOW:` or `DENY:`. The constant judge policy is sent as the request's system prompt while the transcript and proposed action stay in the user prompt, so providers can reuse the cached policy prefix across reviews.
- Judge failures, malformed replies, timeouts, oversized requests and unreadable session history **fail closed** to the normal user prompt.
- Explicit OpenCode `deny` rules still win: OpenCode does not invoke the hook for them, and the plugin never changes `deny` into `allow`.
- In `assisted` mode, an `allow` produced only by the base catch-all rule `{ "action": "*", "resource": "*", "effect": "allow" }` is converted to `ask` and reviewed. Any `allow` from a more specific rule stays `allow` untouched.
- **Allow always** replies are observed through the permission event stream and reconstructed as saved `allow` rules, so matching later requests are not converted back to `ask`. OpenCode does not expose saved project approvals in `Agent.Info.permissions` or in the permission event itself, so the plugin retains rules from live `permission.asked`/`permission.replied` events.
- Prior permission replies and judge denials are retained per session and included as evidence in later reviews.

## Install

Add the plugin directory to `opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-assisted-permissions"]
}
```

Or use an object entry to pass options:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-assisted-permissions",
      "options": {
        "mode": "assisted",
        "timeoutMs": 60000,
        "instructions": "Never auto-approve changes to production infrastructure."
      }
    }
  ]
}
```

Install this package's dependencies first (`bun install`) so `@opencode/plugin` is available.

## Options

| Option | Alias | Default | Description |
| --- | --- | --- | --- |
| `mode` | `permissionMode`, `defaultPermissionMode` | `"assisted"` | `"assisted"`, `"manual"`, or `"allow-all"`. Invalid values fail closed to `"manual"`. |
| `model` | `judgeModel` | session's model | Judge model as `{ "providerID": "...", "id": "...", "variant": "..." }` or `"providerID/modelID"` (`"providerID/modelID#variant"` also works). Falls back to `ctx.model.default()` if the session has no model. The plugin resolves the model's available thinking levels and always uses the lowest one (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) for the generative judge. |
| `decisionModel` | `judgeDecisionModel` | auto-discovered | Decision model for the Copilot C4 predicate preflight, as `{ "providerID": "...", "id": "..." }` or `"providerID/modelID"`. When omitted, the first enabled model from `ctx.model.list({ types: ["decision"] })` is used; `"off"`/`false` disables the preflight. |
| `decisionThreshold` | | `0.9` | Probability at or above which a C4 predicate counts as settled true. `1 - decisionThreshold` is the clear cutoff for auto-approval. |
| `decisionTimeoutMs` | | `15000` | Maximum wait for the decision-model preflight. Timeout falls back to the generative judge. |
| `instructions` | `assistedApprovalInstructions` | `""` | Extra user-authored instructions for the judge. They are fenced and marked as user instructions in the prompt. |
| `timeoutMs` | | `60000` | Maximum wait for the judge reply. A timeout leaves the request as `ask`. |
| `maxActionChars` | | `64000` | Requests whose rendered JSON exceeds this are not reviewed and go to the user. |
| `maxMessageChars` | | `20000` | Per-message transcript truncation limit. |
| `maxToolOutputChars` | | `4000` | Per-tool-result transcript truncation limit. |
| `maxTranscriptChars` | | `200000` | Whole-transcript truncation limit. |
| `maxRetainedDecisions` | | `50` | Maximum retained permission decisions included in a judge prompt. |
| `alwaysAskActions` | `excludeActions` | `[]` | OpenCode permission actions (for example `"shell"` or `"edit"`) that Assisted Permissions never auto-approves. |
| `debug` | | `false` | Log judge verdicts and failures to the server console with the `[opencode-assisted-permissions]` prefix. |

## Seeing why a request was flagged

The server half sets `Permission.Request.message` with the Assisted Permissions reason (for example
`Assisted Permissions declined: ...`, `The auto-approval judge could not make a valid recommendation ...`,
`Assisted Permissions does not review "shell" ...`, or
`This action is too long to review in full, so it requires explicit approval.`).

OpenCode's TUI permission dialog does not render that `message` field, so the package also exports a TUI part
(`src/tui.tsx`, `./tui`) that reads pending permission requests and renders the reason in the `session.composer.top`
slot, directly above the permission prompt. Only the reason for the request the permission dialog is currently
showing (the head of the pending queue) is rendered, so parallel requests that all require approval present their
reasons one at a time in sync with the dialog rather than as a wall of banners. The banner stays visible for as long
as its permission request is pending, rather than disappearing after a toast timeout. Each banner starts with an
approval-source icon so the active tool call's approval path is visible at a glance:

- `⚙ Policy approval` — the prompt is governed by permission policy (for example a request excluded through
  `alwaysAskActions`, or an action too long to review). Permission-rule allows, including `allow-all`, also report the
  `policy` approval source on `ReviewOutcome.approvalSource`.
- `◉ Human approval` — the request is waiting for your explicit approval (for example in `manual` mode, or a plain
  ask with no Assisted Permissions reason).
- `△ Assisted Permissions` — the request was reviewed by Assisted Permissions and needs confirmation (or the judge
  could not settle it).

OpenCode's TUI plugin API has no slot for individual transcript tool-call rows, so the icon is rendered on the
permission banner directly above the active tool call's prompt. When a request stays pending, the server also
annotates the permission request's metadata under `metadata.assistedPermissions` with `{ source, icon, label }`
(`source` is `"policy"`, `"human"`, or `"assisted"`), so clients can render the same provenance elsewhere. Clients
using the permission API can also read the reason from `request.message`. The plugin's `debug: true` option logs the
same reasons to the server console.

## Session controls

### Slash command

```
/assisted-permissions status
/assisted-permissions assisted
/assisted-permissions manual
/assisted-permissions allow-all
```

The command changes the mode for the current session only and posts its result as a synthetic session message.

### RPC

The server exposes RPC id `assisted-permissions`:

- `status({ sessionID? })` → `{ mode, defaultMode, reviewed, approved, declined, failed }`
- `setMode({ sessionID?, mode })` → `{ mode, defaultMode }`

Registering a mode without `sessionID` changes the default for sessions without a per-session override.

## How a review works

For each permission event in `assisted` mode, the plugin:

1. Handles the permission event:
   - `deny` is left untouched.
   - `assisted` mode converts an `allow` to a reviewable `ask` when the winning rule for the affected resource(s) is the base catch-all `{ "action": "*", "resource": "*", "effect": "allow" }`.
   - An `allow` from any more-specific rule (including `.env.example`, agent rules, or configured `allow` rules) stays `allow` without calling the judge.
   - Rule resolution reads the agent's effective permission rules through `ctx.agent.get()`/`ctx.agent.list()`, applies last-match-wins wildcard matching (`*`, `?`, and shell `"pattern *"` no-argument matching), and treats unknown rule resolution as catch-all so it fails closed to review.
2. Builds a permission request record from the hook event (`permissionBoundary.action`, `resources`, `agent`, `source`, `metadata`, session ID, working directory and project directory).
3. Refuses to review requests whose JSON exceeds `maxActionChars` and leaves them for explicit approval.
4. Reads `ctx.session.context({ sessionID })` and renders it oldest-first with `[human #N]`, `[assistant]`, `[tool_call]` and `[context]` labels. The shared session context also carries the working directory, project directory, and OpenCode's pre-created temporary directory (`os.tmpdir()/opencode`, marked as approved for external access).
5. Appends retained permission settlement evidence (human permission-prompt answers and prior judge denials), with `precedingHumanMessageCount` to mark human-message epochs.
6. If a decision model is available (or `decisionModel` is configured), runs the Copilot C4 predicate preflight through `ctx.experimental.generate.decisions` with the C4 policy and predicates in `src/copilot-decision-prompt.ts`:
   - a mandatory-class predicate at or above `decisionThreshold` → `Assisted Permissions declined: The decision model is near-certain…`
   - every predicate at or below `1 - decisionThreshold` → `Assisted Permissions approved: AUTO_APPROVE: The decision model found no risk that needs review.`
   - anything inconclusive, missing, errored or timed out → continue to the generative judge.
7. Appends the Copilot judge policy, the request JSON, untrusted tool metadata, optional user instructions and the verdict-format reminder.
8. Resolves the judge model's available thinking levels through `ctx.model.list()` and calls `ctx.experimental.generate.text` with the lowest available variant (or the deprecated `ctx.generate.text` if that is the only API available). The canonical order is `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; if the catalog exposes no variants, any explicitly configured variant is kept, otherwise the model default applies.
9. Applies the verdict:
   - `ALLOW: ...` → `event.effect = "allow"`, message starts with `Assisted Permissions approved:`.
   - `DENY: ...` → leaves `event.effect = "ask"`, message starts with `Assisted Permissions declined:`.
   - invalid/failed/timed-out → leaves `event.effect = "ask"` with a failure message.

## Development

```sh
bun install
bun test
bun run typecheck
```

The project uses Bun for dependency management (`bun.lock`) and the test runner. `bun run typecheck` uses the `tsc` on your `PATH`, so neither `typescript` nor `tsx` needs to be declared in `devDependencies` when those tools are installed system-wide. The remaining dev dependencies provide OpenCode/OpenTUI type declarations for local typechecking.

The test suite covers verdict parsing, option resolution, transcript rendering, prompt assembly, permission-rule classification and wildcard matching, reviewer fail-closed paths, decision-model preflight, approval-source classification and icons, session mode controls, RPC, and event-based decision retention.
