import test from "node:test"
import assert from "node:assert/strict"
import { countHumanMessages, countHumanMessagesBefore, renderTranscript, truncateText } from "../src/transcript.ts"
import type { SessionMessage } from "../src/types.ts"

const options = {
  maxMessageChars: 2000,
  maxToolOutputChars: 2000,
  maxTranscriptChars: 100_000,
}

test("renders user, assistant, tool and shell messages with Copilot labels", () => {
  const messages: SessionMessage[] = [
    { id: "m1", type: "user", text: "Run the tests and fix failures." },
    {
      id: "m2",
      type: "assistant",
      content: [
        { type: "reasoning", text: "hidden reasoning" },
        { type: "text", text: "I will run the test suite." },
        {
          type: "tool",
          name: "shell",
          state: { status: "completed", input: { command: "npm test" }, content: [{ type: "text", text: "3 passing" }] },
        },
      ],
    },
    { id: "m3", type: "user", text: "Also lint." },
    { id: "m4", type: "shell", command: "npm run lint", output: { output: "clean" } },
    { id: "m5", type: "synthetic", text: "background context" },
  ]

  const rendered = renderTranscript(messages, options)
  assert.equal(rendered.humanMessageCount, 2)
  assert.match(rendered.text, /^\[human #1\] Run the tests and fix failures\.$/m)
  assert.match(rendered.text, /^\[assistant\] I will run the test suite\.$/m)
  assert.match(rendered.text, /^\[tool_call\] shell \{"command":"npm test"\}$/m)
  assert.match(rendered.text, /^\[tool_call\] result \(shell\): 3 passing$/m)
  assert.match(rendered.text, /^\[human #2\] Also lint\.$/m)
  assert.match(rendered.text, /^\[tool_call\] shell npm run lint$/m)
  assert.match(rendered.text, /^\[tool_call\] result \(shell\): clean$/m)
  assert.match(rendered.text, /^\[context\] background context$/m)
  assert.doesNotMatch(rendered.text, /hidden reasoning/)
})

test("does not number tool results or context as human messages", () => {
  const rendered = renderTranscript(
    [
      { id: "a", type: "user", text: "first" },
      { id: "b", type: "assistant", content: [{ type: "text", text: "working" }] },
      { id: "c", type: "system", text: "system note" },
      { id: "d", type: "user", text: "second" },
    ],
    options,
  )
  assert.equal(rendered.humanMessageCount, 2)
  assert.match(rendered.text, /\[human #2\] second/)
})

test("truncates long tool output with an explicit marker", () => {
  const long = "x".repeat(500)
  const rendered = renderTranscript(
    [
      {
        id: "m1",
        type: "assistant",
        content: [
          {
            type: "tool",
            name: "read",
            state: { status: "completed", input: { path: "a" }, content: [{ type: "text", text: long }] },
          },
        ],
      },
    ],
    { ...options, maxToolOutputChars: 50 },
  )
  assert.match(rendered.text, /\[truncated 450 characters\]/)
})

test("truncates the transcript in the middle and keeps head and tail", () => {
  const messages = Array.from({ length: 30 }, (_, index) => ({
    id: `m${index}`,
    type: "user",
    text: `message ${index} ${"y".repeat(100)}`,
  }))
  const rendered = renderTranscript(messages, { ...options, maxTranscriptChars: 1000 })
  assert.equal(rendered.truncated, true)
  assert.match(rendered.text, /\[human #1\]/)
  assert.match(rendered.text, /\[human #30\]/)
  assert.match(rendered.text, /entries omitted/)
})

test("truncateText handles zero and positive limits", () => {
  assert.equal(truncateText("abc", 10), "abc")
  assert.equal(truncateText("abcdef", 3), "abc\n[truncated 3 characters]")
  assert.equal(truncateText("abc", 0), "[omitted 3 characters]")
  assert.equal(truncateText("", 0), "")
})

test("counts human messages before a message id", () => {
  const messages = [
    { id: "u1", type: "user", text: "one" },
    { id: "a1", type: "assistant" },
    { id: "u2", type: "user", text: "two" },
    { id: "a2", type: "assistant" },
  ]
  assert.equal(countHumanMessages(messages), 2)
  assert.equal(countHumanMessagesBefore(messages, "a2"), 2)
  assert.equal(countHumanMessagesBefore(messages, "a1"), 1)
  assert.equal(countHumanMessagesBefore(messages, "missing"), undefined)
})
