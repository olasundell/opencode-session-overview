"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mergeIntervals = mergeIntervals;
exports.unionMs = unionMs;
exports.overlapMs = overlapMs;
exports.clipIntervals = clipIntervals;
exports.calibrateRatio = calibrateRatio;
exports.modelKey = modelKey;
exports.ratioFor = ratioFor;
exports.summarizeTurn = summarizeTurn;
exports.summarizeSession = summarizeSession;
exports.formatDuration = formatDuration;
exports.formatShortDuration = formatShortDuration;
exports.formatRate = formatRate;
exports.formatTokens = formatTokens;
const MIN_MODEL_MS = 250;
const MIN_CHARS_PER_TOKEN = 1.5;
const MAX_CHARS_PER_TOKEN = 16;
const SHELL_TOOLS = new Set(["shell", "bash", "sh", "zsh", "terminal"]);
/**
 * @typedef {import("@opencode/client").SessionMessageInfo} SessionMessageInfo
 * @typedef {import("@opencode/client").SessionMessageAssistant} SessionMessageAssistant
 * @typedef {{ start: number; end: number }} Interval
 * @typedef {{ chars: number; charsPerToken: number; streamedAt?: number }} LiveEstimate
 * @typedef {{ id?: string; modelID?: string; providerID?: string }} ModelRefLike
 * @typedef {{
 *   messages: ReadonlyArray<SessionMessageInfo>;
 *   now: number;
 *   running: boolean;
 *   executionStart?: number;
 *   human: ReadonlyArray<Interval>;
 *   humanOpen: ReadonlyArray<Interval>;
 *   retry: ReadonlyArray<Interval>;
 *   live?: LiveEstimate;
 * }} TurnInput
 * @typedef {{
 *   running: boolean;
 *   startedAt: number;
 *   endedAt: number;
 *   totalMs: number;
 *   modelMs: number;
 *   waitMs: number;
 *   toolMs: number;
 *   shellMs: number;
 *   pluginMs: number;
 *   humanMs: number;
 *   retryMs: number;
 *   otherMs: number;
 *   tokens: number;
 *   rate: number | undefined;
 *   toolCount: number;
 *   shellCount: number;
 *   pluginCount: number;
 *   tools: { name: string; count: number; ms: number }[];
 *   humanCount: number;
 *   pendingHumanMs: number;
 *   longestToolMs: number;
 * }} TurnSummary
 */
/**
 * @param {string} name
 */
function isShellTool(name) {
    return SHELL_TOOLS.has(name.toLowerCase());
}
/**
 * @param {SessionMessageInfo} message
 * @returns {message is SessionMessageAssistant}
 */
function isAssistant(message) {
    return message.type === "assistant";
}
/**
 * @param {SessionMessageInfo} message
 */
function messageCreated(message) {
    const time = message.time;
    return typeof time?.created === "number" ? time.created : undefined;
}
/**
 * @param {SessionMessageAssistant} assistant
 */
function firstToolRan(assistant) {
    /** @type {number | undefined} */
    let first;
    for (const part of assistant.content) {
        if (part.type !== "tool")
            continue;
        const ran = part.time.ran;
        if (ran !== undefined && (first === undefined || ran < first))
            first = ran;
    }
    return first;
}
/**
 * @param {ReadonlyArray<SessionMessageInfo>} messages
 * @param {number | undefined} executionStart
 */
function selectTurn(messages, executionStart) {
    // The API can return messages newest-first, so normalize before selecting
    // the trailing turn.
    const ordered = messages
        .slice()
        .sort((left, right) => (messageCreated(left) ?? 0) - (messageCreated(right) ?? 0));
    let startIndex = -1;
    if (executionStart !== undefined) {
        for (let index = 0; index < ordered.length; index++) {
            const at = messageCreated(ordered[index]);
            if (at !== undefined && at >= executionStart) {
                startIndex = index;
                break;
            }
        }
    }
    if (startIndex < 0) {
        for (let index = ordered.length - 1; index >= 0; index--) {
            if (ordered[index].type === "user") {
                startIndex = index;
                break;
            }
        }
    }
    if (startIndex < 0) {
        for (let index = ordered.length - 1; index >= 0; index--) {
            if (ordered[index].type !== "assistant")
                continue;
            startIndex = index;
            while (startIndex > 0 && ordered[startIndex - 1].type === "assistant")
                startIndex--;
            break;
        }
    }
    if (startIndex < 0)
        return undefined;
    const selected = ordered.slice(startIndex);
    const assistants = selected.filter(isAssistant);
    if (assistants.length === 0)
        return undefined;
    const firstAt = messageCreated(selected[0]) ?? executionStart ?? assistants[0].time.created ?? 0;
    return {
        assistants,
        startedAt: executionStart ?? firstAt,
    };
}
/**
 * Merge overlapping intervals. Invalid and empty intervals are dropped.
 * @param {ReadonlyArray<Interval>} intervals
 * @returns {Interval[]}
 */
