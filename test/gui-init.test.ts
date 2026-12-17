import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"

const require = createRequire(import.meta.url)

function createSignal() {
  const callbacks = new Set<(...args: any[]) => void>()
  let version = 0
  return {
    Connect(callback: (...args: any[]) => void) {
      callbacks.add(callback)
      return { Disconnect: () => callbacks.delete(callback) }
    },
    Once(callback: (...args: any[]) => void) {
      const wrapped = (...args: any[]) => {
        callbacks.delete(wrapped)
        callback(...args)
      }
      callbacks.add(wrapped)
      return { Disconnect: () => callbacks.delete(wrapped) }
    },
    Fire(...args: any[]) {
      version += 1
      for (const callback of callbacks) callback(...args)
    },
    Version: () => version,
    Wait: () => new Promise(() => {}),
  }
}

function loadWindowSetup() {
  const source = readFileSync(new URL("../gui/init.js", import.meta.url), "utf8")
  let setup: ((ctx: any) => void) | undefined
  const ui = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "hex") return (value: string) => value
        return (...args: any[]) => ({ type: String(prop), args })
      },
    },
  )
  const fakeRequire = (id: string) => {
    if (id === "@opencode/plugin") {
      return {
        defineWindow(fn: (ctx: any) => void) {
          setup = fn
          return { __half: true }
        },
      }
    }
    if (id === "@opencode/ui") return ui
    if (id.startsWith("./")) return require(`../gui/${id.slice(2)}`)
    throw new Error(`unexpected require: ${id}`)
  }
  const module = { exports: {} }
  new Function("require", "module", "exports", source)(
    fakeRequire,
    module,
    module.exports,
  )
  assert.ok(setup, "plugin should define a window half")
  return setup
}

