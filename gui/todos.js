"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sessionTodos = sessionTodos;
exports.currentTodo = currentTodo;
exports.todoProgress = todoProgress;
const TODO_STATUSES = new Set([
    "pending",
    "in_progress",
    "completed",
    "cancelled",
]);
/**
 * @typedef {{
 *   content: string;
 *   status: "pending" | "in_progress" | "completed" | "cancelled";
 * }} Todo
 */
/**
 * The session's plan: the list from the last completed `todowrite` tool call,
 * matching the host's own todo pill. `beforeID` is a revert point, if any.
 * @param {ReadonlyArray<import("@opencode/client").SessionMessageInfo>} messages
 * @param {string | undefined} [beforeID]
 * @returns {Todo[]}
 */
function sessionTodos(messages, beforeID) {
    const end = beforeID
        ? messages.findIndex((message) => message.id === beforeID)
        : -1;
    const scoped = end < 0 ? messages : messages.slice(0, end);
    for (let index = scoped.length - 1; index >= 0; index--) {
        const message = scoped[index];
        if (message?.type !== "assistant")
            continue;
        for (let partIndex = message.content.length - 1; partIndex >= 0; partIndex--) {
            const part = message.content[partIndex];
            if (part?.type !== "tool" || part.name !== "todowrite")
                continue;
            if (part.state.status !== "completed")
                continue;
            return parseTodos(part.state.input.todos);
        }
    }
    return [];
}
/**
 * @param {ReadonlyArray<Todo>} todos
 */
function currentTodo(todos) {
    return (todos.find((todo) => todo.status === "in_progress") ??
        todos.find((todo) => todo.status === "pending") ??
        todos.findLast((todo) => todo.status === "completed") ??
        todos[0]);
}
/**
 * @param {ReadonlyArray<Todo>} todos
 */
function todoProgress(todos) {
    const current = currentTodo(todos);
    const index = current ? todos.indexOf(current) : -1;
    return {
        current,
        step: index < 0 ? 0 : index + 1,
        total: todos.length,
        done: todos.filter((todo) => todo.status === "completed").length,
    };
}
/**
 * @param {unknown} value
 * @returns {Todo[]}
 */
function parseTodos(value) {
    if (!Array.isArray(value))
        return [];
    /** @type {Todo[]} */
    const todos = [];
    for (const item of value) {
        if (!item || typeof item !== "object")
            continue;
        const record = /** @type {Record<string, unknown>} */ (item);
        const content = record.content;
        if (typeof content !== "string" || content.length === 0)
            continue;
        const status = record.status;
        todos.push({
            content,
            status: typeof status === "string" && TODO_STATUSES.has(status)
                ? /** @type {Todo["status"]} */ (status)
                : "pending",
        });
    }
    return todos;
}