function mergeIntervals(intervals) {
    const sorted = intervals
        .filter((interval) => Number.isFinite(interval.start) &&
        Number.isFinite(interval.end) &&
        interval.end > interval.start)
        .slice()
        .sort((left, right) => left.start - right.start || left.end - right.end);
    /** @type {Interval[]} */
    const merged = [];
    for (const interval of sorted) {
        const last = merged[merged.length - 1];
        if (last && interval.start <= last.end) {
            if (interval.end > last.end)
                merged[merged.length - 1] = { start: last.start, end: interval.end };
            continue;
        }
        merged.push({ start: interval.start, end: interval.end });
    }
    return merged;
}
/**
 * @param {ReadonlyArray<Interval>} intervals
 */
function unionMs(intervals) {
    return mergeIntervals(intervals).reduce((sum, interval) => sum + (interval.end - interval.start), 0);
}
/**
 * @param {ReadonlyArray<Interval>} left
 * @param {ReadonlyArray<Interval>} right
 */
function overlapMs(left, right) {
    return Math.max(0, unionMs(left) + unionMs(right) - unionMs([...left, ...right]));
}
/**
 * @param {ReadonlyArray<Interval>} intervals
 * @param {number} start
 * @param {number} end
 * @returns {Interval[]}
 */
function clipIntervals(intervals, start, end) {
    if (end <= start)
        return [];
    /** @type {Interval[]} */
    const clipped = [];
    for (const interval of intervals) {
        const clippedStart = Math.max(start, interval.start);
        const clippedEnd = Math.min(end, interval.end);
        if (clippedEnd > clippedStart)
            clipped.push({ start: clippedStart, end: clippedEnd });
    }
    return clipped;
}
/**
 * @param {number | undefined} previous
 * @param {number} chars
 * @param {number} tokens
 */
function calibrateRatio(previous, chars, tokens) {
    if (!Number.isFinite(chars) || !Number.isFinite(tokens) || chars <= 0 || tokens <= 0) {
        return previous;
    }
    const observed = chars / tokens;
    if (!Number.isFinite(observed) ||
        observed < MIN_CHARS_PER_TOKEN ||
        observed > MAX_CHARS_PER_TOKEN) {
        return previous;
    }
    if (previous === undefined || !Number.isFinite(previous))
        return observed;
    return previous * 0.7 + observed * 0.3;
}
/**
 * @param {ModelRefLike | null | undefined} model
 */
function modelKey(model) {
    if (!model)
        return "*";
    const id = model.id ?? model.modelID;
    if (!id)
        return "*";
    return model.providerID ? `${model.providerID}/${id}` : id;
}
/**
 * @param {ReadonlyMap<string, number>} ratios
 * @param {ModelRefLike | null | undefined} model
 * @param {number} [fallback]
 */
function ratioFor(ratios, model, fallback = 4) {
    return ratios.get(modelKey(model)) ?? ratios.get("*") ?? fallback;
}
/**
 * Summarize the current or last turn. The turn starts at the execution start
 * when known, else at the last user prompt. Wait time is wall-clock time in the
 * turn that was not spent generating tokens.
 * @param {TurnInput} input
 * @returns {TurnSummary | undefined}
 */
