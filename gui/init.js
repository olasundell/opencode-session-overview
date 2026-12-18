const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const { summarizeContext } = require("./context.js")
const { nowActivity } = require("./now.js")
const {
  avatarColor,
  basename,
  descendantIDs,
  initials,
  sumChanges,
} = require("./overview.js")
const { createTimingRegistry } = require("./timing.js")
const { sessionTodos, todoProgress } = require("./todos.js")
const {
  formatDuration,
  formatRate,
  formatShortDuration,
  formatTokens,
} = require("./turn.js")

const AUTO_OPEN_SET = new Set()
const OVERVIEW_WIDTH = 320
const STREAM_EVENT_SUFFIXES = [".delta"]

/**
 * @param {number} value
 */
function formatCost(value) {
  if (!Number.isFinite(value) || value <= 0) return "$0.00"
  return value < 0.01 ? `$${value.toFixed(3)}` : `$${value.toFixed(2)}`
}

/**
 * @param {string} status
 */
function mcpStatus(status) {
  if (status === "connected") return "Connected"
  if (status === "pending") return "Starting"
  if (status === "needs_auth") return "Needs auth"
  if (status === "failed") return "Failed"
  return status
}

/**
 * @param {string} status
 */
function mcpTone(status) {
  if (status === "connected") return "success"
  if (status === "pending") return "warning"
  if (status === "needs_auth" || status === "failed") return "danger"
  return undefined
}

/**
 * @param {string | undefined} tone
 * @returns {Color}
 */
function sourceColor(tone) {
  if (tone === "success") return "status-success"
  if (tone === "warning") return "status-warning"
  if (tone === "danger") return "status-danger"
  return "icon-weak"
}

/**
 * @typedef {{
 *   id: string;
 *   name: string;
 *   icon: string;
 *   detail: string | undefined;
 *   tone?: string;
 * }} SourceItem
 * @typedef {{
 *   id: string;
 *   label: string;
 *   detail: string;
 *   tone?: "warning";
 * }} TimingRow
 * @typedef {import("@opencode/client").SessionMessageInfo} SessionMessageInfo
 */
/**
 * @param {any} summary
 * @returns {TimingRow[]}
 */
function timingRows(summary) {
  /** @type {TimingRow[]} */
  const rows = [
    { id: "rate", label: "Throughput", detail: formatRate(summary.rate) },
    { id: "tokens", label: "Tokens", detail: formatTokens(summary.tokens) },
    { id: "model", label: "Model request", detail: formatDuration(summary.modelMs) },
    {
      id: "shell",
      label: `Shell (${summary.shellCount})`,
      detail: formatDuration(summary.shellMs),
    },
    {
      id: "plugins",
      label: `Plugins/MCPs (${summary.pluginCount})`,
      detail: formatDuration(summary.pluginMs),
    },
  ]

  for (const tool of summary.tools.slice(0, 2)) {
    rows.push({
      id: `tool:${tool.name}`,
      label: tool.name,
      detail: `${formatDuration(tool.ms)} · ${tool.count}×`,
    })
  }

  if (summary.humanMs > 0) {
    rows.push({
      id: "human",
      label: `Waiting on you (${summary.humanCount})`,
      detail: formatDuration(summary.humanMs),
      tone: "warning",
    })
  }

  if (summary.retryMs > 0) {
    rows.push({
      id: "retry",
      label: "Provider retry",
      detail: formatDuration(summary.retryMs),
      tone: "warning",
    })
  }

  rows.push({ id: "other", label: "Other", detail: formatDuration(summary.otherMs) })
  rows.push({ id: "wait", label: "Total wait", detail: formatDuration(summary.waitMs) })
  rows.push({ id: "turn", label: "Total time", detail: formatDuration(summary.totalMs) })
  return rows
}

