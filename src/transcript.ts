import type { SessionMessage, SessionMessageAssistantPart, SessionMessageToolPart } from "./types.js"

export interface TranscriptRenderOptions {
  readonly maxMessageChars: number
  readonly maxToolOutputChars: number
  readonly maxTranscriptChars: number
}

export interface RenderedTranscript {
  readonly text: string
  readonly humanMessageCount: number
  readonly includedEntries: number
  readonly totalEntries: number
  readonly truncated: boolean
}

interface TranscriptEntry {
  readonly human: boolean
  readonly text: string
}

export function truncateText(value: string, maxChars: number): string {
  if (maxChars <= 0) return value ? `[omitted ${value.length} characters]` : ""
  if (value.length <= maxChars) return value
  const omitted = value.length - maxChars
  return `${value.slice(0, maxChars)}\n[truncated ${omitted} characters]`
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>
    if (typeof record.message === "string") return record.message
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return String(error ?? "unknown error")
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content === undefined ? "" : errorText(content)
  const pieces: string[] = []
  for (const item of content) {
    if (typeof item === "string") {
      pieces.push(item)
      continue
    }
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    if (record.type === "text" && typeof record.text === "string") pieces.push(record.text)
    else if (record.type === "file") pieces.push(`[file ${String(record.name ?? record.uri ?? "attachment")}]`)
  }
  return pieces.join("\n")
}

function renderToolPart(part: SessionMessageToolPart, options: TranscriptRenderOptions): string[] {
  const lines: string[] = []
  const state = part.state
  let input = ""
  if (state?.input !== undefined) {
    try {
      input = JSON.stringify(state.input)
    } catch {
      input = String(state.input)
    }
  }
  lines.push(`[tool_call] ${part.name}${input ? ` ${input}` : ""}`)
  if (state?.status === "completed") {
    const result = contentText(state.content)
    if (result) lines.push(`[tool_call] result (${part.name}): ${truncateText(result, options.maxToolOutputChars)}`)
  } else if (state?.status === "error") {
    lines.push(`[tool_call] error (${part.name}): ${truncateText(errorText(state.error), options.maxToolOutputChars)}`)
  }
  return lines
}

function renderAssistant(message: SessionMessage, options: TranscriptRenderOptions): string[] {
  const lines: string[] = []
  const content = Array.isArray(message.content) ? message.content : []
  for (const part of content as readonly SessionMessageAssistantPart[]) {
    if (!part || typeof part !== "object") continue
    if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
      lines.push(`[assistant] ${truncateText(part.text, options.maxMessageChars)}`)
    } else if (part.type === "tool") {
      lines.push(...renderToolPart(part, options))
    }
    // Reasoning parts are intentionally omitted: they are not authority and are not
    // needed to judge the proposed permission request.
  }
  return lines
}

function renderMessage(message: SessionMessage): string[] {
  return [
    ...(message.files?.length
      ? [
          `[context] attached files: ${JSON.stringify(
            message.files.map((file) => ({
              ...(file.uri ? { uri: file.uri } : {}),
              ...(file.name ? { name: file.name } : {}),
              ...(file.description ? { description: file.description } : {}),
            })),
          )}`,
        ]
      : []),
    ...(message.agents?.length
      ? [`[context] agent mentions: ${JSON.stringify(message.agents.map((agent) => agent.name).filter(Boolean))}`]
      : []),
    ...(message.skills?.length
      ? [`[context] skill mentions: ${JSON.stringify(message.skills.map((skill) => skill.id).filter(Boolean))}`]
      : []),
  ]
}

/**
 * Renders OpenCode's session message history in the format the Copilot judge prompt
 * expects: oldest first, with `[human #N]` for exact user messages, `[assistant]`,
 * `[tool_call]` and `[context]` labels. Everything is data for the judge.
 */
export function renderTranscript(
  messages: readonly SessionMessage[],
  options: TranscriptRenderOptions,
): RenderedTranscript {
  const entries: TranscriptEntry[] = []
  let humanMessageCount = 0

  for (const message of messages) {
    if (!message || typeof message !== "object") continue
    if (message.type === "user" && typeof message.text === "string") {
      humanMessageCount += 1
      entries.push({
        human: true,
        text: truncateText(`[human #${humanMessageCount}] ${message.text}`, options.maxMessageChars),
      })
      for (const extra of renderMessage(message)) entries.push({ human: false, text: extra })
      continue
    }

    if (message.type === "assistant") {
      for (const line of renderAssistant(message, options)) entries.push({ human: false, text: line })
      continue
    }

    if (message.type === "shell") {
      const command = typeof message.command === "string" ? message.command : ""
      if (command) entries.push({ human: false, text: `[tool_call] shell ${command}` })
      const output =
        typeof message.output === "string"
          ? message.output
          : message.output && typeof message.output.output === "string"
            ? message.output.output
            : ""
      if (output) {
        entries.push({
          human: false,
          text: `[tool_call] result (shell): ${truncateText(output, options.maxToolOutputChars)}`,
        })
      }
      continue
    }

    if (message.type === "synthetic" || message.type === "system") {
      if (typeof message.text === "string" && message.text.trim()) {
        entries.push({
          human: false,
          text: `[context] ${truncateText(message.text, options.maxMessageChars)}`,
        })
      }
      continue
    }

    if (message.type === "compaction") {
      const summary = typeof message.summary === "string" ? message.summary : ""
      if (summary.trim()) {
        entries.push({
          human: false,
          text: `[context] compaction summary: ${truncateText(summary, options.maxMessageChars)}`,
        })
      }
    }
  }

  const totalEntries = entries.length
  let kept = entries
  let truncated = false
  const totalLength = entries.reduce((sum, entry) => sum + entry.text.length + 1, 0)
  if (totalLength > options.maxTranscriptChars) {
    truncated = true
    const marker = `[context] transcript truncated: ...`
    const budget = Math.max(0, options.maxTranscriptChars - marker.length)
    const headBudget = Math.floor(budget * 0.35)
    const tailBudget = budget - headBudget
    const head: TranscriptEntry[] = []
    const tail: TranscriptEntry[] = []
    let headLength = 0
    let tailLength = 0
    let headEnd = 0
    for (; headEnd < entries.length; headEnd++) {
      const length = entries[headEnd]!.text.length + 1
      if (headLength + length > headBudget) break
      head.push(entries[headEnd]!)
      headLength += length
    }
    let tailStart = entries.length
    for (; tailStart > headEnd; tailStart--) {
      const length = entries[tailStart - 1]!.text.length + 1
      if (tailLength + length > tailBudget) break
      tail.unshift(entries[tailStart - 1]!)
      tailLength += length
    }
    const omitted = entries.length - head.length - tail.length
    kept = [...head, { human: false, text: `${marker} (${omitted} entries omitted)` }, ...tail]
  }

  return {
    text: kept.map((entry) => entry.text).join("\n"),
    humanMessageCount,
    includedEntries: kept.length,
    totalEntries,
    truncated,
  }
}

/** Counts exact user messages before a given message ID (the human-message epoch). */
export function countHumanMessagesBefore(messages: readonly SessionMessage[], messageID: string | undefined): number | undefined {
  if (!messageID) return undefined
  let count = 0
  for (const message of messages) {
    if (message?.id === messageID) return count
    if (message?.type === "user") count += 1
  }
  return undefined
}

export function countHumanMessages(messages: readonly SessionMessage[]): number {
  let count = 0
  for (const message of messages) if (message?.type === "user") count += 1
  return count
}
