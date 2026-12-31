import type { JudgeModelRef } from "./config.js"

export type PermissionEffect = "allow" | "ask" | "deny"

export interface PermissionSource {
  readonly type: "tool"
  readonly messageID: string
  readonly id: string
}

export interface PermissionEvaluation {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: readonly string[]
  readonly metadata?: Record<string, unknown>
  readonly source?: PermissionSource
  effect: PermissionEffect
  message?: string
}

export interface PermissionRule {
  readonly action: string
  readonly resource: string
  readonly effect: PermissionEffect
  /** True for a rule reconstructed from a human "Allow always" permission reply. */
  readonly saved?: boolean
}

export interface AgentInfoLike {
  readonly id?: string
  readonly permissions?: readonly PermissionRule[]
}

export interface PermissionRequestSnapshot {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: readonly string[]
  readonly metadata?: Record<string, unknown>
  readonly source?: PermissionSource
}

export interface SessionMessageToolPart {
  readonly type: "tool"
  readonly id?: string
  readonly name: string
  readonly state?: {
    readonly status?: string
    readonly input?: unknown
    readonly content?: unknown
    readonly error?: unknown
  }
}

export interface SessionMessageTextPart {
  readonly type: "text"
  readonly text: string
}

export interface SessionMessageReasoningPart {
  readonly type: "reasoning"
  readonly text: string
}

export type SessionMessageAssistantPart =
  | SessionMessageTextPart
  | SessionMessageReasoningPart
  | SessionMessageToolPart

export interface SessionMessage {
  readonly id?: string
  readonly type?: string
  readonly text?: string
  readonly content?: readonly SessionMessageAssistantPart[]
  readonly command?: string
  readonly status?: string
  readonly output?: { readonly output?: string } | string
  readonly files?: ReadonlyArray<{ readonly uri?: string; readonly name?: string; readonly description?: string }>
  readonly agents?: ReadonlyArray<{ readonly name?: string }>
  readonly skills?: ReadonlyArray<{ readonly id?: string }>
  readonly [key: string]: unknown
}

export interface GenerateTextInput {
  readonly prompt: string
  readonly system?: string
  readonly model?: JudgeModelRef
}

export interface GenerateTextResult {
  readonly text?: string
}

export interface DecisionQuestion {
  readonly type: "predicate"
  readonly name: string
  readonly instructions: string
  readonly criteria?: {
    readonly true?: string
    readonly false?: string
  }
}

export interface DecisionAnswer {
  readonly type: string
  readonly name: string
  readonly probability?: number
  readonly reason?: string
  readonly message?: string
}

export interface GenerateDecisionsInput {
  readonly model: JudgeModelRef
  readonly input: ReadonlyArray<{ readonly type: "text"; readonly text: string }>
  readonly questions: ReadonlyArray<DecisionQuestion>
}

export interface GenerateDecisionsResult {
  readonly answers?: ReadonlyArray<DecisionAnswer>
}

export interface ModelListEntry {
  readonly id?: string
  readonly modelID?: string
  readonly providerID?: string
  readonly enabled?: boolean
  readonly variants?: ReadonlyArray<{ readonly id?: string }>
}

export interface ToolExecuteAfterEvent {
  readonly tool: string
  readonly sessionID: string
  readonly messageID: string
  readonly id: string
  readonly input: unknown
  readonly status: "completed" | "error"
  readonly result?: { metadata?: Record<string, unknown>; [key: string]: unknown }
  readonly error?: { metadata?: Record<string, unknown>; [key: string]: unknown }
}

export interface AssistedPermissionsContext {
  readonly options?: Record<string, unknown>
  readonly location?: {
    readonly directory?: string
    readonly project?: {
      readonly id?: string
      readonly directory?: string
      readonly canonical?: string
    }
  }
  readonly agent?: {
    get?(input: { agentID: string }): Promise<AgentInfoLike | { readonly data?: AgentInfoLike }>
    list?(input?: unknown): Promise<ReadonlyArray<AgentInfoLike> | { readonly data?: ReadonlyArray<AgentInfoLike> }>
  }
  readonly session: {
    context(input: { sessionID: string }): Promise<SessionMessage[]>
    get?(input: { sessionID: string }): Promise<{
      readonly model?: JudgeModelRef
      readonly agent?: string
      readonly permissions?: readonly PermissionRule[]
    }>
    synthetic?(input: {
      sessionID: string
      text: string
      description?: string
      resume?: boolean
    }): Promise<unknown>
  }
  readonly model?: {
    default?(): Promise<{ readonly data?: { readonly id?: string; readonly providerID?: string; readonly variant?: string } | null }>
    list?(input?: { readonly types?: ReadonlyArray<string> }): Promise<
      { readonly data?: ReadonlyArray<ModelListEntry> } | ReadonlyArray<ModelListEntry>
    >
  }
  readonly permission: {
    hook(
      name: "evaluate",
      callback: (event: PermissionEvaluation) => Promise<void> | void,
    ): Promise<{ dispose?(): Promise<void> | void }>
  }
  readonly tool?: {
    hook(
      name: "execute.after",
      callback: (event: ToolExecuteAfterEvent) => Promise<void> | void,
    ): Promise<{ dispose?(): Promise<void> | void }>
  }
  readonly experimental?: {
    readonly generate?: {
      text(input: GenerateTextInput): Promise<GenerateTextResult | string>
      decisions?(input: GenerateDecisionsInput): Promise<GenerateDecisionsResult>
    }
  }
  readonly generate?: {
    text(input: GenerateTextInput): Promise<GenerateTextResult | string>
    decisions?(input: GenerateDecisionsInput): Promise<GenerateDecisionsResult>
  }
  readonly command?: {
    transform(callback: (editor: { add(definition: {
      name: string
      description?: string
      execute(input: { sessionID: string; prompt: { text: string }; delivery?: string }): Promise<void>
    }): void }) => void): Promise<{ dispose?(): Promise<void> | void }>
  }
  readonly rpc?: {
    register(definition: unknown, handlers: Record<string, (input: unknown, context?: unknown) => unknown>): Promise<{
      dispose?(): Promise<void> | void
      events?: { emit(name: string, data: unknown): Promise<void> }
    }>
  }
  readonly event?: {
    subscribe(options?: { types?: string[]; signal?: AbortSignal }): AsyncIterable<{ type?: string; data?: unknown }>
  }
}
