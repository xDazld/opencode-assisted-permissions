import { Effect, Stream } from "effect"
import type { AssistedPermissionsContext } from "./types.js"

type PromiseSetup = (
  ctx: AssistedPermissionsContext,
) => Promise<(() => Promise<void> | void) | void> | (() => Promise<void> | void) | void

/**
 * Runs the plugin through OpenCode's Effect host instead of the Promise adapter.
 *
 * The Promise adapter decodes `experimental.generate.text` through its public
 * HTTP payload schema, which only contains `prompt` and `model` and therefore
 * strips `system`. The native Effect host forwards the full Generate.text input,
 * including `system`, so the constant judge policy can be sent as a real system
 * part and sit behind a stable prompt-cache breakpoint.
 */
export function createEffectEntrypoint(setup: PromiseSetup) {
  return (host: any) =>
    Effect.gen(function* () {
      const runtime = yield* Effect.context()
      const run = <T = any>(effect: any): Promise<T> => Effect.runPromiseWith(runtime)(effect as any) as Promise<T>

      const register = (effect: any) =>
        run<any>(effect).then((registration: any) => ({
          dispose: async () => {
            if (registration?.dispose) await run(registration.dispose)
          },
        }))

      const subscribe = (options?: { types?: ReadonlyArray<string>; signal?: AbortSignal }) => {
        const stream = host.event.subscribe(options?.types ? { types: options.types } : undefined)
        const iterable = Stream.toAsyncIterableWith(stream, runtime)
        return {
          [Symbol.asyncIterator]() {
            const iterator = iterable[Symbol.asyncIterator]()
            const abort = () => {
              void iterator.return?.()
            }
            if (options?.signal) {
              if (options.signal.aborted) abort()
              else options.signal.addEventListener("abort", abort, { once: true })
            }
            const detach = () => options?.signal?.removeEventListener("abort", abort)
            return {
              next: () =>
                iterator.next().then((result: any) => {
                  if (result.done) detach()
                  return result
                }),
              return: () => {
                detach()
                return iterator.return?.() ?? Promise.resolve({ done: true, value: undefined })
              },
            }
          },
        }
      }

      const ctx: AssistedPermissionsContext = {
        options: host.options,
        location: host.location,
        agent: {
          get: (input) => run(host.agent.get(input)),
          list: (input) => run(host.agent.list(input)),
        },
        session: {
          context: (input) => run(host.session.context(input)),
          get: (input) => run(host.session.get(input)),
          synthetic: (input) => run(host.session.synthetic(input)),
        },
        model: {
          default: () => run(host.model.default()),
          list: (input) => run(host.model.list(input)),
        },
        permission: {
          hook: (name, callback) =>
            register(
              host.permission.hook(name, (event: any) =>
                Effect.promise(() => Promise.resolve(callback(event))),
              ),
            ),
        },
        ...(host.tool
          ? {
              tool: {
                hook: (name, callback) =>
                  register(
                    host.tool.hook(name, (event: any) =>
                      Effect.promise(() => Promise.resolve(callback(event))),
                    ),
                  ),
              },
            }
          : {}),
        command: {
          transform: (callback) =>
            register(
              host.command.transform((editor: any) => {
                callback(editor)
              }),
            ),
        },
        rpc: {
          register: (definition, handlers) => {
            const wrapped = Object.fromEntries(
              Object.entries(handlers).map(([name, handler]) => [
                name,
                (input: unknown, context: unknown) =>
                  Effect.tryPromise({
                    try: () => Promise.resolve(handler(input, context)),
                    catch: (error) => error,
                  }),
              ]),
            )
            return run<any>(host.rpc.register(definition, wrapped)).then((registration: any) => ({
              dispose: async () => {
                await run(registration.dispose)
              },
              events: { emit: async (...args: any[]) => {
                await run(registration.events.emit(...args))
              } },
            }))
          },
        },
        event: { subscribe: subscribe as any },
        experimental: {
          generate: {
            text: (input) => run(host.experimental.generate.text(input)),
            decisions: (input) => run(host.experimental.generate.decisions(input)),
          },
        },
      }

      yield* Effect.acquireRelease(
        Effect.promise(() => Promise.resolve(setup(ctx))),
        (cleanup) =>
          typeof cleanup === "function" ? Effect.promise(() => Promise.resolve(cleanup())) : Effect.void,
      )
    })
}
