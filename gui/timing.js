"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTimingRegistry = createTimingRegistry;
const turn_ts_1 = require("./turn.js");
const KEEP_MS = 2 * 60 * 60 * 1000;
/**
 * @typedef {import("@opencode/client").SessionMessageInfo} SessionMessageInfo
 * @typedef {{ start: number; end: number }} Interval
 * @typedef {{ id?: string; modelID?: string; providerID?: string }} ModelRefLike
 * @typedef {{
 *   created?: number;
 *   data?: {
 *     sessionID?: string;
 *     form?: { sessionID?: string; id?: string };
 *     id?: string;
 *     requestID?: string;
 *     delta?: string;
 *     model?: ModelRefLike;
 *     tokens?: { output?: number; reasoning?: number };
 *   };
 * }} TimingEvent
 * @typedef {{
 *   human: Interval[];
 *   retry: Interval[];
 *   permissionOpen: Map<string, { id: string; start: number }>;
 *   formOpen: Map<string, { id: string; start: number }>;
 *   touchedAt: number;
 *   retryOpen?: { id: string; start: number };
 *   live?: { chars: number; model?: ModelRefLike; firstDeltaAt?: number; fresh: boolean };
 *   executionStart?: number;
 * }} TimingState
 */
/**
 * @param {number} at
 * @returns {TimingState}
 */
function createState(at) {
    return {
        human: [],
        retry: [],
        permissionOpen: new Map(),
        formOpen: new Map(),
        touchedAt: at,
    };
}
/**
 * Observe every session on one server. The persisted message store supplies
 * steps, tokens and tool times; live events supply streaming deltas,
 * permission/form waits and provider retry waits. State is keyed by session and
 * survives panel mounts, so closing the Overview does not reset live waits.
 * @param {{ charsPerToken?: number }} [input]
 */
