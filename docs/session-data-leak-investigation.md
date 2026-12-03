# Investigation: session data leaking between OpenCode sessions

**Date:** 2026-12-03
**Scope:** `opencode-session-overview` + OpenCode Desktop `2.4.4` (`app.asar`) + `opencode-cli` `2.4.4` server (`packages/core`, `packages/server`)
**Status:** Root cause A fixed on 2026-12-03 (non-suspending `vcs.status` loader). Root cause B remains open. No other repository files changed.

---

## 1. Reported symptom

In OpenCode Desktop, switching sessions (or viewing a session that is running while another
session is active) shows another session's data mixed into the current one:

- **Progress** (todo plan) from a different session.
- **Timing** and **Context** values that do not belong to the session on screen.
- **Changes** (working-tree file count) from a different directory.
- Slow/frozen session switching, and occasionally a fatal renderer crash.

Screenshot under investigation: `Screenshot 2026-12-03 at 08.05.27.png`
(`08:05:27 CET` = `07:05:27Z`), session **ATC voices with Drama 3**
(`ses_dc557b008ffe8aBpI5CSvGecp2`, `/Users/olasundell/code/own/atc-game`).

In that frame:

- Header, timeline, `Overview` → `Now`, `Timing`, `Context`, `Changes` **all match ATC**.
- Both Desktop's built-in `<SessionTodoPill>` (above the composer) **and**
  `Overview` → `Progress` show **Astrid's** plan:
  `"Add Abisko Basic-auth client module"` (`in_progress`, Step 1 of 5).

The Astrid plan comes from `ses_dc7e53d82ffeKohEQFv8miymFR`
(`Re-implementing Astrid in Rust`), message `msg_23aa6d6410011Bc8FeHqcy76hW`,
written `2026-12-03 06:45:42Z` (`todowrite` completed `06:45:50Z`).

---

## 2. Method

- Audited the plugin: `src/gui.tsx`, `src/timing-panel.ts`, `src/timing.ts`,
  `src/context.ts`, `src/turn.ts`, `src/todos.ts`, `src/now.ts`, `src/overview.ts`,
  `src/timing-runtime.ts`, `dist/gui-experimental.cjs`.
- Extracted and audited OpenCode Desktop `2.4.4`: `/Applications/OpenCode.app/Contents/Resources/app.asar`
  (full `.js.map` sourcemaps: `main-C8a9FiQ2.js.map`, `route-DT-P0K9s.js.map`,
  `dropzone-CK14Ku29.js.map`, `effect-Bp1JpX62.js.map`).
- Read the matching server code at tag `v2.4.4` (`packages/core/src/session/{store,history,projector}.ts`,
  `packages/server/src/handlers/message.ts`) and `packages/client/src/solid/data.ts`.
- Queried `~/.local/share/opencode/opencode.db` (`session_v2`, `session_message`,
  `session_part`, `event`, `todo`, `session_inbox`).
- Decompressed Electron's HTTP cache for the Desktop renderer
  (`~/Library/Application Support/ai.opencode.desktop/Cache/Cache_Data`) to check
  what ATC's transcript request actually returned.
- Read Desktop logs:
  - `~/Library/Application Support/ai.opencode.desktop/logs/20261203T052325/`
  - `~/Library/Application Support/ai.opencode.desktop/logs/20261203T065527/`
  - `~/Library/Application Support/ai.opencode.desktop/logs/20261203T075518/`
  - `~/.local/share/opencode/log/opencode.log`
- Reproduced SolidJS behavior with `solid-js@1.9.17`, `solid-js/store`,
  `solid-js/web` and `happy-dom` (temp scripts outside the repo; not committed).

---

## 3. Confirmed root cause A — `createResource` in `Overview` suspends the router's navigation transition

### Where

- `src/gui.tsx:363-383` — `createResource` keyed on
  `[props.session.server.id, directory(), props.session.server.connected]`,
  fetching `client.vcs.status({ location: { directory } })`.
- `src/gui.tsx:382` — `files = createMemo(() => changes() ?? [])`.
- `src/gui.tsx:383` — `totals = createMemo(() => sumChanges(files()))`.
- `src/gui.tsx:1086` — `totals()` is read unconditionally in the `Changes` section
  (outside `<Show when={!changes.loading}>`), so `Overview` always suspends while
  `vcs.status` is pending.

