"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.nowActivity = nowActivity;
const FILE_TOOLS = new Set(["edit", "multiedit", "write", "patch", "read"]);
/**
 * @typedef {{
 *   name: string;
 *   verb: string;
 *   detail: string | undefined;
 *   file: boolean;
 *   title: string;
 *   state: "thinking" | "idle" | "tool";
 * }} Activity
 */
/** @type {Activity} */
const THINKING = {
    name: "thinking",
    verb: "Thinking",
    detail: undefined,
    file: false,
    title: "Thinking",
    state: "thinking",
};
/** @type {Activity} */
const IDLE = {
    name: "idle",
    verb: "Idle",
    detail: undefined,
    file: false,
    title: "Idle",
    state: "idle",
};
/** @type {Record<string, string>} */
const VERBS = {
    bash: "Running",
    shell: "Running",
    edit: "Editing",
    multiedit: "Editing",
    write: "Writing",
    patch: "Patching",
    read: "Reading",
    grep: "Searching",
    glob: "Finding",
    list: "Listing",
    ls: "Listing",
    webfetch: "Fetching",
    websearch: "Searching the web",
    task: "Delegating",
    todowrite: "Updating the plan",
    todoread: "Reading the plan",
    question: "Asking you",
};
/**
 * What the Now row reports. A live tool call wins; otherwise the row falls back
 * to `Thinking` while the session runs and `Idle` once it settles. It never
 * returns nothing, so the row stays mounted for the life of the panel.
 * @param {ReadonlyArray<import("@opencode/client").SessionMessageInfo>} messages
 * @param {string | undefined} [beforeID]
 * @param {boolean} [running]
 * @returns {Activity}
 */
function nowActivity(messages, beforeID, running = false) {
    return activeTool(messages, beforeID) ?? (running ? THINKING : IDLE);
}
/**
 * The tool call in flight: the newest tool part of the last assistant message
 * that is still streaming or running. Completed, failed and reverted calls are
 * ignored, so a settled message has no live call.
 * @param {ReadonlyArray<import("@opencode/client").SessionMessageInfo>} messages
 * @param {string | undefined} [beforeID]
 * @returns {Activity | undefined}
 */
function activeTool(messages, beforeID) {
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
            if (part?.type !== "tool")
                continue;
            const state = part.state;
            if (state.status === "running")
                return describe(part.name, state.input);
            if (state.status === "streaming")
                return describe(part.name, undefined);
        }
        // Only the newest assistant message can hold live calls; anything earlier
        // has already settled.
        return undefined;
    }
    return undefined;
}
/**
 * @param {string} name
 * @param {Record<string, unknown> | undefined} input
 * @returns {Activity}
 */
function describe(name, input) {
    // While the call is streaming its arguments are still a partial string, so
    // there is nothing to quote yet.
    const verb = input ? VERBS[name] ?? name : `Preparing ${name}`;
    const detail = input ? detailFor(name, input) : undefined;
    return {
        name,
        verb,
        detail,
        file: detail !== undefined && FILE_TOOLS.has(name),
        title: detail ? `${verb} ${detail}` : verb,
        state: "tool",
    };
}
/**
 * @param {string} name
 * @param {Record<string, unknown>} input
 */
function detailFor(name, input) {
    /**
     * @param {string} key
     */
    const text = (key) => {
        const value = input[key];
        return typeof value === "string" && value.trim().length > 0
            ? value.trim()
            : undefined;
    };
    switch (name) {
        case "bash":
        case "shell":
            return text("command");
        case "edit":
        case "multiedit":
        case "write":
        case "patch":
        case "read":
            return text("filePath") ?? text("path");
        case "grep":
        case "glob":
            return text("pattern");
        case "list":
        case "ls":
            return text("path");
        case "webfetch":
            return text("url");
        case "websearch":
            return text("query");
        case "task":
            return text("description");
        default:
            return undefined;
    }
}
