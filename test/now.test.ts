import assert from "node:assert/strict"
import test from "node:test"
import type { SessionMessageInfo } from "@opencode/client"
import { nowActivity } from "../gui/now.js"

type Part = {
  readonly name: string
  readonly state: unknown
}

const IDLE = {
  name: "idle",
  verb: "Idle",
  detail: undefined,
  file: false,
  title: "Idle",
  state: "idle",
}

const THINKING = {
  name: "thinking",
  verb: "Thinking",
  detail: undefined,
  file: false,
  title: "Thinking",
  state: "thinking",
}

function assistant(id: string, parts: ReadonlyArray<Part>): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "test", providerID: "test" },
    time: { created: 1 },
    content: parts.map((part, index) => ({
      type: "tool",
      id: `tool_${id}_${index}`,
      name: part.name,
      state: part.state,
      time: { created: 1 },
    })),
  } as unknown as SessionMessageInfo
}

function running(input: Readonly<Record<string, unknown>>) {
  return { status: "running", input, metadata: {} }
}

function user(id: string): SessionMessageInfo {
  return {
    id,
    type: "user",
    time: { created: 1 },
    text: "revert",
  } as unknown as SessionMessageInfo
}

test("nowActivity reports a running file edit with a short detail", () => {
  const messages = [
    assistant("a", [
      {
        name: "edit",
        state: running({ filePath: "/repo/src/gui.tsx" }),
      },
    ]),
  ]

  assert.deepEqual(nowActivity(messages), {
    name: "edit",
    verb: "Editing",
    detail: "/repo/src/gui.tsx",
    file: true,
    title: "Editing /repo/src/gui.tsx",
    state: "tool",
  })
})

test("nowActivity quotes a shell command without treating it as a path", () => {
  const messages = [
    assistant("a", [{ name: "bash", state: running({ command: "pnpm check" }) }]),
  ]

  assert.deepEqual(nowActivity(messages), {
    name: "bash",
    verb: "Running",
    detail: "pnpm check",
    file: false,
    title: "Running pnpm check",
    state: "tool",
  })
})

test("nowActivity reports idle after the newest call settles", () => {
  const messages = [
    assistant("a", [
      {
        name: "edit",
        state: {
          status: "completed",
          input: { filePath: "/repo/src/gui.tsx" },
          content: [{ type: "text", text: "done" }],
        },
      },
    ]),
  ]

  assert.deepEqual(nowActivity(messages), IDLE)
})

test("nowActivity reports thinking between calls while the session runs", () => {
  const messages = [
    assistant("a", [
      {
        name: "edit",
        state: {
          status: "completed",
          input: { filePath: "/repo/src/gui.tsx" },
          content: [{ type: "text", text: "done" }],
        },
      },
    ]),
  ]

  assert.deepEqual(nowActivity(messages, undefined, true), THINKING)
})

test("nowActivity reports thinking before the first message arrives", () => {
  assert.deepEqual(nowActivity([], undefined, true), THINKING)
})

test("nowActivity stays idle when the session is not running", () => {
  assert.deepEqual(nowActivity([], undefined, false), IDLE)
})

test("nowActivity ignores a live call in an older message", () => {
  const messages = [
    assistant("a", [
      { name: "bash", state: running({ command: "sleep 5" }) },
    ]),
    assistant("b", [
      {
        name: "read",
        state: {
          status: "completed",
          input: { filePath: "/repo/README.md" },
          content: [{ type: "text", text: "read" }],
        },
      },
    ]),
  ]

  assert.deepEqual(nowActivity(messages), IDLE)
})

test("nowActivity describes a streaming call before its arguments arrive", () => {
  const messages = [
    assistant("a", [
      { name: "edit", state: { status: "streaming", input: '{"fileP' } },
    ]),
  ]

  assert.deepEqual(nowActivity(messages), {
    name: "edit",
    verb: "Preparing edit",
    detail: undefined,
    file: false,
    title: "Preparing edit",
    state: "tool",
  })
})

test("nowActivity ignores everything at or after the revert message", () => {
  const messages = [
    assistant("a", [
      { name: "bash", state: running({ command: "pnpm test" }) },
    ]),
    user("revert"),
    assistant("b", [
      { name: "edit", state: running({ filePath: "/repo/after.ts" }) },
    ]),
  ]

  assert.equal(nowActivity(messages, "revert")?.detail, "pnpm test")
})

test("nowActivity falls back to the tool name for unknown tools", () => {
  const messages = [
    assistant("a", [{ name: "custom_tool", state: running({ x: 1 }) }]),
  ]

  assert.deepEqual(nowActivity(messages), {
    name: "custom_tool",
    verb: "custom_tool",
    detail: undefined,
    file: false,
    title: "custom_tool",
    state: "tool",
  })
})
