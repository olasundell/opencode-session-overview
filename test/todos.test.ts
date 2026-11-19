import assert from "node:assert/strict"
import test from "node:test"
import type { SessionMessageInfo } from "@opencode/client"
import { currentTodo, sessionTodos, todoProgress } from "../src/todos.ts"

type ToolState = "completed" | "running"

function assistant(
  id: string,
  created: number,
  calls: ReadonlyArray<{ readonly todos: unknown; readonly state?: ToolState }>,
): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "test", providerID: "test" },
    time: { created },
    content: calls.map((call, index) => ({
      type: "tool",
      id: `tool_${id}_${index}`,
      name: "todowrite",
      state:
        (call.state ?? "completed") === "completed"
          ? {
              status: "completed",
              input: { todos: call.todos },
              content: [{ type: "text", text: "Updated todos" }],
            }
          : {
              status: "running",
              input: { todos: call.todos },
              metadata: {},
            },
      time: { created },
    })),
  } as unknown as SessionMessageInfo
}

function user(id: string, created: number): SessionMessageInfo {
  return {
    id,
    type: "user",
    time: { created },
    text: "revert",
  } as unknown as SessionMessageInfo
}

test("sessionTodos returns the latest completed todowrite", () => {
  const messages = [
    assistant("a", 1, [
      {
        todos: [
          { content: "Read the code", status: "completed" },
          { content: "Change the code", status: "in_progress" },
        ],
      },
    ]),
    assistant("b", 2, [
      {
        todos: [
          { content: "Read the code", status: "completed" },
          { content: "Change the code", status: "completed" },
          { content: "Run the tests", status: "pending" },
        ],
      },
    ]),
  ]

  assert.deepEqual(sessionTodos(messages), [
    { content: "Read the code", status: "completed" },
    { content: "Change the code", status: "completed" },
    { content: "Run the tests", status: "pending" },
  ])
})

test("sessionTodos skips unfinished calls and cleans up malformed items", () => {
  const messages = [
    assistant("a", 1, [
      {
        todos: [
          { content: "First", status: "completed" },
          { content: "", status: "pending" },
          { status: "pending" },
          { content: "Third", status: "made-up" },
        ],
      },
    ]),
    assistant("b", 2, [
      {
        state: "running",
        todos: [{ content: "Still streaming", status: "in_progress" }],
      },
    ]),
  ]

  assert.deepEqual(sessionTodos(messages), [
    { content: "First", status: "completed" },
    { content: "Third", status: "pending" },
  ])
})

test("sessionTodos ignores the reverted message and everything after it", () => {
  const messages = [
    assistant("a", 1, [
      { todos: [{ content: "Before revert", status: "in_progress" }] },
    ]),
    user("revert", 2),
    assistant("b", 3, [
      { todos: [{ content: "After revert", status: "in_progress" }] },
    ]),
  ]

  assert.deepEqual(sessionTodos(messages, "revert"), [
    { content: "Before revert", status: "in_progress" },
  ])
})

test("currentTodo prefers in progress, then pending, then the last finished", () => {
  assert.equal(currentTodo([]), undefined)

  const mixed = [
    { content: "Done", status: "completed" as const },
    { content: "Later", status: "pending" as const },
    { content: "Now", status: "in_progress" as const },
  ]
  assert.equal(currentTodo(mixed)?.content, "Now")
  assert.equal(
    currentTodo([mixed[0]!, mixed[1]!])?.content,
    "Later",
  )
  assert.equal(
    currentTodo([mixed[0]!, { content: "Done too", status: "completed" }])?.content,
    "Done too",
  )
})

test("todoProgress reports a one-based step and the completed count", () => {
  const todos = [
    { content: "First", status: "completed" as const },
    { content: "Second", status: "in_progress" as const },
    { content: "Third", status: "pending" as const },
  ]

  assert.deepEqual(todoProgress(todos), {
    current: todos[1],
    step: 2,
    total: 3,
    done: 1,
  })
  assert.deepEqual(todoProgress([]), {
    current: undefined,
    step: 0,
    total: 0,
    done: 0,
  })
})