function summarizeTurn(input) {
    const selected = selectTurn(input.messages, input.executionStart);
    if (!selected)
        return undefined;
    const { assistants, startedAt } = selected;
    /** @type {Map<string, Interval[]>} */
    const toolIntervalsByName = new Map();
    /** @type {Interval[]} */
    const questionIntervals = [];
    /** @type {Interval[]} */
    const questionOpen = [];
    for (const assistant of assistants) {
        for (const part of assistant.content) {
            if (part.type !== "tool")
                continue;
            const ran = part.time.ran;
            if (ran === undefined)
                continue;
            const completed = part.time.completed;
            const open = completed === undefined && part.state.status === "running";
            const end = completed ?? (open ? input.now : undefined);
            if (end === undefined || end <= ran)
                continue;
            const interval = { start: ran, end };
            if (part.name === "question") {
                questionIntervals.push(interval);
                if (open)
                    questionOpen.push(interval);
                continue;
            }
            const list = toolIntervalsByName.get(part.name);
            if (list)
                list.push(interval);
            else
                toolIntervalsByName.set(part.name, [interval]);
        }
    }
    let lastActivity = startedAt;
    for (const assistant of assistants) {
        lastActivity = Math.max(lastActivity, assistant.time.completed ?? assistant.time.streamed ?? assistant.time.created);
    }
    for (const interval of questionIntervals)
        lastActivity = Math.max(lastActivity, interval.end);
    for (const interval of input.human)
        lastActivity = Math.max(lastActivity, interval.end);
    for (const interval of input.humanOpen)
        lastActivity = Math.max(lastActivity, interval.end);
    for (const interval of input.retry)
        lastActivity = Math.max(lastActivity, interval.end);
    const endedAt = input.running ? Math.max(startedAt, input.now) : Math.max(startedAt, lastActivity);
    const totalMs = Math.max(0, endedAt - startedAt);
    let modelMs = 0;
    let tokens = 0;
    for (let index = 0; index < assistants.length; index++) {
        const assistant = assistants[index];
        const last = index === assistants.length - 1;
        const live = last && input.running;
        // `streamed` is the end of the provider request, not the first token.
        // `completed` may be later because it settles tool calls, so the TUI's
        // throughput math uses `created -> streamed` as provider-active time.
        const liveEnd = firstToolRan(assistant) ?? input.now;
        const streamed = assistant.time.streamed ?? (live ? input.live?.streamedAt ?? liveEnd : undefined);
        if (streamed !== undefined) {
            modelMs += Math.max(0, streamed - assistant.time.created);
        }
        const exact = (assistant.tokens?.output ?? 0) + (assistant.tokens?.reasoning ?? 0);
        if (exact > 0) {
            tokens += exact;
        }
        else if (live && input.live && input.live.chars > 0) {
            tokens += input.live.chars / Math.max(1, input.live.charsPerToken);
        }
    }
    /** @type {Interval[]} */
    const toolWindow = [];
    /** @type {Interval[]} */
    const shellWindow = [];
    /** @type {Interval[]} */
    const pluginWindow = [];
    /** @type {{ name: string; count: number; ms: number }[]} */
    const tools = [];
    let toolCount = 0;
    let shellCount = 0;
    let pluginCount = 0;
    let longestToolMs = 0;
    for (const [name, raw] of toolIntervalsByName) {
        const clipped = clipIntervals(raw, startedAt, endedAt);
        if (clipped.length === 0)
            continue;
        toolCount += clipped.length;
        toolWindow.push(...clipped);
        tools.push({ name, count: clipped.length, ms: unionMs(clipped) });
        if (isShellTool(name)) {
            shellCount += clipped.length;
            shellWindow.push(...clipped);
        }
        else {
            pluginCount += clipped.length;
            pluginWindow.push(...clipped);
        }
        for (const interval of clipped) {
            longestToolMs = Math.max(longestToolMs, interval.end - interval.start);
        }
    }
    tools.sort((left, right) => right.ms - left.ms || left.name.localeCompare(right.name));
    const humanWindow = clipIntervals([...input.human, ...input.humanOpen, ...questionIntervals], startedAt, endedAt);
    const humanAll = mergeIntervals(humanWindow);
    const humanMs = unionMs(humanAll);
    const humanCount = humanAll.length;
    const toolMs = unionMs(toolWindow);
    const humanOverlap = overlapMs(toolWindow, humanAll);
    const toolOnlyMs = Math.max(0, toolMs - humanOverlap);
    const shellMs = Math.max(0, unionMs(shellWindow) - overlapMs(shellWindow, humanAll));
    const pluginMs = Math.max(0, unionMs(pluginWindow) - overlapMs(pluginWindow, humanAll));
    const retryMs = unionMs(clipIntervals(input.retry, startedAt, endedAt));
    const waitMs = Math.max(0, totalMs - modelMs);
    const otherMs = Math.max(0, waitMs - toolOnlyMs - humanMs - retryMs);
    let pendingHumanMs = 0;
    for (const interval of [...input.humanOpen, ...questionOpen]) {
        const start = Math.max(startedAt, interval.start);
        const end = Math.max(start, Math.min(input.now, endedAt));
        pendingHumanMs = Math.max(pendingHumanMs, end - start);
    }
    const rate = tokens > 0 && modelMs >= MIN_MODEL_MS ? tokens / (modelMs / 1000) : undefined;
    return {
        running: input.running,
        startedAt,
        endedAt,
        totalMs,
        modelMs,
        waitMs,
        toolMs: toolOnlyMs,
        shellMs,
        pluginMs,
        humanMs,
        retryMs,
        otherMs,
        tokens,
        rate,
        toolCount,
        shellCount,
        pluginCount,
        tools,
        humanCount,
        pendingHumanMs,
        longestToolMs,
    };
}
/**
 * @param {TurnInput} input
 * @returns {{
 *   messages: SessionMessageInfo[];
 *   executionStart: number | undefined;
 *   running: boolean;
 *   windowStart: number;
 *   windowEnd: number;
 * }[]}
 */
