import test from "node:test"
import assert from "node:assert/strict"
import {
  classifyAllowOrigin,
  findWinningRule,
  isCatchAllAllowRule,
  matchPermissionPattern,
  matchPermissionRule,
} from "../src/permissions.ts"
import type { PermissionRule } from "../src/types.ts"

const BASE_POLICY: PermissionRule[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

test("wildcard matching handles *, ?, slashes and regex metacharacters", () => {
  assert.equal(matchPermissionPattern("*", "anything/at/all"), true)
  assert.equal(matchPermissionPattern("*.env", "config/.env"), true)
  assert.equal(matchPermissionPattern("*.env", "config/.env.local"), false)
  assert.equal(matchPermissionPattern("file?.txt", "file1.txt"), true)
  assert.equal(matchPermissionPattern("file?.txt", "file12.txt"), false)
  assert.equal(matchPermissionPattern("a.b", "a.b"), true)
  assert.equal(matchPermissionPattern("a.b", "axb"), false)
  assert.equal(matchPermissionPattern("a+b", "a+b"), true)
  assert.equal(matchPermissionPattern("a+b", "aaab"), false)
  assert.equal(matchPermissionPattern("a[1]", "a[1]"), true)
  assert.equal(matchPermissionPattern("a[1]", "a1"), false)
  assert.equal(matchPermissionPattern("a\\b", "a/b"), true)
  assert.equal(matchPermissionPattern("*.env", ".env"), true)
})

test("shell patterns ending in ' *' also match the command without arguments", () => {
  const rule: PermissionRule = { action: "shell", resource: "git status *", effect: "allow" }
  assert.equal(matchPermissionRule(rule, "shell", "git status --short"), true)
  assert.equal(matchPermissionRule(rule, "shell", "git status"), true)
  assert.equal(matchPermissionRule(rule, "shell", "git statusx"), false)

  const nonShell: PermissionRule = { action: "edit", resource: "notes *", effect: "allow" }
  assert.equal(matchPermissionRule(nonShell, "edit", "notes "), true)
  assert.equal(matchPermissionRule(nonShell, "edit", "notes"), false)
})

test("action patterns are matched too", () => {
  const rule: PermissionRule = { action: "mcp-*", resource: "read", effect: "allow" }
  assert.equal(matchPermissionRule(rule, "mcp-github_read", "read"), true)
  assert.equal(matchPermissionRule(rule, "shell", "read"), false)
})

test("findWinningRule returns the last matching rule", () => {
  const rules: PermissionRule[] = [
    ...BASE_POLICY,
    { action: "shell", resource: "git *", effect: "allow" },
    { action: "shell", resource: "git push *", effect: "deny" },
  ]
  assert.deepEqual(findWinningRule(rules, "shell", "git status"), {
    action: "shell",
    resource: "git *",
    effect: "allow",
  })
  assert.deepEqual(findWinningRule(rules, "shell", "git push origin main"), {
    action: "shell",
    resource: "git push *",
    effect: "deny",
  })
  assert.equal(findWinningRule(rules, "edit", "missing?")?.resource, "*")
})

test("isCatchAllAllowRule only matches the exact base rule", () => {
  assert.equal(isCatchAllAllowRule({ action: "*", resource: "*", effect: "allow" }), true)
  assert.equal(isCatchAllAllowRule({ action: "*", resource: "*", effect: "ask" }), false)
  assert.equal(isCatchAllAllowRule({ action: "shell", resource: "*", effect: "allow" }), false)
  assert.equal(isCatchAllAllowRule({ action: "*", resource: "*.txt", effect: "allow" }), false)
  assert.equal(isCatchAllAllowRule(undefined), false)
})

test("base catch-all allows classify as catch-all", () => {
  assert.equal(classifyAllowOrigin(BASE_POLICY, "shell", ["ls -la"]), "catch-all")
  assert.equal(classifyAllowOrigin(BASE_POLICY, "edit", ["src/index.ts"]), "catch-all")
  assert.equal(classifyAllowOrigin(BASE_POLICY, "webfetch", ["https://example.com"]), "catch-all")
})

test("more-specific allow rules classify as specific", () => {
  const rules: PermissionRule[] = [
    ...BASE_POLICY,
    { action: "shell", resource: "ls *", effect: "allow" },
    { action: "edit", resource: "src/*.ts", effect: "allow" },
  ]
  assert.equal(classifyAllowOrigin(rules, "shell", ["ls -la"]), "specific")
  assert.equal(classifyAllowOrigin(rules, "edit", ["src/index.ts"]), "specific")
})

test("catch-all still wins where a specific rule does not match", () => {
  const rules: PermissionRule[] = [
    ...BASE_POLICY,
    { action: "shell", resource: "ls *", effect: "allow" },
  ]
  assert.equal(classifyAllowOrigin(rules, "shell", ["rm -rf dist"]), "catch-all")
})

test("base read exceptions behave like their own rules", () => {
  assert.equal(classifyAllowOrigin(BASE_POLICY, "read", [".env.example"]), "specific")
  assert.equal(classifyAllowOrigin(BASE_POLICY, "read", [".env"]), "unknown")
  assert.equal(classifyAllowOrigin(BASE_POLICY, "read", [".env.local"]), "unknown")
})

test("multiple resources: all specific stay specific, any catch-all converts", () => {
  const rules: PermissionRule[] = [
    ...BASE_POLICY,
    { action: "shell", resource: "ls *", effect: "allow" },
    { action: "shell", resource: "git status *", effect: "allow" },
  ]
  assert.equal(classifyAllowOrigin(rules, "shell", ["ls -la", "git status"]), "specific")
  assert.equal(classifyAllowOrigin(rules, "shell", ["ls -la", "rm -rf dist"]), "catch-all")
})

test("missing rules or empty rules are unknown", () => {
  assert.equal(classifyAllowOrigin(undefined, "shell", ["ls"]), "unknown")
  assert.equal(classifyAllowOrigin([], "shell", ["ls"]), "unknown")
})

test("saved 'Allow always' rules count as explicit specific approvals", () => {
  const rules: PermissionRule[] = [
    ...BASE_POLICY,
    { action: "shell", resource: "ls *", effect: "allow", saved: true },
  ]
  assert.equal(classifyAllowOrigin(rules, "shell", ["ls -la"]), "specific")
  assert.equal(classifyAllowOrigin(rules, "shell", ["rm -rf dist"]), "catch-all")

  // Even a wildcard-shaped saved approval is a human Allow always decision.
  const wildcardSaved: PermissionRule[] = [
    ...BASE_POLICY,
    { action: "*", resource: "*", effect: "allow", saved: true },
  ]
  assert.equal(classifyAllowOrigin(wildcardSaved, "shell", ["ls -la"]), "specific")
})
