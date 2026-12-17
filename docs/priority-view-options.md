# Priority view options

**Date:** 2026-12-03
**Scope:** `opencode-session-overview` + OpenCode Desktop `2.4.4`
**Goal:** one-click access to the latest root sessions across projects, matching Codex's **Priority** list.

---

## 1. What the host already has

OpenCode's Recent sidebar is already a Priority list by default:

```ts
// app 2.4.4, recent-view.ts
export const DEFAULT_RECENT_VIEW: RecentView = {
  groupBy: "none",
  sortBy: "updated",
  direction: "desc",
  metadata: false,
  emptyGroups: false,
  collapsed: [],
}
```

It persists the user's last choice at `navigation.recent-view`. Once the user picks
**Group by → Project**, the same sidebar no longer behaves like Priority, and switching back takes
three or more actions.

The host also has a modal version of the same view:

- Command: **Search sessions** (`sessions.search`, default `mod+shift+f`).
- Implementation: `DialogSessionSearch`.
- Data: `createAllServerSessionEntries({ includeArchived: true, recentLimit: 10 })`, so it lists
  recent sessions across every server with the command palette's keyboard navigation.

So the missing piece is not the data or the sort order. It is a **stable, one-click entry point**
that does not require the sidebar's Group by menu.

---

## 2. What a plugin can and cannot do

Supported GUI slots in `@opencode/plugin` 2.3.2 / Desktop 2.4.4:

| Slot | Where it renders |
| --- | --- |
| `window.bottom` | Full-width strip above toasts |
| `session.header` | Timeline title row |
| `session.location.menu` | Project/location menu |
| `session.panel.end` | Actions at the end of the side-region tab strip |

There is **no main-sidebar slot**. A plugin cannot add a button next to the sidebar's Group and
sort control, and it cannot set `navigation.recent-view` through a public API. Driving that menu
with DOM clicks or writing host storage would be brittle and version-specific.

What a plugin *can* do:

- Read sessions from each server:
  `client.session.list({ parentID: null, archived: false, order: "desc", limit: 50 })`.
  This is the same query the host's Recent view uses.
- Read project names from `server.data.project.list()`.
- Read running/attention state from `server.data.session.status()`, the permission list, and the
  form list.
- Navigate with `ctx.tabs.open({ server, id }, { focus: true })`.
- Add a panel tab and a button in `session.panel.end`.
- Add a composer pill, titlebar pill, command, or menu item.

### Upstream check (2026-12-03)

Searched open PRs and issues in `anomalyco/opencode`. **No open PR implements the exact
one-click Priority preset.**

The closest upstream work:

| Item | What it does | Status |
| --- | --- | --- |
| [#62153](https://github.com/anomalyco/opencode/pull/62153) | Adds a `sidebar.section` slot so a GUI plugin can render a section in the left sidebar | Open, non-draft, `CONFLICTING`, last updated 2026-11-05. Not present in Desktop 2.4.4. |
| [#65007](https://github.com/anomalyco/opencode/pull/65007) | Quick open projects and sessions with `mod+o`; lists recent projects, then recent sessions | Open, `CONFLICTING`, last updated 2026-11-19 |
| [#65166](https://github.com/anomalyco/opencode/pull/65166) | Drag, auto groups and two-line rows in the navigation experiment | Draft, `CONFLICTING`, last updated 2026-11-20 |
| [#62851](https://github.com/anomalyco/opencode/pull/62851) | Reusable running-sessions list, part of a proposed Side bar mode | Open, `MERGEABLE`, last updated 2026-12-03 |
| [#67271](https://github.com/anomalyco/opencode/pull/67271) | Needs Attention placement option in the Inbox context menu | Open, `CONFLICTING` |
| [#67536](https://github.com/anomalyco/opencode/pull/67536) | Keep sessions with running background scripts under Working in Inbox mode | Open, `CONFLICTING` |

Relevant open issues:

- [#61296](https://github.com/anomalyco/opencode/issues/61296) — allow GUI plugins to replace the
  left session navigation. No PR yet.
- [#60241](https://github.com/anomalyco/opencode/issues/60241) — V2 Side bar with project history
  and running sessions. No Priority list.
- [#55446](https://github.com/anomalyco/opencode/issues/55446) — group sidebar sessions by project.

**Implication:** the exact host preset has not been started. #62153 is the closest enabler: if
revived, this plugin could put the Priority list in the left sidebar instead of the right panel.
Until it merges, Option B is the shippable path.

---

## 3. Options

| # | Option | One click | Persistent view | New host dependency | Effort | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| A | Use the existing **Search sessions** command (`mod+shift+f`) | Keypress | No | None | None | Already lists recent sessions across projects. Search-first, not a browse view. |
| B | **Priority side panel** + button in `session.panel.end` | Yes | Yes | None | Medium | The button sits beside the Overview tab; the panel is a full-height recents list. Fits the plugin's existing side-panel model. |
| C | **Priority composer pill** with a recent-sessions dropdown | Yes | No | None | Low–medium | Visible above every composer, but adds another pill beside the turn/todo pills. Good for a quick switcher, not a browse view. |
| D | Plugin pill/command that runs the host's `sessions.search` | Yes | No | App command id | Very low | Least code. Uses the host's existing cross-project list and keyboard handling. Command ids are not a stable API. |
| E | **Upstream sidebar preset** next to Group and sort | Yes | Yes | Host change | Small in host | Exact Codex placement. A "Priority" button sets `{ groupBy: "none", sortBy: "updated", direction: "desc" }`; a second click could restore the previous view. |
| F | Leave the sidebar on **None / Updated** | — | Yes | None | None | No toggle to project grouping, but zero code and exact behavior while it is set. |
| — | Click the host's Group by menu via DOM/storage | Yes | Yes | Host internals | Low | Rejected: unsupported, fragile across releases, and can desync the host's store. |

### Option B in more detail

**Entry point:** an icon button at `session.panel.end`, with a tooltip and optional keybind. The
Overview panel auto-opens by default, so this button is available without any extra setup. It
opens or focuses a `priority` panel tab.

**Panel content:**

- Flat list of root sessions from every server, newest `time.updated` first.
- Row: session title, project label, relative time, and a status mark.
- Status marks: needs input (warning), running (success/spinner), failed (danger), idle (faint).
- Click a row to open the session in a tab.
- Search field filters by title and project.
- Per-server errors degrade to the remaining servers; no global spinner.

**Data lifecycle:**

- Fetch on panel open and on session events (`session.created`, `session.deleted`,
  `session.renamed`, `session.idle`, `session.viewed`), debounced.
- The list stays useful offline when a server is disconnected; keep the last successful rows.

**Why this fits the plugin:** it reuses the existing side-panel surface and auto-open behavior,
adds no composer clutter, and does not depend on the host's private command ids or settings.

### Option E in more detail

The smallest host change is a button next to the Recent view's sliders icon:

- Click: apply `{ groupBy: "none", sortBy: "updated", direction: "desc" }`.
- Click again: restore the previous `RecentView`.
- Persist the previous view in `navigation.recent-view` or a sibling key.

This gives the exact Codex interaction and benefits every OpenCode user, not only this plugin. It
cannot ship from this repository alone.

---

## 4. Recommendation

**Best overall, if an upstream change is acceptable:** **E**. The missing feature is a host-level
view preset; the plugin cannot put a button in the main sidebar through supported APIs.

**Best inside this plugin:** **B**. It gives a real, persistent Priority view with a one-click
button, uses only supported surfaces, and matches the plugin's existing side-panel architecture.

**Lightest stopgap:** **A** or **D**. If the goal is only faster switching, `mod+shift+f` already
opens a recent-session list across projects; a small pill can make that discoverable without
building a second list.

I would not build **C** first. It is easy, but the composer row is already shared with the turn and
todo pills, and a dropdown is a weaker answer to "I want the view back."

### Suggested first increment

1. Add `src/priority.ts` with pure helpers: merge servers, filter roots/archived, sort by
   `time.updated`, resolve project labels, format relative time, derive status.
2. Add `src/priority-panel.tsx` with the list, search, and status marks.
3. Register the panel, the `session.panel.end` button, and a command in `src/gui.tsx`.
4. Cover the merge/sort/status logic with tests in `test/priority.test.ts`.
5. Verify with `pnpm check` and a manual Desktop run.

### Decision needed

- **B** if the Priority view should live in the plugin's side panel.
- **E** if we should pursue the native sidebar preset instead.
- **A/D** if a keypress or a pill that opens the existing session search is enough.