module.exports = plugin.defineWindow((ctx) => {
  const options = {
    autoOpen: ctx.options.autoOpen !== false,
  }

  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Models = ctx.GetService("Models")
  const Layout = ctx.GetService("Layout")
  const Tabs = ctx.GetService("Tabs")
  const Dialog = ctx.GetService("Dialog")
  const Menu = ctx.GetService("Menu")
  const System = ctx.GetService("System")
  const Terminal = ctx.GetService("Terminal")

  const redraw = ctx.CreateSignal()
  const tracked = new Set()
  const autoOpened = new Set(AUTO_OPEN_SET)
  const timingRegistry = createTimingRegistry()
  /** @type {Map<string, Set<(event: any) => void>>} */
  const timingHandlers = new Map()
  const runningSessions = new Set()
  /** @type {Map<string, { Refresh?: () => void; Withdraw?: () => void }>} */
  const dialogHandles = new Map()

  /** @type {any} */
  let panelHandle
  let renderVersion = 0
  let messagesVersion = 0
  let sessionVersion = 0
  let filesVersion = 0
  let sourcesVersion = 0
  let allTurns = false
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let invalidateTimer
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let filesTimer
  /** @type {Set<ReturnType<typeof setTimeout>>} */
  const resizeTimers = new Set()

  function invalidateNow() {
    renderVersion += 1
    redraw.Fire()
    if (panelHandle) panelHandle.Refresh()
    for (const [id, handle] of dialogHandles) {
      if (Dialog.IsOpen(id) && handle.Refresh) handle.Refresh()
    }
  }

  /**
   * @param {number} delay
   */
  function scheduleInvalidate(delay = 50) {
    if (invalidateTimer) return
    invalidateTimer = setTimeout(() => {
      invalidateTimer = undefined
      invalidateNow()
    }, delay)
  }

  function scheduleFilesRefresh() {
    if (filesTimer) clearTimeout(filesTimer)
    filesTimer = setTimeout(() => {
      filesTimer = undefined
      filesVersion += 1
      invalidateNow()
    }, 250)
  }

  // Timing tracking lives at plugin setup, not panel render, so closing the
  // Overview does not lose permission/form or retry waits.
  timingRegistry.attach((type, handler) => {
    let set = timingHandlers.get(type)
    if (!set) {
      set = new Set()
      timingHandlers.set(type, set)
    }
    set.add(handler)
    return () => set?.delete(handler)
  })

  /**
   * @param {string} type
   * @param {any} data
   * @param {number} created
   */
  function dispatchTiming(type, data, created) {
    const handlers = timingHandlers.get(type)
    if (!handlers) return
    for (const handler of handlers) handler({ created, data })
  }

  /**
   * @param {any} event
   */
  function eventCreated(event) {
    return typeof event.created === "number" ? event.created : Date.now()
  }

  /**
   * @param {string} type
   */
  function isStreamEvent(type) {
    return (
      STREAM_EVENT_SUFFIXES.some((suffix) => type.endsWith(suffix)) ||
      type === "session.step.streamed" ||
      type === "session.step.first-token"
    )
  }

  /**
   * @param {any} event
   */
  function handleSessionEvent(event) {
    const created = eventCreated(event)
    dispatchTiming(event.type, event.data, created)

    const sessionID = event.data?.sessionID
    const trackedSession = typeof sessionID === "string" && tracked.has(sessionID)

    if (event.type === "session.execution.started" && typeof sessionID === "string") {
      runningSessions.add(sessionID)
    } else if (
      (event.type === "session.execution.succeeded" ||
        event.type === "session.execution.failed" ||
        event.type === "session.execution.interrupted") &&
      typeof sessionID === "string"
    ) {
      runningSessions.delete(sessionID)
      if (trackedSession) scheduleFilesRefresh()
    } else if (event.type === "session.deleted" && typeof sessionID === "string") {
      runningSessions.delete(sessionID)
    }

    if (trackedSession && !isStreamEvent(event.type)) {
      messagesVersion += 1
      scheduleInvalidate(60)
    }
  }

  Server.OnEvent("session.", { server: "*" }).Connect(handleSessionEvent)

  Server.OnEvent("permission.", { server: "*" }).Connect((event) => {
    dispatchTiming(event.type, event.data, eventCreated(event))
    scheduleInvalidate(30)
  })

  Server.OnEvent("form.", { server: "*" }).Connect((event) => {
    dispatchTiming(event.type, event.data, eventCreated(event))
    scheduleInvalidate(30)
  })

  Server.OnEvent("filesystem.changed", { server: "*" }).Connect(() => {
    scheduleFilesRefresh()
  })

  Server.OnEvent("vcs.", { server: "*" }).Connect(() => {
    filesVersion += 1
    scheduleInvalidate(60)
  })

  for (const prefix of ["mcp.", "websearch.", "integration.", "reference."]) {
    Server.OnEvent(prefix, { server: "*" }).Connect(() => {
      sourcesVersion += 1
      scheduleInvalidate(60)
    })
  }

  Sessions.Changed.Connect(() => {
    sessionVersion += 1
    scheduleInvalidate(30)
  })

  // The timing row reads the routed session on a two-second cadence.
  const timingTimer = setInterval(() => {
    invalidateNow()
  }, 2000)

  // Prune timing state every minute.
  const pruneTimer = setInterval(() => {
    timingRegistry.prune(Date.now())
  }, 60_000)

  ctx.Disposing.Connect(() => {
    clearInterval(timingTimer)
    clearInterval(pruneTimer)
    if (invalidateTimer) clearTimeout(invalidateTimer)
    if (filesTimer) clearTimeout(filesTimer)
    for (const timer of resizeTimers) clearTimeout(timer)
    resizeTimers.clear()
  })

  /**
   * @param {string} sessionID
   */
  function findSession(sessionID) {
    const routed = Sessions.Routed()
    if (routed?.id === sessionID) return routed
    try {
      const direct = Sessions.Get(sessionID)
      if (direct?.id === sessionID) return direct
    } catch {}
    try {
      return Sessions.List({ server: "*" }).find((session) => session.id === sessionID)
    } catch {
      return undefined
    }
  }

  /**
   * @param {string | undefined} serverID
   */
  function listSessions(serverID) {
    try {
      return Sessions.List(serverID ? { server: serverID } : { server: "*" }) ?? []
    } catch {
      return []
    }
  }

  /**
   * @param {string} value
   */
  function locationQuery(value) {
    return `location%5Bdirectory%5D=${encodeURIComponent(value)}`
  }

  /**
   * @param {string} sessionID
   */
  function messagesPath(sessionID) {
    return `/api/session/${encodeURIComponent(sessionID)}/message?limit=200&order=desc`
  }

  /**
   * @param {string} sessionID
   */
  function sessionPath(sessionID) {
    return `/api/session/${encodeURIComponent(sessionID)}`
  }

  /**
   * @param {any} resource
   */
  function resourceData(resource) {
    return resource?.json?.data
  }

  /**
   * @param {any} resource
   * @returns {SessionMessageInfo[]}
   */
  function readMessages(resource) {
    const list = resourceData(resource)
    if (!Array.isArray(list)) return []
    // The API returns newest first; the overview helpers expect oldest first.
    return list.slice().reverse()
  }

  /**
   * @param {string} directory
   */
  function readFilesResource(directory) {
    return Server.Resource(`/api/vcs/status?${locationQuery(directory)}`, filesVersion)
  }

  /**
   * @param {string} directory
   */
  function readBranchResource(directory) {
    return Server.Resource(`/api/vcs?${locationQuery(directory)}`, filesVersion)
  }

  /**
   * @param {string} directory
   */
  function readSources(directory) {
    const query = locationQuery(directory)
    const mcpRes = Server.Resource(`/api/mcp?${query}`, sourcesVersion)
    const webRes = Server.Resource(`/api/websearch/provider?${query}`, sourcesVersion)
    const integrationRes = Server.Resource(`/api/integration?${query}`, sourcesVersion)
    const referenceRes = Server.Resource(`/api/reference?${query}`, sourcesVersion)
    return { mcpRes, webRes, integrationRes, referenceRes }
  }

  /**
   * @param {any} resources
   * @returns {SourceItem[]}
   */
  function sourceList(resources) {
    /** @type {SourceItem[]} */
    const result = []
    const mcpServers = resourceData(resources.mcpRes)
    if (Array.isArray(mcpServers)) {
      for (const server of mcpServers) {
        const status = server?.status?.status
        if (status === "disabled") continue
        result.push({
          id: `mcp:${server.name}`,
          name: server.title ?? server.name,
          icon: "mcp",
          detail: mcpStatus(status),
          tone: mcpTone(status),
        })
      }
    }

    const websearch = resourceData(resources.webRes)
    if (Array.isArray(websearch) && websearch.length > 0) {
      result.push({
        id: "websearch",
        name: "Web search",
        icon: "globe",
        detail:
          websearch.length === 1 ? websearch[0]?.name ?? "1" : `${websearch.length}`,
      })
    }

    const integrations = resourceData(resources.integrationRes)
    if (Array.isArray(integrations)) {
      for (const integration of integrations) {
        if ((integration.connections ?? []).length === 0) continue
        result.push({
          id: `integration:${integration.id}`,
          name: integration.name,
          icon: "extensions",
          detail: "Connected",
          tone: "success",
        })
      }
    }

    const references = resourceData(resources.referenceRes)
    if (Array.isArray(references)) {
      const visible = references.filter((reference) => !reference.hidden)
      if (visible.length > 0) {
        result.push({
          id: "references",
          name: "References",
          icon: "link",
          detail: `${visible.length}`,
        })
      }
    }

    return result
  }

  /**
   * @param {any} session
   * @param {any} info
   * @param {readonly any[]} messages
   */
  function modelContextLimit(session, info, messages) {
    const candidates = []
    if (session?.usageProviderId && session?.usageModelId) {
      candidates.push([session.usageProviderId, session.usageModelId])
    }
    if (session?.providerId && session?.modelId) {
      candidates.push([session.providerId, session.modelId])
    }
    if (info?.model?.providerID && info?.model?.id) {
      candidates.push([info.model.providerID, info.model.id])
    }
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message?.type === "assistant" && message.model) {
        candidates.push([message.model.providerID, message.model.id])
        break
      }
    }

    for (const [providerID, modelID] of candidates) {
      if (!providerID || !modelID) continue
      try {
        const model = Models.Get(providerID, modelID)
        if (model?.contextLimit) return model.contextLimit
      } catch {}
    }
    return undefined
  }

  /**
   * @param {ReadonlyArray<Session>} sessions
   * @param {string} rootID
   * @returns {Session[]}
   */
  function descendantSessions(sessions, rootID) {
    const ids = descendantIDs(sessions, rootID)
    return sessions
      .filter((session) => session.id !== rootID && ids.has(session.id))
      .sort((left, right) => (right.created ?? 0) - (left.created ?? 0))
  }

  /**
   * @param {any} subagent
   */
  function subagentStatus(subagent) {
    if (subagent.busy || subagent.status === "busy") return "running"
    if (subagent.status === "error") return "failed"
    if (subagent.status === "waiting-permission") return "waiting"
    return "idle"
  }

  /**
   * @param {string} sessionID
   * @param {string} directory
   */
  function computePanel(sessionID, directory) {
    tracked.add(sessionID)
    const session = findSession(sessionID)
    const infoRes = Server.Resource(sessionPath(sessionID), sessionVersion)
    const messagesRes = Server.Resource(messagesPath(sessionID), messagesVersion)
    const info = resourceData(infoRes)
    const messages = readMessages(messagesRes)
    const branchRes = readBranchResource(directory)
    const filesRes = readFilesResource(directory)
    const sourceResources = readSources(directory)
    const sessionsList = listSessions(session?.serverId)
    const subagents = descendantSessions(sessionsList, sessionID)
    const running =
      Boolean(session?.busy) ||
      runningSessions.has(sessionID) ||
      session?.status === "busy"
    const revertMessageID = info?.revert?.messageID
    const todos = sessionTodos(messages, revertMessageID)
    const progress = todoProgress(todos)
    const activity = nowActivity(messages, revertMessageID, running)
    const timing = timingRegistry.snapshot(sessionID, messages, Date.now(), running)
    const waitingOnYou =
      session?.status === "waiting-permission" ||
      session?.status === "waiting-question" ||
      (timing?.summary.pendingHumanMs ?? 0) > 0
    const context = summarizeContext({
      messages,
      limit: modelContextLimit(session, info, messages),
      sessionCost:
        typeof session?.cost === "number"
          ? session.cost
          : typeof info?.cost === "number"
            ? info.cost
            : 0,
      revertMessageID,
    })
    const branch = resourceData(branchRes)?.branch?.current
    const filesData = resourceData(filesRes)
    const files = Array.isArray(filesData) ? filesData : []
    const loadingChanges = filesRes?.status === "loading"
    const descendantSessionsList = subagents
    const runningSubagents = descendantSessionsList.filter(
      (item) => subagentStatus(item) === "running",
    ).length
    const doneSubagents = descendantSessionsList.filter(
      (item) => subagentStatus(item) !== "running",
    ).length

    return {
      sessionId: sessionID,
      session,
      info,
      infoRes,
      messagesRes,
      messages,
      directory,
      branch,
      filesRes,
      files,
      loadingChanges,
      sourceResources,
      sources: sourceList(sourceResources),
      subagents: descendantSessionsList,
      subagentSummary:
        descendantSessionsList.length === 0
          ? "None"
          : runningSubagents > 0
            ? `${runningSubagents} running · ${doneSubagents} done`
            : `${doneSubagents} done`,
      runningSubagents,
      doneSubagents,
      todos,
      progress,
      activity,
      timing,
      waitingOnYou,
      context,
      totals: sumChanges(files),
      projectName: basename(directory),
    }
  }

  /**
   * @param {any} data
   */
  function panelMemoVersion(data) {
    return [
      renderVersion,
      data.infoRes?.generation ?? 0,
      data.messagesRes?.generation ?? 0,
      data.filesRes?.generation ?? 0,
      data.sourceResources.mcpRes?.generation ?? 0,
      data.sourceResources.webRes?.generation ?? 0,
      data.sourceResources.integrationRes?.generation ?? 0,
      data.sourceResources.referenceRes?.generation ?? 0,
    ].join(":")
  }

  // --------------------------------------------------------------------------
  // UI builders

  /**
   * @param {string} title
   * @param {any[]} children
   * @param {{ action?: any; indicator?: any }} [options]
   */
  function section(title, children, options = {}) {
    const headerChildren = []
    if (options.indicator) headerChildren.push(options.indicator)
    headerChildren.push(
      ui.text(title, { size: 12, weight: 530, color: "text-muted" }),
    )
    const header = ui.row(
      { justify: "between", align: "center", gap: 8 },
      [
        ui.row({ align: "center", gap: 6 }, headerChildren),
        options.action ?? ui.spacer(),
      ],
    )
    return ui.col({ gap: 0 }, [
      ui.divider({ color: "border-weak" }),
      ui.col({ gap: 4, pt: 8 }, [header, ...children]),
    ])
  }

  /**
   * @param {string} label
   * @param {() => void} onPress
   */
  function linkText(label, onPress) {
    return ui.box({ cursor: "pointer", onPress }, [
      ui.text(label, { size: 11, color: "text-interactive", noWrap: true }),
    ])
  }

  /**
   * @param {Color} color
   * @param {boolean} hollow
   * @param {number} size
   */
  function dot(color, hollow, size = 6) {
    return ui.box({
      w: size,
      h: size,
      radius: size,
      shrink: true,
      fill: hollow ? "bg-base" : color,
      border: hollow ? color : undefined,
      borderWidth: hollow ? 1.5 : undefined,
    })
  }

  /**
   * @param {any} todo
   */
  function todoRow(todo) {
    const accent =
      todo.status === "completed"
        ? "status-success"
        : todo.status === "in_progress"
          ? "status-warning"
          : "text-faint"
    const hollow = todo.status === "pending" || todo.status === "cancelled"
    const color =
      todo.status === "in_progress"
        ? "text-base"
        : todo.status === "completed"
          ? "text-muted"
          : "text-faint"
    return ui.row({ align: "start", gap: 8, key: todo.content }, [
      ui.box({ w: 9, align: "center", pt: 4 }, [
        dot(accent, hollow, todo.status === "in_progress" ? 8 : 6),
      ]),
      ui.rich([{ text: todo.content, strike: todo.status === "cancelled" ? true : undefined }], {
        size: 12,
        grow: 1,
        wrap: true,
        lineHeight: 16.2,
        color,
        weight: todo.status === "in_progress" ? 530 : undefined,
      }),
    ])
  }

  /**
   * @param {string} label
   * @param {string} value
   * @param {boolean} dim
   */
  function timingCell(label, value, dim = false) {
    return ui.row({ align: "center", justify: "between", gap: 4, opacity: dim ? 0.65 : 1 }, [
      ui.text(label, { size: 11, color: "text-faint", noWrap: true, lineHeight: 13.2 }),
      ui.text(value, { size: 11, color: "text-muted", noWrap: true, tabular: true, lineHeight: 13.2 }),
    ])
  }

  /**
   * @param {string} label
   * @param {string} currentValue
   * @param {string} totalValue
   */
  function timingColumn(label, currentValue, totalValue) {
    return ui.col({ gap: 1 }, [
      timingCell(label, currentValue),
      timingCell(label, totalValue, true),
    ])
  }

  /**
   * @param {any} snapshot
   */
  function timingBreakdown(snapshot) {
    const current = snapshot.turns[snapshot.turns.length - 1] ?? snapshot.summary
    const total = snapshot.summary
    return ui.row({ gap: 10, align: "start", help: "Current run above cumulative" }, [
      timingColumn("Model", formatDuration(current.modelMs), formatDuration(total.modelMs)),
      timingColumn("Shell", formatDuration(current.shellMs), formatDuration(total.shellMs)),
      timingColumn("Tools", formatDuration(current.pluginMs), formatDuration(total.pluginMs)),
      timingColumn("Other", formatDuration(current.otherMs), formatDuration(total.otherMs)),
    ])
  }

  /**
   * @param {any} summary
   */
  function timingLine(summary) {
    return ui.row({ gap: 4, align: "center" }, [
      timingCell("Model", formatDuration(summary.modelMs)),
      ui.text("·", { size: 11, color: "text-faint" }),
      timingCell("Shell", formatDuration(summary.shellMs)),
      ui.text("·", { size: 11, color: "text-faint" }),
      timingCell("Tools", formatDuration(summary.pluginMs)),
      ui.text("·", { size: 11, color: "text-faint" }),
      timingCell("Other", formatDuration(summary.otherMs)),
    ])
  }

  /**
   * @param {any} source
   */
  function sourceRow(source) {
    return ui.row({ align: "center", gap: 8, py: 1.5 }, [
      ui.icon(source.icon, { size: 14, color: sourceColor(source.tone) }),
      ui.text(source.name, { size: 13, grow: 1, truncate: true }),
      ...(source.detail
        ? [ui.text(source.detail, { size: 11, color: "text-faint", noWrap: true })]
        : []),
    ])
  }

  /**
   * @param {any} session
   */
  function avatarNode(session) {
    return ui.box(
      {
        w: 20,
        h: 20,
        radius: 10,
        center: true,
        fill: ui.hex(avatarColor(session.id)),
      },
      [
        ui.text(initials(session.agent ?? session.title ?? session.id), {
          size: 10,
          weight: 530,
          color: ui.hex("#ffffff"),
        }),
      ],
    )
  }

  /**
   * @param {any} summary
   */
  function contextSegments(summary) {
    const composition = summary.composition
    /** @type {{ id: string; label: string; value: number; color: Color }[]} */
    const segments = [
      { id: "system", label: "System", value: composition.system, color: "text-faint" },
      { id: "tools", label: "Tools/overhead", value: composition.overhead, color: "status-warning" },
      { id: "chat", label: "Chat", value: composition.conversation, color: "status-success" },
      { id: "results", label: "Results", value: composition.results, color: "text-interactive" },
    ]
    if (composition.summary > 0) {
      segments.push({ id: "summary", label: "Summary", value: composition.summary, color: "text-muted" })
    }
    return segments
  }

  /**
   * @param {string} sessionID
   * @param {string} directory
   * @param {string} anchorKey
   */
  async function openActions(sessionID, directory, anchorKey) {
    const session = findSession(sessionID)
    const picked = await Menu.OpenAsync({
      anchorKey,
      label: "Overview actions",
      items: [
        { id: "copy-session-id", title: "Copy session ID", icon: "copy" },
        { id: "copy-directory", title: "Copy directory", icon: "folder" },
        { id: "open-terminal", title: "Open terminal", icon: "terminal" },
        { id: "new-session", title: "New session", icon: "new-session" },
        { kind: "separator" },
        { id: "refresh", title: "Refresh", icon: "refresh" },
        { id: "settings", title: "Settings", icon: "settings-gear" },
        { kind: "separator" },
        { id: "close", title: "Close panel", icon: "close" },
      ],
    })

    if (picked === "copy-session-id") System.CopyText(sessionID)
    else if (picked === "copy-directory") System.CopyText(directory)
    else if (picked === "open-terminal") Terminal.New(sessionID)
    else if (picked === "new-session") {
      Layout.OpenDraft({
        serverKey: session?.serverId,
        directory,
        prompt: "",
      })
    } else if (picked === "refresh") {
      messagesVersion += 1
      sessionVersion += 1
      filesVersion += 1
      sourcesVersion += 1
      invalidateNow()
    } else if (picked === "settings") Layout.OpenSettings()
    else if (picked === "close") {
      Layout.ClosePanel("overview", { sessionId: sessionID })
    }
  }

  /**
   * @param {string} sessionID
   */
  function openSubagent(sessionID) {
    const session = findSession(sessionID)
    Tabs.Open({
      server: session?.serverId,
      sessionId: sessionID,
      focus: true,
    })
  }

  // --------------------------------------------------------------------------
  // Panel render

  /**
   * @param {ReturnType<typeof computePanel>} data
   * @param {string} anchorKey
   */
  function buildPanel(data, anchorKey) {
    const {
      sessionId,
      directory,
      branch,
      loadingChanges,
      totals,
      sources,
      subagents,
      subagentSummary,
      todos,
      progress,
      activity,
      timing,
      waitingOnYou,
      context,
      projectName,
    } = data

    const activityDetail =
      activity.detail === undefined
        ? undefined
        : activity.file
          ? basename(activity.detail)
          : activity.detail

    const nowDotColor = activity.state === "idle" ? "text-faint" : "status-warning"
    const timingTone = timing?.summary.running && !waitingOnYou ? "status-success" : "status-warning"

    const header = ui.row({ align: "start", justify: "between", gap: 8 }, [
      ui.col({ grow: 1, minW: 0, gap: 0 }, [
        ui.text(projectName, { size: 14, weight: 530, truncate: true }),
        ui.text([branch, basename(directory)].filter(Boolean).join(" · "), {
          size: 11,
          color: "text-faint",
          truncate: true,
        }),
      ]),
      ui.iconButton({
        key: anchorKey,
        icon: "outline-dots",
        label: "Overview actions",
        size: "small",
        variant: "ghost",
        onPress: () => {
          void openActions(sessionId, directory, anchorKey).catch((error) => {
            console.error("[session-overview] actions failed", error)
          })
        },
      }),
    ])

    const progressHeaderAction =
      todos.length > 0
        ? ui.text(`Step ${progress.step} of ${progress.total}`, {
            size: 11,
            color: "text-faint",
            noWrap: true,
          })
        : undefined

    /** @type {UiRichItem[]} */
    const activityItems = [activity.verb]
    if (activityDetail && activityDetail !== activity.verb) {
      activityItems.push({ text: ` ${activityDetail}`, color: "text-muted" })
    }
    const nowChildren = [
      dot(nowDotColor, false, 6),
      ui.text("Now", { size: 11, color: "text-faint", noWrap: true }),
      ui.rich(activityItems, {
        size: 12,
        grow: 1,
        truncate: true,
        help: activity.title,
      }),
    ]

    const progressSection = section(
      "Progress",
      [
        ui.row({ align: "center", gap: 8 }, nowChildren),
        ...(todos.length > 0
          ? [ui.col({ gap: 6 }, todos.map((todo) => todoRow(todo)))]
          : []),
      ],
      { action: progressHeaderAction },
    )

    const timingSection = section(
      "Timing",
      timing
        ? [
            ui.row(
              {
                align: "center",
                gap: 8,
                py: 4,
                cursor: "pointer",
                onPress: () => openTimingDialog(data),
              },
              [
                ui.icon("waveform", { size: 14, color: "icon-weak" }),
                ui.text(formatRate(timing.summary.rate), {
                  size: 13,
                  grow: 1,
                  noWrap: true,
                }),
                ui.text(`${formatShortDuration(timing.summary.waitMs)} wait`, {
                  size: 13,
                  color: waitingOnYou ? "status-warning" : "text-faint",
                  noWrap: true,
                }),
              ],
            ),
            timingBreakdown(timing),
            ui.text(
              `${timing.summary.running ? "Running" : "Session"} · ${formatTokens(timing.summary.tokens)} tokens`,
              { size: 11, color: "text-faint" },
            ),
          ]
        : [ui.text("No turns yet", { size: 12, color: "text-faint" })],
      {
        indicator: timing ? dot(timingTone, false, 6) : undefined,
        action: timing
          ? linkText("Details", () => openTimingDialog(data))
          : undefined,
      },
    )

    const sessionCost = context?.sessionCost ?? 0
    const contextAction = context
      ? `${formatTokens(context.total)}${
          context.limit ? ` / ${formatTokens(context.limit)}` : ""
        }${sessionCost > 0 ? ` · ${formatCost(sessionCost)}` : ""}`
      : undefined

    const contextChildren = []
    if (!context) {
      contextChildren.push(ui.text("No usage yet", { size: 12, color: "text-faint" }))
    } else {
      const denominator = Math.max(context.limit ?? context.total, context.total, 1)
      const segments = contextSegments(context)
      const bar = ui.row(
        {
          h: 6,
          w: "full",
          radius: 3,
          clip: 3,
          fill: "surface-3",
        },
        segments.map((segment) =>
          ui.box({
            w: `${Math.max(0, Math.min(100, (segment.value / denominator) * 100))}%`,
            h: "full",
            fill: segment.color,
            shrink: false,
          }),
        ),
      )
      /**
       * @param {{ id: string; label: string; value: number; color: Color }} segment
       */
      const legendItem = (segment) =>
        ui.box({ grow: 1, minW: 0 }, [
          ui.row({ align: "center", gap: 6 }, [
            dot(segment.color, false, 6),
            ui.text(segment.label, { size: 11, color: "text-faint", grow: 1, truncate: true }),
            ui.text(formatTokens(segment.value), {
              size: 11,
              color: "text-muted",
              noWrap: true,
              tabular: true,
            }),
          ]),
        ])
      const legendRows = []
      for (let index = 0; index < segments.length; index += 2) {
        const left = segments[index]
        const right = segments[index + 1]
        legendRows.push(
          ui.row({ gap: 12 }, [
            legendItem(left),
            right ? legendItem(right) : ui.box({ grow: 1 }),
          ]),
        )
      }
      const legend = ui.col({ gap: 0 }, legendRows)

      contextChildren.push(bar, legend)

      const jumpParts = []
      if (context.turnGrowth !== undefined) {
        jumpParts.push(
          `${context.turnGrowth >= 0 ? "+" : "-"}${formatTokens(Math.abs(context.turnGrowth))} this turn`,
        )
      }
      if (context.turnResultTokens > 0) {
        jumpParts.push(`${formatTokens(context.turnResultTokens)} results`)
      }
      if (context.turnCost > 0) jumpParts.push(formatCost(context.turnCost))
      if (jumpParts.length > 0) {
        contextChildren.push(
          ui.text(jumpParts.join(" · "), {
            size: 11,
            color: "text-faint",
            truncate: true,
          }),
        )
      }

      if (context.consumers.length > 0) {
        /**
         * @param {{ label: string; detail: string | undefined }} consumer
         */
        const consumerText = (consumer) =>
          consumer.detail ? `${consumer.label} · ${consumer.detail}` : consumer.label
        const top = context.consumers.slice(0, 3)
        const topTitle = context.consumers
          .map((consumer) => `${consumerText(consumer)} ${formatTokens(consumer.tokens)}`)
          .join(" · ")
        /** @type {any[]} */
        const topItems = ["Top "]
        top.forEach((consumer, index) => {
          if (index > 0) topItems.push(" · ")
          topItems.push({ text: consumerText(consumer), color: "text-muted" })
          topItems.push({ text: ` ${formatTokens(consumer.tokens)}`, color: "text-muted" })
        })
        contextChildren.push(
          ui.rich(topItems, {
            size: 11,
            color: "text-faint",
            truncate: true,
            help: topTitle,
          }),
        )
      }
    }

    const contextSection = section("Context", [ui.col({ gap: 2 }, contextChildren)], {
      action: contextAction
        ? ui.text(contextAction, { size: 11, color: "text-faint", noWrap: true })
        : undefined,
    })

    const changesSection = section("Changes", [
      ui.row(
        {
          align: "center",
          gap: 8,
          py: 3,
          cursor: "pointer",
          onPress: () => openChangesDialog(data),
        },
        [
          ui.icon("branch", { size: 14, color: "icon-weak" }),
          ui.text("Changes", { size: 13, grow: 1 }),
          ...(loadingChanges
            ? [ui.loader({ size: 14 })]
            : [
                ui.text(`+${totals.additions}`, { size: 13, color: "status-success", noWrap: true }),
                ui.text(`-${totals.deletions}`, { size: 13, color: "status-danger", noWrap: true }),
              ]),
        ],
      ),
      ui.text(
        loadingChanges
          ? "Loading changes…"
          : totals.files === 0
            ? "No working-tree changes"
            : `${totals.files} changed file${totals.files === 1 ? "" : "s"}`,
        { size: 11, color: "text-faint" },
      ),
    ])

    const subagentsSection = section(
      "Subagents",
      [
        subagents.length === 0
          ? ui.text("None", { size: 12, color: "text-faint" })
          : ui.row({ align: "center", gap: 8 }, [
              ui.row(
                { align: "center", gap: 4 },
                subagents.slice(0, 5).map((subagent) =>
                  ui.box(
                    {
                      key: subagent.id,
                      cursor: "pointer",
                      help: subagent.title ?? subagent.agent ?? subagent.id,
                      onPress: () => openSubagent(subagent.id),
                    },
                    [avatarNode(subagent)],
                  ),
                ),
              ),
              ui.text(subagentSummary, { size: 12, color: "text-muted" }),
            ]),
      ],
      {
        action:
          subagents.length > 0
            ? linkText("View all", () => openSubagentsDialog(data))
            : undefined,
      },
    )

    const sourcesSection = section(
      "Sources",
      [
        sources.length === 0
          ? ui.text("No sources configured", { size: 12, color: "text-faint" })
          : ui.col({ gap: 4 }, sources.slice(0, 3).map((source) => sourceRow(source))),
        ...(sources.length > 0
          ? [
              ui.row(
                {
                  align: "center",
                  gap: 8,
                  py: 3,
                  cursor: "pointer",
                  onPress: () => openSourcesDialog(data),
                },
                [
                  ui.icon("link", { size: 14, color: "text-interactive" }),
                  ui.text("View all", { size: 12, color: "text-interactive" }),
                ],
              ),
            ]
          : []),
      ],
      {
        action: ui.iconButton({
          icon: "plus",
          label: "Add source",
          size: "small",
          variant: "ghost",
          onPress: () => Layout.OpenSettings(),
        }),
      },
    )

    return ui.col(
      {
        w: "full",
        h: "full",
        gap: 8,
        px: 12,
        py: 10,
        scrollY: true,
        fill: "bg-base",
      },
      [header, progressSection, timingSection, contextSection, changesSection, subagentsSection, sourcesSection],
    )
  }

  // --------------------------------------------------------------------------
  // Dialogs

  function closeDialog() {
    Dialog.Close()
  }

  function closeButton() {
    return ui.button({
      text: "Close",
      variant: "contrast",
      onPress: () => closeDialog(),
    })
  }

  /**
   * @param {any} data
   */
  function dialogSession(data) {
    const sessionID = String(data?.sessionId ?? Sessions.Routed()?.id ?? "")
    if (!sessionID) return undefined
    const session = findSession(sessionID)
    const directory = String(data?.directory ?? session?.directory ?? "")
    return { sessionID, directory, session }
  }

  /**
   * @param {any} data
   */
  function openChangesDialog(data) {
    Dialog.Open("changes", { sessionId: data.sessionId, directory: data.directory })
  }

  /**
   * @param {any} data
   */
  function openSubagentsDialog(data) {
    Dialog.Open("subagents", { sessionId: data.sessionId, directory: data.directory })
  }

  /**
   * @param {any} data
   */
  function openSourcesDialog(data) {
    Dialog.Open("sources", { sessionId: data.sessionId, directory: data.directory })
  }

  /**
   * @param {any} data
   */
  function openTimingDialog(data) {
    Dialog.Open("timing", { sessionId: data.sessionId, directory: data.directory })
  }

  /**
   * @param {DialogSpec<any>} spec
   */
  function addDialog(spec) {
    const handle = ctx.AddDialog(spec)
    dialogHandles.set(spec.id, handle)
    return handle
  }

  /**
   * @param {any} dialogData
   */
  function changesDialogData(dialogData) {
    const target = dialogSession(dialogData)
    if (!target) return undefined
    tracked.add(target.sessionID)
    const filesRes = readFilesResource(target.directory)
    const list = resourceData(filesRes)
    return {
      ...target,
      filesRes,
      files: Array.isArray(list) ? list : [],
      loading: filesRes?.status === "loading",
    }
  }

  /**
   * @param {any} dialogData
   */
  function sourcesDialogData(dialogData) {
    const target = dialogSession(dialogData)
    if (!target) return undefined
    tracked.add(target.sessionID)
    const resources = readSources(target.directory)
    return { ...target, resources, sources: sourceList(resources) }
  }

  /**
   * @param {any} dialogData
   */
  function subagentsDialogData(dialogData) {
    const target = dialogSession(dialogData)
    if (!target) return undefined
    const session = target.session ?? findSession(target.sessionID)
    const sessions = listSessions(session?.serverId)
    return {
      ...target,
      session,
      subagents: descendantSessions(sessions, target.sessionID),
    }
  }

  /**
   * @param {any} dialogData
   */
  function timingDialogData(dialogData) {
    const target = dialogSession(dialogData)
    if (!target) return undefined
    tracked.add(target.sessionID)
    const infoRes = Server.Resource(sessionPath(target.sessionID), sessionVersion)
    const messagesRes = Server.Resource(messagesPath(target.sessionID), messagesVersion)
    const info = resourceData(infoRes)
    const messages = readMessages(messagesRes)
    const session = target.session ?? findSession(target.sessionID)
    const running =
      Boolean(session?.busy) ||
      runningSessions.has(target.sessionID) ||
      session?.status === "busy"
    return {
      ...target,
      info,
      infoRes,
      messagesRes,
      messages,
      running,
      timing: timingRegistry.snapshot(target.sessionID, messages, Date.now(), running),
    }
  }

  addDialog({
    id: "changes",
    title: "Changes",
    size: "normal",
    render: (view, props) => {
      const data = changesDialogData(props.data)
      if (!data) return null
      const version = `changes:${renderVersion}:${data.filesRes?.generation ?? 0}`
      return view.Memo("changes-dialog", version, () => {
        const body = []
        if (data.loading) {
          body.push(ui.text("Loading changes…", { size: 12, color: "text-faint" }))
        } else if (data.files.length === 0) {
          body.push(ui.text("No working-tree changes.", { size: 12, color: "text-faint" }))
        } else {
          body.push(
            ui.text(`${data.files.length} changed files`, {
              size: 12,
              color: "text-faint",
            }),
            ui.col(
              { gap: 4 },
              data.files.map((file) =>
                ui.row({ key: file.file, align: "center", gap: 8 }, [
                  ui.text(file.file, { size: 12, grow: 1, truncate: true, help: file.file }),
                  ui.text(`+${file.additions}`, { size: 12, color: "status-success", noWrap: true }),
                  ui.text(`-${file.deletions}`, { size: 12, color: "status-danger", noWrap: true }),
                ]),
              ),
            ),
          )
        }
        return ui.col({ gap: 12 }, [
          ui.col({ gap: 8 }, body),
          ui.row({ justify: "end" }, [closeButton()]),
        ])
      })
    },
  })

  addDialog({
    id: "subagents",
    title: "Subagents",
    size: "normal",
    render: (view, props) => {
      const data = subagentsDialogData(props.data)
      if (!data) return null
      const version = `subagents:${renderVersion}:${data.subagents.length}`
      return view.Memo("subagents-dialog", version, () => {
        const rows =
          data.subagents.length === 0
            ? [ui.text("No subagents.", { size: 12, color: "text-faint" })]
            : data.subagents.map((subagent) =>
                ui.row(
                  {
                    key: subagent.id,
                    align: "center",
                    gap: 8,
                    py: 2,
                    cursor: "pointer",
                    onPress: () => {
                      openSubagent(subagent.id)
                      Dialog.Close()
                    },
                  },
                  [
                    avatarNode(subagent),
                    ui.text(subagent.title ?? subagent.agent ?? subagent.id, {
                      size: 12,
                      grow: 1,
                      truncate: true,
                    }),
                    ui.text(subagentStatus(subagent), {
                      size: 11,
                      color: "text-faint",
                      noWrap: true,
                    }),
                  ],
                ),
              )
        return ui.col({ gap: 12 }, [
          ui.text(`${data.subagents.length} sessions`, { size: 12, color: "text-faint" }),
          ui.col({ gap: 4 }, rows),
          ui.row({ justify: "end" }, [closeButton()]),
        ])
      })
    },
  })

  addDialog({
    id: "sources",
    title: "Sources",
    size: "normal",
    render: (view, props) => {
      const data = sourcesDialogData(props.data)
      if (!data) return null
      const version = [
        "sources",
        renderVersion,
        data.resources.mcpRes?.generation ?? 0,
        data.resources.webRes?.generation ?? 0,
        data.resources.integrationRes?.generation ?? 0,
        data.resources.referenceRes?.generation ?? 0,
      ].join(":")
      return view.Memo("sources-dialog", version, () => {
        const body =
          data.sources.length === 0
            ? [ui.text("No sources configured.", { size: 12, color: "text-faint" })]
            : [ui.col({ gap: 4 }, data.sources.map((source) => sourceRow(source)))]
        return ui.col({ gap: 12 }, [
          ui.text(`${data.sources.length} configured`, { size: 12, color: "text-faint" }),
          ...body,
          ui.row({ justify: "end" }, [closeButton()]),
        ])
      })
    },
  })

  addDialog({
    id: "timing",
    title: "Timing",
    size: "normal",
    render: (view, props) => {
      const data = timingDialogData(props.data)
      if (!data) return null
      const version = [
        "timing",
        renderVersion,
        allTurns ? "all" : "summary",
        data.infoRes?.generation ?? 0,
        data.messagesRes?.generation ?? 0,
      ].join(":")
      return view.Memo("timing-dialog", version, () => {
        const snapshot = data.timing
        if (!snapshot) {
          return ui.col({ gap: 12 }, [
            ui.text("No turns yet", { size: 12, color: "text-faint" }),
            ui.row({ justify: "end" }, [closeButton()]),
          ])
        }

        const content = []
        content.push(
          ui.checkbox({
            text: "Show all turns",
            description: "List every turn separately.",
            checked: allTurns,
            onChange: view.Handler((event) => {
              allTurns = Boolean(event.checked)
              invalidateNow()
            }),
          }),
        )

        if (!allTurns) {
          content.push(
            ui.col(
              { gap: 2 },
              timingRows(snapshot.summary).map((row) =>
                ui.row({ key: row.id, align: "center", gap: 8 }, [
                  ui.text(row.label, { size: 12, grow: 1 }),
                  ui.text(row.detail, {
                    size: 12,
                    color: row.tone === "warning" ? "status-warning" : undefined,
                    noWrap: true,
                    tabular: true,
                  }),
                ]),
              ),
            ),
          )
        } else {
          content.push(
            ui.col(
              { gap: 8 },
              snapshot.turns.map((turn, index) =>
                ui.col({ key: `${index}`, gap: 2, pt: 6 }, [
                  ui.row({ align: "center", gap: 8 }, [
                    ui.text(`Turn ${index + 1}`, { size: 12, weight: 530, grow: 1 }),
                    ui.text(formatRate(turn.rate), { size: 11, noWrap: true }),
                    ui.text(`${formatShortDuration(turn.waitMs)} wait`, {
                      size: 11,
                      color: "text-faint",
                      noWrap: true,
                    }),
                  ]),
                  timingLine(turn),
                ]),
              ),
            ),
          )
        }

        return ui.col({ gap: 12 }, [
          ui.text(allTurns ? "All turns" : "Session total", {
            size: 12,
            color: "text-faint",
          }),
          ui.col({ gap: 8 }, content),
          ui.row({ justify: "end" }, [closeButton()]),
        ])
      })
    },
  })

  // --------------------------------------------------------------------------
  // Plugin contributions

  panelHandle = ctx.AddPanel({
    id: "overview",
    title: "Overview",
    icon: "window-analytics",
    width: 320,
    fallback: true,
    mobile: {
      title: "Overview",
      order: 40,
      kind: "menu",
      icon: "window-analytics",
    },
    render: (view, props) => {
      const data = computePanel(props.sessionId, props.directory)
      const anchorKey = `overview-actions-${props.sessionId}`
      return view.Memo(
        `overview:${props.sessionId}`,
        panelMemoVersion(data),
        () => buildPanel(data, anchorKey),
      )
    },
  })

  ctx.AddCommand({
    id: "overview",
    title: "Show session overview",
    slash: { name: "overview" },
    enabled: () => {
      redraw.Version()
      return Boolean(Sessions.Routed())
    },
    run: () => {
      const session = Sessions.Routed()
      if (!session) return
      openOverview(session.id, { mode: "select" })
    },
  })

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "overview",
    title: "Overview",
    icon: "window-analytics",
    opened: (sessionId) => Layout.PanelState("overview", sessionId) !== "closed",
    run: (sessionId) => {
      const id = sessionId ?? Sessions.Routed()?.id
      if (!id) return
      openOverview(id, { mode: "select" })
    },
  })

  /**
   * @param {string} sessionId
   * @param {number} [attempt]
   */
  function requestOverviewWidth(sessionId, attempt = 0) {
    const timer = setTimeout(() => {
      resizeTimers.delete(timer)
      if (Sessions.Routed()?.id !== sessionId) return
      if (Layout.PanelState("overview", sessionId) === "closed") return
      const current = Layout.SideWidth()
      if (typeof current === "number" && current > 0 && Math.abs(current - OVERVIEW_WIDTH) <= 4) return
      Layout.ResizeSide(OVERVIEW_WIDTH)
      if (attempt < 3) requestOverviewWidth(sessionId, attempt + 1)
    }, attempt === 0 ? 50 : 120)
    resizeTimers.add(timer)
  }

  /**
   * @param {string} sessionId
   * @param {Partial<OpenPanelOptions>} [openOptions]
   */
  function openOverview(sessionId, openOptions = {}) {
    const state = Layout.PanelState("overview", sessionId)
    const needsWidth = state === "closed" || state === "listed"
    Layout.OpenPanel("overview", { sessionId, ...openOptions })
    if (needsWidth) requestOverviewWidth(sessionId)
  }

  /**
   * @param {any} session
   */
  function maybeAutoOpen(session) {
    if (!options.autoOpen || !session) return
    if (session.parentId) return
    if (Layout.Narrow()) return
    const key = `${session.serverId ?? ""}:${session.id}`
    if (autoOpened.has(key)) return
    autoOpened.add(key)
    try {
      openOverview(session.id, {
        background: true,
        mode: "select",
      })
    } catch {
      autoOpened.delete(key)
    }
  }

  Sessions.RoutedChanged.Connect((session) => {
    maybeAutoOpen(session)
  })
  maybeAutoOpen(Sessions.Routed())
})