`Overview` renders inside Desktop's session route `<Suspense>`
(`packages/app/src/shell/routes/routes.tsx:71`), and every Desktop tab switch runs inside
`@solidjs/router`'s `startTransition` (`packages/app/src/shell/tabs/tabs.tsx:402, 526, 679`
→ `@solidjs/router/dist/routing.js:386`).

Desktop itself forbids this pattern in the session route —
`packages/app/src/session/session-resolution.ts:22-25`:

> "Resolution is imperative rather than a resource on purpose: a resource created here would be
> created inside the router's navigation transition, and suspending that transition deadlocks the
> URL commit and double-mounts the session header portals from the transition's shadow render."

Confirmed across all `app.asar` chunks: **no file under `packages/app/src/session/` calls
`createResource`** (the only session-adjacent resource is in `new-session/`).

### Log evidence (this machine)

`GET /api/vcs/status` repeatedly stalled until Desktop's 60s
`requestHeadersTimeoutMs` aborted it, while the request queue reported thrashing:

- `~/.local/share/opencode/log/opencode.log`
  - `2026-12-03T06:54:34.262Z` — `GET /api/vcs/status` `http.span=94608` `http.status=499`
  - `2026-12-03T06:57:49.394Z` — `GET /api/vcs/status` `http.span=60732` `http.status=499`
  - `2026-12-03T07:07:37.474Z` — `GET /api/vcs/status` `http.span=60164` `http.status=499`
- `logs/20261203T065527/renderer.log` — 11 ×
  `[server-request-queue] server thrashing detected` (incl. 07:55:44, 07:56:44, 07:57:53, 07:58:03…).
  `/api/vcs` is limited to `REQUEST_QUEUE_SLOW_LIMIT = 2` in
  `packages/app/src/runtime/server/request-queue-machine.ts`.

### Reproduced consequences (`solid-js@1.9.17`, `solid-js/web`, `happy-dom`)

Switching between sessions in different directories (e.g. `astrid-rust` ↔ `atc-game`)
while `vcs.status` is slow:

1. **Whole navigation transition suspends.** The visible UI stays frozen on the previous
   session (Progress, Timing, Context, Changes, route) until `vcs.status` settles or times out
   (up to 60s).
2. **The 2-second timer keeps running outside the transition.**
   `useTurnTiming`'s `setInterval` (`src/timing-panel.ts:14`) fires while `Transition.running`
   is `false`, recomputing the *old* session's Timing/Context even though the transition is
   pending. Meanwhile `activity`/`todos` memos have already rebound their store subscriptions
   to the *pending target* session during the transition's shadow render, so live SSE updates
   to the still-visible old session stop reaching `Now`/`Progress`.
3. **Cross-session `Changes` overwrite via `refetch()`.**
   `src/gui.tsx:410-420` subscribes `filesystem.changed` and `session.execution.succeeded` to
   `refetch()`. If a file event lands while the transition is suspended, `createResource.load()`
   runs outside the transition, reads `directory()` from the committed `.value` (the old
   session), removes the new session's promise from `Transition.promises` (forcing an immediate
   commit to the new session), and leaves the **old directory's** `vcs.status` request as the
   latest in-flight `pr` — which then overwrites the new session's `Changes` when it resolves.
4. **Clicking back to the previous tab is silently dropped.**
   While `A → B` is suspended, `reference()` outside the transition still returns `A`, so
   `@solidjs/router/dist/routing.js:380` (`if (newTarget.value === reference()) return`) drops
   `navigate(A)`. The app later jumps to `B` when `vcs.status(B)` resolves/aborts.
5. **Premature disposal of the still-visible session's memos.**
   `packages/app/src/runtime/plugin/mounted-session.ts:395` calls `root.dispose?.()`
   synchronously inside the transition's shadow render, tearing down the visible session's
   `project` / `listedProject` / `local` memos while the switch hangs.
