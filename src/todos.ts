import type { SessionMessageInfo } from "@opencode/client"

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled"

export type Todo = {
  readonly content: string
  readonly status: TodoStatus
}

export type TodoProgress = {
  /** The step the agent is on: in progress, else the next pending, else the last finished. */
  readonly current?: Todo
  /** One-based position of `current`, or 0 when there are no todos. */
  readonly step: number
  readonly total: number
  readonly done: number
}

const TODO_STATUSES = new Set<TodoStatus>([
  "pending",
  "in_progress",
  "completed",
  "cancelled",
])

/**
 * The session's plan: the list from the last completed `todowrite` tool call,
 * matching the host's own todo pill. `beforeID` is a revert point, if any.
 */
export function sessionTodos(
  messages: readonly SessionMessageInfo[],
  beforeID?: string,
): Todo[] {
  const end = beforeID
    ? messages.findIndex((message) => message.id === beforeID)
    : -1
  const scoped = end < 0 ? messages : messages.slice(0, end)

  for (let index = scoped.length - 1; index >= 0; index--) {
    const message = scoped[index]
    if (message?.type !== "assistant") continue

    for (let partIndex = message.content.length - 1; partIndex >= 0; partIndex--) {
      const part = message.content[partIndex]
      if (part?.type !== "tool" || part.name !== "todowrite") continue
      if (part.state.status !== "completed") continue

      return parseTodos(part.state.input.todos)
    }
  }

  return []
}

export function currentTodo(todos: readonly Todo[]): Todo | undefined {
  return (
    todos.find((todo) => todo.status === "in_progress") ??
    todos.find((todo) => todo.status === "pending") ??
    todos.findLast((todo) => todo.status === "completed") ??
    todos[0]
  )
}

export function todoProgress(todos: readonly Todo[]): TodoProgress {
  const current = currentTodo(todos)
  const index = current ? todos.indexOf(current) : -1

  return {
    current,
    step: index < 0 ? 0 : index + 1,
    total: todos.length,
    done: todos.filter((todo) => todo.status === "completed").length,
  }
}

function parseTodos(value: unknown): Todo[] {
  if (!Array.isArray(value)) return []

  const todos: Todo[] = []

  for (const item of value) {
    if (!item || typeof item !== "object") continue

    const content = (item as { content?: unknown }).content
    if (typeof content !== "string" || content.length === 0) continue

    const status = (item as { status?: unknown }).status
    todos.push({
      content,
      status:
        typeof status === "string" && TODO_STATUSES.has(status as TodoStatus)
          ? (status as TodoStatus)
          : "pending",
    })
  }

  return todos
}
