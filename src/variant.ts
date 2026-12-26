/**
 * Canonical OpenCode reasoning-effort order, from lowest to highest
 * (matching OpenCode's `ReasoningEffort` ordering).
 */
export const THINKING_LEVEL_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const

export interface ThinkingVariant {
  readonly id?: string
}

/**
 * Picks the lowest thinking level available among a model's variants.
 * Unknown variant IDs are preserved in catalog order as a fallback.
 */
export function lowestThinkingVariant(variants: ReadonlyArray<ThinkingVariant> | undefined): string | undefined {
  if (!variants || variants.length === 0) return undefined
  const ids = variants
    .map((variant) => (typeof variant?.id === "string" ? variant.id : undefined))
    .filter((id): id is string => !!id)

  for (const level of THINKING_LEVEL_ORDER) {
    if (ids.includes(level)) return level
  }
  return ids[0]
}