6. **Happens even when Overview is closed.** `RegionContent` (`panels.tsx:572, 659`) and
   `SideRegion` (`side-region.tsx:66`) keep `Overview` mounted behind
   `[content-visibility:hidden]`, so `vcs.status` still fires and suspends transitions on every
   cross-directory session switch.

Both fatal renderer crashes in the Desktop logs are classic SolidJS concurrent-transition
failure modes:

- `logs/20261203T052325/renderer.log:35-50` — `07:48:30`
  `TypeError: c(...).get(...) is not a function` in `route-DT-P0K9s.js:26:3904`
  (timeline projection `shows()`).
- `logs/20261203T065527/renderer.log:114-130` — `08:42:24`
  `Error: Stale read from <Show>.` in `main-C8a9FiQ2.js`.

---

## 4. Confirmed root cause B — additional staleness/leak bugs in the plugin

These reproduce without a suspended transition.

### B1. `Changes` shows the previous session's files while loading

`src/gui.tsx:363-383, 521, 1086`

- `createResource` retains the previous directory's `VcsFileStatus[]` while `changes.loading`
  is `true`.
- Only `+N -M` is hidden by `<Show when={!changes.loading} fallback={<ctx.ui.Loader/>}>`.
- The `"N changed file(s)"` subtitle (`src/gui.tsx:1086`) and the `Changes` dialog
  (`openChanges`, `src/gui.tsx:520-555`) immediately show the previous session's list.
- `files = createMemo(() => changes() ?? [])` and `totals()` are also read unconditionally, so
  the resource suspends the surrounding `<Suspense>` instead of loading locally.

### B2. `context` and `waitingOnYou` untrack `props.session`

`src/gui.tsx:301-314` (`waitingOnYou`) and `src/gui.tsx:320-348` (`context`)

- Both memos depend only on `timing()` and wrap **all** `props.session` / store reads in
  `untrack(...)`.
- Switching from a session with `timing() === undefined` to another session whose `timing()`
  is also `undefined` (empty, or not yet hydrated) makes Solid's memo equality
  (`undefined === undefined`) suppress downstream recomputation. The previous session's
  `waitingOnYou` (pending permission/form) or `context` leaks until the new session produces a
  non-`undefined` `timing()`.
- Same class of bug as the already-fixed `useTurnTiming` in commit `749f753`
  ("Keep Overview timing on the routed session").

### B3. `timing` and `context` ignore message-store changes

`src/timing-panel.ts:24-37`, `src/gui.tsx:322-324`

- Both read `store.session.message.list(id)` inside `untrack(...)`, so they only recompute on
  the 2-second tick (or a session change).
- Switching to a session whose messages were evicted
  (`createSessionRetention`: open tabs + 3 recent sessions) or are still syncing computes
  `undefined` immediately, ignores `message.sync` completing, and stays on
  `"No turns yet"` / `"No usage yet"` for up to 2 seconds.

### B4. `allTurns` survives session switches

`src/gui.tsx:273` — `const [allTurns, setAllTurns] = createSignal(false)` is component-local
state; the "Show all turns" toggle carries across routed sessions.

---

## 5. What was ruled out (with evidence)

### Not a server-side cross-session leak

- `packages/core/src/session/store.ts` — every `messageRows`, `messages`, `message`,
  `lastAssistantAfter` query filters by `sessionID`/`messageID` (`eq(SessionMessageTable.session_id, …)`).
- `packages/core/src/session/history.ts` — `messageEntries` filters by `sessionID`;
  `withParts` joins `session_part` by `message_id` only, and `session_part.message_id` is
  unique to one message.
- `packages/server/src/handlers/message.ts` — path parameter `sessionID` is passed straight
  through; no shared mutable message state.
- `packages/client/src/solid/data.ts` — every `store.session.message[...]` write
  (`message.update`, `insert`, `reconcile`, `evictSession`, `removeSession`) is keyed by
  `sessionID`; `messageIndex` is per-session; SSE handlers switch on `event.data.sessionID`.

### Not present in the database / HTTP cache for ATC

- `opencode.db`: for `ses_dc557b008ffe8aBpI5CSvGecp2` there are **0** `todowrite` parts and
  **0** `Abisko` matches (checked across all `session_message` and `session_part` rows, and a
  broad scan of every table column).