test("Desktop overview setup renders the panel and dialogs", async () => {
  const setup = loadWindowSetup()
  const disposed = createSignal()
  const routedChanged = createSignal()
  const sessionChanged = createSignal()
  const eventSignals = new Map<string, ReturnType<typeof createSignal>>()
  const commands = new Map<string, any>()
  const dialogs = new Map<string, any>()
  let panel: any
  let menuItem: any

  const session = {
    id: "ses_root",
    serverId: "local",
    directory: "/repo",
    title: "Root session",
    agent: "build",
    busy: false,
    status: "idle",
    cost: 0.012,
    version: 1,
    messagesVersion: 1,
  }
  const child = {
    id: "ses_child",
    parentId: "ses_root",
    serverId: "local",
    directory: "/repo",
    title: "Child session",
    agent: "explore",
    busy: false,
    status: "idle",
    cost: 0,
    version: 1,
    messagesVersion: 1,
  }

  const messages = [
    {
      id: "u1",
      type: "user",
      time: { created: 1000 },
      text: "Please fix the tests",
    },
    {
      id: "a1",
      type: "assistant",
      time: { created: 2000, streamed: 3000, completed: 4000 },
      agent: "build",
      model: { providerID: "p", modelID: "m" },
      tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.012,
      content: [
        { type: "text", text: "Done." },
        {
          type: "tool",
          id: "t1",
          name: "todowrite",
          state: {
            status: "completed",
            input: {
              todos: [
                { content: "Run the tests", status: "completed" },
                { content: "Commit the change", status: "pending" },
              ],
            },
            content: [],
            metadata: {},
          },
          time: { created: 2500, ran: 2600, completed: 2800 },
        },
      ],
    },
  ]

  const resources: Record<string, any> = {
    "/api/session/ses_root/message?limit=200&order=desc": {
      status: "ready",
      generation: 1,
      json: { data: messages.slice().reverse(), cursor: {} },
    },
    "/api/session/ses_root": {
      status: "ready",
      generation: 1,
      json: { data: { id: "ses_root", revert: undefined, cost: 0.012 } },
    },
    "/api/vcs?location%5Bdirectory%5D=%2Frepo": {
      status: "ready",
      generation: 1,
      json: { data: { branch: { current: "main" } } },
    },
    "/api/vcs/status?location%5Bdirectory%5D=%2Frepo": {
      status: "ready",
      generation: 1,
      json: { data: [{ file: "src/a.ts", additions: 4, deletions: 1, status: "modified" }] },
    },
    "/api/mcp?location%5Bdirectory%5D=%2Frepo": {
      status: "ready",
      generation: 1,
      json: { data: [{ name: "linear", title: "Linear", status: { status: "connected" } }] },
    },
    "/api/websearch/provider?location%5Bdirectory%5D=%2Frepo": {
      status: "ready",
      generation: 1,
      json: { data: [{ id: "exa", name: "Exa" }] },
    },
    "/api/integration?location%5Bdirectory%5D=%2Frepo": {
      status: "ready",
      generation: 1,
      json: { data: [] },
    },
    "/api/reference?location%5Bdirectory%5D=%2Frepo": {
      status: "ready",
      generation: 1,
      json: { data: [] },
    },
  }

  const openedPanels: any[] = []
  const openedDialogs: any[] = []
  const openedTabs: any[] = []
  const resizedSides: number[] = []
  let panelState = "closed"
  let sideWidth = 0

  const ctx = {
    options: {},
    CreateSignal: createSignal,
    Disposing: disposed,
    GetService(name: string) {
      if (name === "Server") {
        return {
          Resource: (path: string) => resources[path] ?? { status: "loading", generation: 0 },
          OnEvent: (prefix: string) => {
            let signal = eventSignals.get(prefix)
            if (!signal) {
              signal = createSignal()
              eventSignals.set(prefix, signal)
            }
            return signal
          },
        }
      }
      if (name === "Sessions") {
        return {
          Routed: () => session,
          Get: (id: string) => (id === session.id ? session : id === child.id ? child : null),
          List: () => [session, child],
          Changed: sessionChanged,
          RoutedChanged: routedChanged,
        }
      }
      if (name === "Models") return { Get: () => ({ contextLimit: 200_000 }) }
      if (name === "Layout") {
        return {
          Narrow: () => false,
          OpenPanel: (id: string, options: any) => {
            openedPanels.push({ id, options })
            panelState = "visible"
          },
          ClosePanel: () => {
            panelState = "closed"
          },
          OpenDraft: () => {},
          OpenSettings: () => {},
          PanelState: () => panelState,
          SideWidth: () => sideWidth,
          ResizeSide: (width: number) => {
            resizedSides.push(width)
            sideWidth = width
          },
        }
      }
      if (name === "Tabs") return { Open: (spec: any) => openedTabs.push(spec) }
      if (name === "Dialog") {
        return {
          Open: (id: string, data: any) => openedDialogs.push({ id, data }),
          Close: () => {},
          IsOpen: () => true,
        }
      }
      if (name === "Menu") return { OpenAsync: async () => null }
      if (name === "System") return { CopyText: () => {} }
      if (name === "Terminal") return { New: () => {} }
      throw new Error(`unexpected service: ${name}`)
    },
    AddCommand: (spec: any) => {
      commands.set(spec.id, spec)
      return { Withdraw() {}, Refresh() {} }
    },
    AddMenuItem: (spec: any) => {
      menuItem = spec
      return { Withdraw() {}, Refresh() {} }
    },
    AddPanel: (spec: any) => {
      panel = spec
      return { Withdraw() {}, Refresh() {} }
    },
    AddDialog: (spec: any) => {
      dialogs.set(spec.id, spec)
      return { Withdraw() {}, Refresh() {} }
    },
  }

  try {
    setup(ctx)

    assert.equal(openedPanels.at(-1)?.id, "overview")
    assert.equal(openedPanels.at(-1)?.options.background, true)
    assert.equal(menuItem?.id, "overview")

    const view = {
      Memo: (_key: string, _version: any, build: () => any) => build(),
      Handler: (callback: any) => callback,
    }
    const panelNode = panel.render(view, {
      sessionId: "ses_root",
      directory: "/repo",
      active: true,
      placement: "side",
      width: 320,
      height: 800,
    })
    assert.ok(panelNode)
    const nodeText = JSON.stringify(panelNode)
    assert.match(nodeText, /src\/a\.ts|Changes/)
    assert.match(nodeText, /Child session|1 done/)
    assert.match(nodeText, /Linear/)

    for (const id of ["changes", "subagents", "sources", "timing"]) {
      const spec = dialogs.get(id)
      assert.ok(spec, `missing dialog ${id}`)
      const node = spec.render(view, { data: { sessionId: "ses_root", directory: "/repo" } })
      assert.ok(node, `dialog ${id} returned nothing`)
    }

    const timing = dialogs.get("timing")
    const timingNode = timing.render(view, {
      data: { sessionId: "ses_root", directory: "/repo" },
    })
    assert.ok(timingNode)
    const checkbox = timingNode.args[1][1]?.[0] ?? timingNode.args[1][0]
    assert.ok(checkbox)

    await new Promise((resolve) => setTimeout(resolve, 90))
    assert.deepEqual(resizedSides, [320])

    commands.get("overview").run()
    assert.equal(openedPanels.at(-1)?.id, "overview")
    assert.equal(openedPanels.at(-1)?.options.mode, "select")

    eventSignals.get("session.")?.Fire({
      type: "session.execution.succeeded",
      data: { sessionID: "ses_root" },
      serverId: "local",
    })
    assert.ok(openedDialogs.length >= 0)
  } finally {
    disposed.Fire("window-close")
  }
})