function splitTurns(input) {
    const ordered = input.messages
        .slice()
        .sort((left, right) => (messageCreated(left) ?? 0) - (messageCreated(right) ?? 0));
    /** @type {number[]} */
    const starts = [];
    for (let index = 0; index < ordered.length; index++) {
        if (ordered[index].type === "user")
            starts.push(index);
    }
    // No prompts to split on; fall back to the old single-turn selection.
    if (starts.length === 0) {
        return [
            {
                messages: ordered,
                executionStart: input.executionStart,
                running: input.running,
                windowStart: 0,
                windowEnd: input.now,
            },
        ];
    }
    return starts.map((start, index) => {
        const end = starts[index + 1] ?? ordered.length;
        const last = index === starts.length - 1;
        const windowStart = messageCreated(ordered[start]) ?? 0;
        const windowEnd = last
            ? input.now
            : (messageCreated(ordered[starts[index + 1] ?? ordered.length]) ?? input.now);
        return {
            messages: ordered.slice(start, end),
            executionStart: last ? input.executionStart : undefined,
            running: last ? input.running : false,
            windowStart,
            windowEnd,
        };
    });
}
/**
 * @param {ReadonlyArray<TurnSummary>} turns
 * @param {boolean} running
 * @returns {TurnSummary}
 */
function aggregateTurns(turns, running) {
    let startedAt = Number.POSITIVE_INFINITY;
    let endedAt = 0;
    let totalMs = 0;
    let modelMs = 0;
    let waitMs = 0;
    let toolMs = 0;
    let shellMs = 0;
    let pluginMs = 0;
    let humanMs = 0;
    let retryMs = 0;
    let otherMs = 0;
    let tokens = 0;
    let toolCount = 0;
    let shellCount = 0;
    let pluginCount = 0;
    let humanCount = 0;
    let pendingHumanMs = 0;
    let longestToolMs = 0;
    /** @type {Map<string, { count: number; ms: number }>} */
    const tools = new Map();
    for (const turn of turns) {
        startedAt = Math.min(startedAt, turn.startedAt);
        endedAt = Math.max(endedAt, turn.endedAt);
        totalMs += turn.totalMs;
        modelMs += turn.modelMs;
        waitMs += turn.waitMs;
        toolMs += turn.toolMs;
        shellMs += turn.shellMs;
        pluginMs += turn.pluginMs;
        humanMs += turn.humanMs;
        retryMs += turn.retryMs;
        otherMs += turn.otherMs;
        tokens += turn.tokens;
        toolCount += turn.toolCount;
        shellCount += turn.shellCount;
        pluginCount += turn.pluginCount;
        humanCount += turn.humanCount;
        pendingHumanMs = Math.max(pendingHumanMs, turn.pendingHumanMs);
        longestToolMs = Math.max(longestToolMs, turn.longestToolMs);
        for (const tool of turn.tools) {
            const current = tools.get(tool.name);
            if (current) {
                current.count += tool.count;
                current.ms += tool.ms;
            }
            else {
                tools.set(tool.name, { count: tool.count, ms: tool.ms });
            }
        }
    }
    const rate = tokens > 0 && modelMs >= MIN_MODEL_MS ? tokens / (modelMs / 1000) : undefined;
    const aggregated = [...tools.entries()]
        .map(([name, usage]) => ({ name, count: usage.count, ms: usage.ms }))
        .sort((left, right) => right.ms - left.ms || left.name.localeCompare(right.name));
    return {
        running,
        startedAt: Number.isFinite(startedAt) ? startedAt : 0,
        endedAt,
        totalMs,
        modelMs,
        waitMs,
        toolMs,
        shellMs,
        pluginMs,
        humanMs,
        retryMs,
        otherMs,
        tokens,
        rate,
        toolCount,
        shellCount,
        pluginCount,
        tools: aggregated,
        humanCount,
        pendingHumanMs,
        longestToolMs,
    };
}
/**
 * Summarize every turn in the session. Inter-turn idle gaps are excluded: the
 * cumulative figures are sums of the individual turn summaries.
 * @param {TurnInput} input
 * @returns {{ summary: TurnSummary; turns: TurnSummary[] } | undefined}
 */