- Electron HTTP cache: decompressed
  `6bcf42c21b35ed9f_0` (`http://127.0.0.1:49374/api/session/ses_dc557b008ffe8aBpI5CSvGecp2/message?limit=40&order=desc`)
  contains **0** `todowrite` parts and **0** `Abisko` matches.

### Not stale state from "the last time Astrid was routed"

At `07:05:27Z`, Astrid had already replaced the `06:45:50Z` plan twice:

- `07:01:36Z` — `msg_23ab55e72001DWWkzMAxDwEYn2`: all 5 Abisko items `completed`.
- `07:05:04Z` — `msg_23ab874560014XWRyUtTRgrT5K`: switched to `ActiveUserStore` `in_progress`.

So a live Astrid store at that moment would have shown `ActiveUserStore`, not the old Abisko
`in_progress` plan.

### Not SSE replay

Desktop `2.4.4` freshly started at `06:55:27Z` (`logs/20261203T065527/main.log`), ~10 minutes
**after** `msg_23aa6d6410011Bc8FeHqcy76hW` completed. That message could only enter renderer
memory via an HTTP `GET /api/session/ses_dc7e53d82ffeKohEQFv8miymFR/message` after launch,
never through the live event stream.

### Not DeepSeek's earlier "memo tracking" diagnosis

- `<SessionTodoPill>` is host code and lives inside
  `<Show when={composer.active()} keyed>` (`packages/app/src/session/screen.tsx:463`), so it
  remounts per `sessionID`.
- It was unmounted when ATC went idle at `07:00:10Z` and remounted at `07:01:40Z`.
- `Overview`'s `todos` (`src/gui.tsx:275`) and `activity` (`src/gui.tsx:284`) have identical
  reactive dependencies (`props.session.id` + `store.session.message.list(props.session.id)`),
  yet in the screenshot `activity` matched ATC's `07:05:04Z` `rg -l` and `todos` did not.
- Full host getter chain (`MountedSession` → `props.session` → `store.session.message.list(id)`)
  switches synchronously in SolidJS (verified with a standalone test).

### Not a client store bug in `v2.4.4`

`packages/client/src/solid/data.ts` scopes `reconcile`, `produce`, `evictSession`,
`removeSession`, `message.sync`, `message.loadMore`, and every SSE handler by `sessionID`.
No code path writes one session's messages into another session's key.

---

## 6. Verification of the screenshot's numbers

Running the plugin's actual `summarizeSession` / `summarizeContext` against ATC's
`opencode.db` rows with a `07:05:27Z` cutoff reproduces the screenshot exactly:

| Field | Reproduced | Screenshot |
|---|---|---|
| `Now` | `Running rg -l --hidden --max-filesize 2M …` | same |
| Timing rate | `131 tok/s` (displayed as `134 tok/s` with live calibration) | `134 tok/s` |
| Current turn | Model 2m13s / Shell 26s / Tools 0s / Other 1m7s | same |
| Cumulative | Model 4m16s / Shell 2m43s / Tools 4.1s / Other 1m21s | same |
| Tokens | `33 547` → `34k` | `34k tokens` |
| Context | `113k / 1.0M`; System 420 / Tools-overhead 34k / Chat 33k / Results 46k | same |
| Turn growth | `+18k this turn · 7.8k results` | same |
| Top consumer | `webfetch …` | same |
| Changes | 16 changed files | `16 changed files` |

This is strong evidence the other `Overview` sections were reading ATC's store at that moment.

---

## 7. The remaining unexplained anomaly (Turn 1 screenshot)

**Proved:**

- If `msg_23aa6d6410011Bc8FeHqcy76hW` were present in
  `store.session.message["ses_dc557b008ffe8aBpI5CSvGecp2"]` **before ATC's first user message**,
  every pixel of the screenshot would match:
  - host `<SessionTodoPill>` and `Overview` `Progress` both find the Abisko plan;
  - `Now` and `Context` still match ATC (they look at the newest assistant);
  - `Timing` still yields the same `34k` / `Model 4m 16s`;
  - the timeline hides `todowrite` parts.
