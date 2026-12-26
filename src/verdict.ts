export type JudgeVerdictKind = "ALLOW" | "DENY"

export interface JudgeVerdict {
  readonly verdict: JudgeVerdictKind
  readonly reason: string
  readonly raw: string
}

/**
 * Parses the Copilot safety-judge's one-line reply.
 *
 * The judge is instructed: "A program reads your reply and accepts it only when the
 * first word is the verdict, so reply with exactly one line, either ALLOW: <reason>
 * or DENY: <reason>". We therefore require the first non-whitespace token of the first
 * line to be `ALLOW:` or `DENY:` followed by a reason. Anything else (including
 * leading prose or markdown fences) is rejected so the caller fails closed.
 */
export function parseJudgeVerdict(text: unknown): JudgeVerdict | null {
  if (typeof text !== "string") return null
  const trimmed = text.trimStart()
  if (!trimmed) return null
  const firstLine = trimmed.split(/\r?\n/, 1)[0]!.trim()
  const match = /^(ALLOW|DENY):\s*(.*)$/i.exec(firstLine)
  if (!match) return null
  const verdict = match[1]!.toUpperCase() as JudgeVerdictKind
  const reason = match[2]!.trim()
  return { verdict, reason, raw: firstLine }
}