function createTimingRegistry(input) {
    const fallbackRatio = input?.charsPerToken ?? 4;
    /** @type {Map<string, TimingState>} */
    const sessions = new Map();
    /** @type {Map<string, number>} */
    const ratios = new Map();
    /**
     * @param {string} id
     * @param {number} at
     * @returns {TimingState}
     */
    const stateFor = (id, at) => {
        let state = sessions.get(id);
        if (!state) {
            state = createState(at);
            sessions.set(id, state);
        }
        state.touchedAt = at;
        return state;
    };
    /**
     * @param {TimingEvent} event
     * @param {boolean} [form]
     * @returns {TimingState | undefined}
     */
    const eventState = (event, form = false) => {
        const id = form ? event.data?.form?.sessionID : event.data?.sessionID;
        if (!id)
            return undefined;
        return stateFor(id, event.created ?? Date.now());
    };
    /**
     * @param {TimingState} state
     * @param {number} at
     */
    const closeRetry = (state, at) => {
        if (!state.retryOpen)
            return;
        state.retry.push({ start: state.retryOpen.start, end: at });
        state.retryOpen = undefined;
    };
    /**
     * @param {TimingState} state
     * @param {TimingEvent} event
     */
    const addDelta = (state, event) => {
        const delta = event.data?.delta;
        if (!delta)
            return;
        const at = event.created ?? Date.now();
        if (!state.live)
            state.live = { chars: 0, firstDeltaAt: at, fresh: false };
        if (state.live.firstDeltaAt === undefined)
            state.live.firstDeltaAt = at;
        state.live.chars += delta.length;
        state.touchedAt = at;
    };
    /**
     * @param {TimingState} state
     * @param {TimingEvent} event
     */
    const finishStep = (state, event) => {
        if (state.live?.fresh) {
            const tokens = (event.data?.tokens?.output ?? 0) + (event.data?.tokens?.reasoning ?? 0);
            const key = (0, turn_ts_1.modelKey)(state.live.model);
            const next = (0, turn_ts_1.calibrateRatio)(ratios.get(key), state.live.chars, tokens);
            if (next !== undefined) {
                ratios.set(key, next);
                if (key !== "*") {
                    const fallback = (0, turn_ts_1.calibrateRatio)(ratios.get("*"), state.live.chars, tokens);
                    if (fallback !== undefined)
                        ratios.set("*", fallback);
                }
            }
        }
        state.live = undefined;
        state.touchedAt = event.created ?? Date.now();
    };
    /**
     * @param {(type: string, handler: (event: TimingEvent) => void) => () => void} on
     */
    const attach = (on) => {
        const cleanups = [
            on("session.execution.started", (event) => {
                const state = eventState(event);
                if (!state)
                    return;
                state.executionStart = event.created ?? Date.now();
                state.live = undefined;
            }),
            on("session.execution.succeeded", (event) => {
                const state = eventState(event);
                if (!state)
                    return;
                closeRetry(state, event.created ?? Date.now());
                state.executionStart = undefined;
                state.live = undefined;
            }),
            on("session.execution.failed", (event) => {
                const state = eventState(event);
                if (!state)
                    return;
                closeRetry(state, event.created ?? Date.now());
                state.executionStart = undefined;
                state.live = undefined;
            }),
            on("session.execution.interrupted", (event) => {
                const state = eventState(event);
                if (!state)
                    return;
                closeRetry(state, event.created ?? Date.now());
                state.executionStart = undefined;
                state.live = undefined;
            }),
            on("session.step.started", (event) => {
                const state = eventState(event);
                if (!state)
                    return;
                closeRetry(state, event.created ?? Date.now());
                state.live = { chars: 0, model: event.data?.model, fresh: true };
            }),
            on("session.text.delta", (event) => {
                const state = eventState(event);
                if (state)
                    addDelta(state, event);
            }),
            on("session.reasoning.delta", (event) => {
                const state = eventState(event);
                if (state)
                    addDelta(state, event);
            }),
            on("session.tool.input.delta", (event) => {
                const state = eventState(event);
                if (state)
                    addDelta(state, event);
            }),
            on("session.step.ended", (event) => {
                const state = eventState(event);
                if (state)
                    finishStep(state, event);
            }),
            on("session.step.failed", (event) => {
                const state = eventState(event);
                if (!state)
                    return;
                state.live = undefined;
            }),
            on("session.retry.scheduled", (event) => {
                const state = eventState(event);
                if (!state || state.retryOpen)
                    return;
                state.retryOpen = {
                    id: "retry",
                    start: event.created ?? Date.now(),
                };
            }),
            on("permission.asked", (event) => {
                const state = eventState(event);
                const id = event.data?.id;
                if (!state || !id)
                    return;
                state.permissionOpen.set(id, {
                    id,
                    start: event.created ?? Date.now(),
                });
            }),
            on("permission.replied", (event) => {
                const state = eventState(event);
                const id = event.data?.requestID;
                if (!state || !id)
                    return;
                const open = state.permissionOpen.get(id);
                if (!open)
                    return;
                state.permissionOpen.delete(id);
                state.human.push({ start: open.start, end: event.created ?? Date.now() });
            }),
            on("form.created", (event) => {
                const state = eventState(event, true);
                const id = event.data?.form?.id;
                if (!state || !id)
                    return;
                state.formOpen.set(id, {
                    id,
                    start: event.created ?? Date.now(),
                });
            }),
            on("form.replied", (event) => {
                const state = eventState(event);
                const id = event.data?.id;
                if (!state || !id)
                    return;
                const open = state.formOpen.get(id);
                if (!open)
                    return;
                state.formOpen.delete(id);
                state.human.push({ start: open.start, end: event.created ?? Date.now() });
            }),
            on("form.cancelled", (event) => {
                const state = eventState(event);
                const id = event.data?.id;
                if (!state || !id)
                    return;
                const open = state.formOpen.get(id);
                if (!open)
                    return;
                state.formOpen.delete(id);
                state.human.push({ start: open.start, end: event.created ?? Date.now() });
            }),
        ];
        return () => cleanups.forEach((cleanup) => cleanup());
    };
    /**
     * @param {string} sessionID
     * @param {ReadonlyArray<SessionMessageInfo>} messages
     * @param {number} now
     * @param {boolean} running
     */
    const snapshot = (sessionID, messages, now, running) => {
        const state = sessions.get(sessionID);
        /** @type {Interval[]} */
        const humanOpen = [];
        if (state) {
            for (const open of state.permissionOpen.values()) {
                humanOpen.push({ start: open.start, end: now });
            }
            for (const open of state.formOpen.values()) {
                humanOpen.push({ start: open.start, end: now });
            }
            state.touchedAt = now;
        }
        const retry = state ? state.retry.slice() : [];
        if (state?.retryOpen)
            retry.push({ start: state.retryOpen.start, end: now });
        return (0, turn_ts_1.summarizeSession)({
            messages,
            now,
            running,
            executionStart: state?.executionStart,
            human: state?.human ?? [],
            humanOpen,
            retry,
            live: state?.live?.fresh && state.live.chars > 0
                ? {
                    chars: state.live.chars,
                    charsPerToken: (0, turn_ts_1.ratioFor)(ratios, state.live.model, fallbackRatio),
                    streamedAt: state.live.firstDeltaAt,
                }
                : undefined,
        });
    };
    /**
     * @param {number} now
     */
    const prune = (now) => {
        const cutoff = now - KEEP_MS;
        for (const [id, state] of sessions) {
            state.human = state.human.filter((interval) => interval.end > cutoff);
            state.retry = state.retry.filter((interval) => interval.end > cutoff);
            const idle = state.touchedAt < cutoff &&
                state.executionStart === undefined &&
                state.live === undefined &&
                state.retryOpen === undefined &&
                state.permissionOpen.size === 0 &&
                state.formOpen.size === 0;
            if (idle)
                sessions.delete(id);
        }
    };
    return { attach, snapshot, prune };
}