- Neither the `createResource` transition-suspension bug (root cause A) nor any static code
  path found in `opencode-session-overview`, Desktop `2.4.4`, or `opencode-cli` `v2.4.4`
  reproduces that exact split:
  **ATC's `Now`/`Timing`/`Context`/`Changes` displayed simultaneously with Astrid's
  `06:45:50Z` plan in both host pill and Overview Progress.**

**Not proved:**

- How an Astrid `todowrite` message would have entered ATC's `store.session.message` key in the
  live renderer. No write path in the server, client store, or Desktop code was found that
  copies messages across session IDs.

**How to close the gap if it recurs:**

1. Remove `createResource` from `Overview` (make `vcs.status` an imperative, non-suspending
   fetch) so suspended router transitions are eliminated as a confounder.
2. Reproduce while DevTools is open and inspect
   `store.session.message["<current session id>"]` for foreign message IDs, plus
   `store.session.message` key membership.
3. Capture `renderer.log` at the moment of the split — the `Stale read from <Show>` /
   `c(...).get(...) is not a function` crashes are the strongest signals of a corrupted
   SolidJS reactive graph during a suspended transition.

---

## 8. Fix implemented (2026-12-03)

**Root cause A is fixed.** `Overview` no longer calls `createResource` for `vcs.status`; the read is
an imperative, non-suspending loader, so a slow `vcs.status` cannot suspend
`@solidjs/router`'s navigation transition.

- **`src/changes.ts`** (new) — `createChangesLoader({ target, fetch })`:
  - reads the mounted directory synchronously, then again when the routed server, directory or
    connection changes;
  - clears the row immediately when the directory changes, so the previous session's files never
    render under the new one;
  - keeps the current files during a same-directory refetch (no blink);
  - tags each read with a request id and the directory key, so a late response for a previous
    directory is dropped;
  - turns fetch rejections (and synchronous throws) into an empty file list;
  - exposes `files()`, `loading()` and `refetch()`.
- **`src/gui.tsx`** — `Overview` now uses the loader. `Changes` shows `Loading changes…` while the
  current directory is read, and the dialog description follows the same state. `filesystem.changed`
  and `session.execution.succeeded` still debounce a refetch, but it can no longer overwrite the
  new session's files because stale reads are dropped by key.
- **`test/changes.test.ts`** (new) — five regression cases:
  1. a directory switch clears the previous files at once;
  2. a late read for the previous directory cannot overwrite the routed one;
  3. a refetch keeps the current files until the new read settles;
  4. a failed read reads as no changes;
  5. reconnecting re-reads the directory without clearing it.

**Verification run:**

- `pnpm run typecheck` — clean.
- `pnpm run lint` — clean (`oxlint --deny-warnings`).
- `pnpm test` — **49 pass, 0 fail** (44 existing + 5 new).
- `pnpm run build` — 48.04 kB bundle; built output no longer contains `createResource` and does
  contain the imperative `vcs.status` loader.
- A `happy-dom` + `solid-js` harness with the loader inside `<Suspense>` and a deliberately
  unresolved `vcs.status`: `startTransition` to the new directory **committed immediately**
  (`Transition: committed`, no `SUSPENDED` fallback), the previous directory's files were cleared
  at once, the new directory's files filled in when the read settled, and a late response for the
  previous directory did not replace them (`PASS`).

**Remaining follow-ups (root cause B, not implemented):**

1. Make `context` and `waitingOnYou` track `props.session` (or a single `currentSession`
   accessor) directly, and remove the `untrack` around `props.session`/store reads.
2. Make `timing`/`context` also track `store.session.message.list(id)` (or a message-version
   signal) so they refresh when a transcript syncs, not only on the 2-second tick.
3. Reset `allTurns` when the routed session changes.
4. Extend `test/timing-panel.test.ts` coverage to Progress/Context/Changes and add a switch test
   for the remaining sections.

---

## 9. Key file references

**Plugin**

