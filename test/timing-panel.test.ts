import assert from "node:assert/strict"
import test from "node:test"
import type { SessionMessageInfo } from "@opencode/client"
import type { MountedSession } from "@opencode/plugin/gui"
import { createRoot, createSignal } from "solid-js"
import { useTurnTiming } from "../src/timing-panel.ts"

function user(id: string, created: number): SessionMessageInfo {
  return {
    id,
    type: "user",
    time: { created },
    text: "hello",
  } as unknown as SessionMessageInfo
}

function assistant(input: {
  id: string
  created: number
  streamed: number
  output: number
}): SessionMessageInfo {
  return {
    id: input.id,
    type: "assistant",
    time: { created: input.created, streamed: input.streamed },
    agent: "build",
    model: { providerID: "p", id: "m" },
    tokens: {
      input: 0,
      output: input.output,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    content: [],
  } as unknown as SessionMessageInfo
}

function fakeSession(
  id: string,
  messages: readonly SessionMessageInfo[],
): MountedSession {
  return {
    id,
    server: {
      id: "srv",
      data: {
        session: {
          status: () => "idle",
          message: { list: () => messages },
        },
      },
    },
  } as unknown as MountedSession
}

test("timing follows the routed session after a switch", () => {
  createRoot((dispose) => {
    try {
      const first = fakeSession("ses_first", [
        user("u1", 0),
        assistant({ id: "a1", created: 1_000, streamed: 2_000, output: 10 }),
      ])
      const second = fakeSession("ses_second", [
        user("u2", 0),
        assistant({ id: "a2", created: 1_000, streamed: 2_000, output: 20 }),
      ])

      const [session, setSession] = createSignal(first)
      const timing = useTurnTiming(session)

      assert.equal(timing()?.summary.tokens, 10)

      setSession(second)
      assert.equal(timing()?.summary.tokens, 20)

      setSession(first)
      assert.equal(timing()?.summary.tokens, 10)
    } finally {
      dispose()
    }
  })
})