function summarizeSession(input) {
    /** @type {TurnSummary[]} */
    const turns = [];
    for (const slice of splitTurns(input)) {
        /**
         * @param {Interval} interval
         */
        const inWindow = (interval) => interval.end > slice.windowStart && interval.start < slice.windowEnd;
        const summary = summarizeTurn({
            messages: slice.messages,
            now: input.now,
            running: slice.running,
            executionStart: slice.executionStart,
            human: input.human.filter(inWindow),
            humanOpen: slice.running ? input.humanOpen : [],
            retry: input.retry.filter(inWindow),
            live: slice.running ? input.live : undefined,
        });
        if (summary)
            turns.push(summary);
    }
    if (turns.length === 0)
        return undefined;
    return { summary: aggregateTurns(turns, input.running), turns };
}
/**
 * Duration for menus, e.g. `250ms`, `1.2s`, `12s`, `2m 5s`, `1h 10m`.
 * @param {number} ms
 */
function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0)
        return "0s";
    if (ms < 1000)
        return `${Math.round(ms)}ms`;
    const seconds = ms / 1000;
    if (seconds < 10)
        return `${seconds.toFixed(1)}s`;
    if (seconds < 60)
        return `${Math.round(seconds)}s`;
    const totalMinutes = Math.floor(seconds / 60);
    const restSeconds = Math.round(seconds % 60);
    if (totalMinutes < 60) {
        return restSeconds > 0 ? `${totalMinutes}m ${restSeconds}s` : `${totalMinutes}m`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const restMinutes = totalMinutes % 60;
    return restMinutes > 0 ? `${hours}h ${restMinutes}m` : `${hours}h`;
}
/**
 * Compact duration for the pill label, e.g. `1.2s`, `12s`, `2m05s`, `1h10m`.
 * @param {number} ms
 */
function formatShortDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0)
        return "0s";
    if (ms < 10_000)
        return `${(ms / 1000).toFixed(1)}s`;
    const totalSeconds = Math.round(ms / 1000);
    if (totalSeconds < 60)
        return `${totalSeconds}s`;
    const totalMinutes = Math.floor(totalSeconds / 60);
    const restSeconds = totalSeconds % 60;
    if (totalMinutes < 60) {
        return restSeconds > 0
            ? `${totalMinutes}m${restSeconds.toString().padStart(2, "0")}s`
            : `${totalMinutes}m`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const restMinutes = totalMinutes % 60;
    return restMinutes > 0
        ? `${hours}h${restMinutes.toString().padStart(2, "0")}m`
        : `${hours}h`;
}
/**
 * @param {number | undefined} rate
 */
function formatRate(rate) {
    if (rate === undefined || !Number.isFinite(rate) || rate < 0)
        return "— tok/s";
    if (rate >= 10_000)
        return `${Math.round(rate / 1000)}k tok/s`;
    if (rate >= 1000)
        return `${(rate / 1000).toFixed(1)}k tok/s`;
    if (rate >= 100)
        return `${Math.round(rate)} tok/s`;
    if (rate >= 10)
        return `${rate.toFixed(0)} tok/s`;
    return `${rate.toFixed(1)} tok/s`;
}
/**
 * @param {number} tokens
 */
function formatTokens(tokens) {
    if (!Number.isFinite(tokens) || tokens <= 0)
        return "0";
    if (tokens >= 1_000_000)
        return `${(tokens / 1_000_000).toFixed(1)}M`;
    if (tokens >= 10_000)
        return `${Math.round(tokens / 1000)}k`;
    if (tokens >= 1000)
        return `${(tokens / 1000).toFixed(1)}k`;
    return `${Math.round(tokens)}`;
}
