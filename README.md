# opencode-session-overview

[![CI](https://github.com/olasundell/opencode-session-overview/actions/workflows/ci.yml/badge.svg)](https://github.com/olasundell/opencode-session-overview/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A Codex-style session overview for OpenCode Desktop, as a native side panel
instead of a composer pill.

<img src="docs/overview.png" alt="Overview panel showing project, timing, context, changes, subagents, and sources" width="420">

## Features

| Section | What it shows |
| --- | --- |
| **Project** | Project name, current branch, and directory |
| **Actions** | Copy the session ID or directory, open a terminal, or start a new session |
| **Progress** | A persistent Now row (tool in flight, **Thinking**, or **Idle**) plus the agent's todo plan, current step, and step counter |
| **Timing** | Session throughput and wait time, with current/last-run and cumulative breakdowns |
| **Context** | Context-window composition, session cost, largest consumers, and this turn's growth |
| **Changes** | Working-tree additions and deletions, with a per-file list |
| **Subagents** | Child sessions with running/done counts and click-through |
| **Sources** | MCP servers, web search, integrations, and references |

The Context header shows session spend in USD. For a root session the figure
includes its subagent sessions, matching the OpenCode CLI.

Progress reads the plan from the agent's last `todowrite` call, the same source
as OpenCode's todo pill. The plan follows todo edits and reverts and is hidden
when the session has none. A **Now** row always sits above the plan: it names
the tool call that is actually in flight, reads **Thinking** between calls while
the model generates, and reads **Idle** once the session settles. The row never
unmounts, so activity changes do not make it flicker.

The server plugin also adds a short request-time instruction asking the model to
write each plan step as the action it is about to take. That guidance is
advisory: the Now row reads real tool calls, not model claims.

The panel is a normal side-panel tab. It opens automatically the first time a
primary session becomes active in a window. If you close it, it stays closed for
that session until the window reloads. You can also open it from the **+** menu
under **Overview**, or run `/overview`. It can be dragged to the bottom pane
like any other panel tab.

### Timing details

A status dot next to Timing is green while the session is running and orange
while waiting for input. **Details** opens the full list, including time waiting
on you and provider retries, plus a **Show all turns** switch.

Timing follows the measurement rules from `opencode-turn-meter`: provider-active
time is `created → streamed`, tool time is the union of tool intervals, and wait
time is turn wall clock minus model request time. Cumulative figures sum the
individual turns, so idle gaps between turns are excluded. The panel reads the
current state every two seconds.

Live permission, form, and retry waits are tracked at plugin level, so closing
and reopening the panel keeps them. Reloading the app loses waits that only
existed as live events; completed turns fall back to persisted messages.

## Requirements

- OpenCode Desktop `>=2.6.1 <3`
- Node.js and pnpm to run checks from source

## Install

### From a release

Download the release and extract it into a stable directory:

```sh
mkdir -p ~/.local/share/opencode/plugins/opencode-session-overview
curl -fL https://github.com/olasundell/opencode-session-overview/releases/download/v0.2.0/opencode-session-overview-0.2.0.tgz \
  | tar -xz --strip-components=1 -C ~/.local/share/opencode/plugins/opencode-session-overview
```

Then register that directory in your global desktop config:

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "file:///Users/you/.local/share/opencode/plugins/opencode-session-overview"
    }
  ]
}
```

Replace `/Users/you` with your home directory; on Linux the path is usually
`/home/you/.local/share/opencode/plugins/opencode-session-overview`. The release
loads the GUI directly from `gui/plugin.toml`; no build step is required at runtime.

OpenCode applies config changes automatically. **Settings > Extensions >
Plugins** lists the plugin once it loads.

### From source

Clone the repository and install dependencies:

```sh
git clone https://github.com/olasundell/opencode-session-overview.git
cd opencode-session-overview
pnpm install
```

Then add the clone's absolute path to your global desktop config:

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "file:///absolute/path/to/opencode-session-overview"
    }
  ]
}
```

OpenCode Desktop reads `opencode.json(c)`; TUI-only entries in `cli.json` do not
load here. OpenCode 2.6.1+ loads the GUI directly from `gui/plugin.toml` and
`gui/*.js`. The first launch asks you to enable the plugin and its `terminal`
capability; changing files in `gui/` asks again.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `autoOpen` | `true` | Open the Overview panel on the first active visit to each primary session in a window |

```jsonc
{
  "plugins": [
    {
      "package": "file:///absolute/path/to/opencode-session-overview",
      "options": {
        "autoOpen": true
      }
    }
  ]
}
```

## Development

```sh
pnpm check   # typecheck, Oxlint, unit tests, and build
pnpm build   # compile the server and stage the loadable plugin package in dist/
pnpm lint    # Oxlint, warnings treated as failures
```

CI runs the same gate, including `pnpm build`, on every push and pull request.

The GUI is experimental. It uses the Psychoscript side-panel, dialog, menu, and
command APIs from OpenCode Desktop 2.6.1+.

## License

MIT © 2026 Ola Sundell
