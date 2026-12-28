import type { PermissionRule } from "./types.js"

export type AllowOrigin = "catch-all" | "specific" | "unknown"

function normalize(value: string): string {
  const normalized = value.replaceAll("\\", "/")
  return process.platform === "win32" ? normalized.toLowerCase() : normalized
}

/**
 * Matches OpenCode's whole-value wildcard patterns: `*` matches zero or more
 * characters (including `/`), `?` matches exactly one, everything else is literal.
 */
export function matchPermissionPattern(pattern: string, value: string): boolean {
  const normalizedPattern = normalize(pattern)
  const normalizedValue = normalize(value)
  let source = "^"
  for (const character of normalizedPattern) {
    if (character === "*") source += ".*"
    else if (character === "?") source += "."
    else source += character.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
  }
  source += "$"
  return new RegExp(source, "su").test(normalizedValue)
}

/**
 * OpenCode also matches a shell pattern ending in " *" against the command
 * without arguments, so `git status *` matches both `git status` and
 * `git status --short`.
 */
export function matchPermissionRule(rule: PermissionRule, action: string, resource: string): boolean {
  if (!matchPermissionPattern(rule.action, action)) return false
  if (matchPermissionPattern(rule.resource, resource)) return true
  if (action === "shell" && rule.resource.endsWith(" *")) {
    return matchPermissionPattern(rule.resource.slice(0, -2), resource)
  }
  return false
}

export function findWinningRule(
  rules: readonly PermissionRule[],
  action: string,
  resource: string,
): PermissionRule | undefined {
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index]!
    if (matchPermissionRule(rule, action, resource)) return rule
  }
  return undefined
}

export function isCatchAllAllowRule(rule: PermissionRule | undefined): boolean {
  return rule !== undefined && rule.action === "*" && rule.resource === "*" && rule.effect === "allow"
}

/**
 * Classifies why a permission check resolved to `allow`:
 *
 * - `"specific"`: every checked resource's last matching rule is an allow
 *   rule more specific than the base `{ "*", "*", "allow" }` policy.
 * - `"catch-all"`: at least one checked resource's last matching rule is the
 *   base catch-all allow.
 * - `"unknown"`: no usable ruleset was resolved, or a resource's winning rule
 *   is missing or not an allow.
 *
 * The reviewer only leaves an allow untouched for `"specific"`; `"catch-all"`
 * and `"unknown"` are converted to an ask so the safety review decides.
 */
export function classifyAllowOrigin(
  rules: readonly PermissionRule[] | undefined,
  action: string,
  resources: readonly string[],
): AllowOrigin {
  if (!rules || rules.length === 0) return "unknown"
  const checked = resources.length > 0 ? resources : ["*"]
  let sawCatchAll = false
  for (const resource of checked) {
    const winner = findWinningRule(rules, action, resource)
    if (!winner || winner.effect !== "allow") return "unknown"
    // A rule reconstructed from a human "Allow always" reply is an explicit
    // approval, even if its pattern happens to be the catch-all shape.
    if (!winner.saved && isCatchAllAllowRule(winner)) sawCatchAll = true
  }
  return sawCatchAll ? "catch-all" : "specific"
}