- `src/gui.tsx:268-348` — `Overview`: `timing`, `todos`, `activity`, `waitingOnYou`, `context`.
- `src/gui.tsx:363-383` — imperative `vcs.status` loader (`createChangesLoader`) and `files`/`totals`.
- `src/changes.ts` — non-suspending changes loader (request ids, directory keys, refetch).
- `test/changes.test.ts` — five regression cases for session switching.
- `src/gui.tsx:399-427` — `syncSources` + `filesystem.changed` → `refetch()`.
- `src/gui.tsx:1086` — `Changes` subtitle, now guarded by `changes.loading()`.
- `src/timing-panel.ts:12-38` — `useTurnTiming` (2s tick + `untrack`).
- `src/timing.ts:88-300` — per-server `createTimingRegistry`, keyed by `sessionID`.
- `src/context.ts:250-381` — `summarizeContext`.
- `src/turn.ts` — `summarizeSession` / `summarizeTurn`.
- `dist/gui-experimental.cjs` — built bundle loaded by Desktop (rebuilt with the loader fix).

**Desktop `2.4.4` (`app.asar`, sourcemaps)**

- `packages/app/src/shell/routes/routes.tsx:61-95` — session route `<Suspense>`.
- `packages/app/src/session/session-resolution.ts:14-110` — imperative resolution, "no resource" rule.
- `packages/app/src/runtime/plugin/panels.tsx:559-689` — `RegionContent` keeps tabs mounted.
- `packages/app/src/runtime/plugin/side-region.tsx` — `RegionContent` under `content-visibility`.
- `packages/app/src/runtime/plugin/mounted-session.ts:312-400` — per-routed-session object, `root.dispose()`.
- `packages/app/src/session/composer/region.tsx:430-640` — host `<SessionTodoPill>`, `sessionTodos(history.messages())`.
- `packages/app/src/session/composer/todos.ts` — host's own `sessionTodos` copy.
- `packages/app/src/session/screen.tsx:463` — `<Show when={composer.active()} keyed>`.
- `packages/app/src/runtime/server/request-queue-machine.ts` — 60s timeout / slow-limit 2.
- `packages/client/src/solid/data.ts` — `store.session.message`, `reconcile`, `evictSession`.

**Server (`v2.4.4`)**

- `packages/core/src/session/store.ts` — scoped message queries.
- `packages/core/src/session/history.ts` — scoped `messageEntries`, `withParts`.
- `packages/server/src/handlers/message.ts` — `GET /api/session/:sessionID/message`.
- `packages/server/src/event-feed.ts` — SSE fan-out.

**Data & logs**

- `~/.local/share/opencode/opencode.db` — `session_v2`, `session_message`, `session_part`.
- `~/.local/share/opencode/log/opencode.log` — `vcs.status` 499s, session activity.
- `~/Library/Application Support/ai.opencode.desktop/logs/20261203T065527/renderer.log`.
- `~/Library/Application Support/ai.opencode.desktop/logs/20261203T052325/renderer.log`.
- `~/Library/Application Support/ai.opencode.desktop/Cache/Cache_Data` — Electron HTTP cache.

---

## 10. Final takeaways

1. **The biggest confirmed defect was architectural:** `Overview`'s `createResource` for
   `vcs.status` ran inside Desktop's session-route `<Suspense>` and suspended
   `@solidjs/router`'s navigation transition. Desktop's own code explicitly forbids this
   pattern. With slow `vcs.status` (observed: 499s at ~60s), this froze session switching,
   kept the old session's sections live while subscriptions rebind to the new one, let
   `refetch()` overwrite the new session's `Changes` with the old directory's, dropped
   navigation back to the previous tab, and disposed the visible session's memos mid-switch.
   **Fixed in §8:** replaced with a non-suspending loader in `src/changes.ts`.
2. **`Overview` has independent staleness bugs** (`context` / `waitingOnYou` untracking
   `props.session`, `timing`/`context` ignoring message-store changes, `changes`
   subtitle/dialog showing the previous directory, `allTurns` surviving switches).
3. **Server, client store, and HTTP transport are clean:** no cross-session message mixing was
   found in `v2.4.4`.
4. **The Turn 1 screenshot's exact split is not fully explained by static analysis.** If it
   recurs, inspect the live renderer store for foreign message IDs in
   `store.session.message[<session>]`. Fixing root cause A first removes the most likely
   confounder, since suspended SolidJS transitions are exactly the regime in which reactive
   graphs produce `Stale read from <Show>` and cross-session UI.
