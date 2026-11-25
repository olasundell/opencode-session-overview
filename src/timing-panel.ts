import type { MountedSession } from "@opencode/plugin/gui"
import { createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { ensureTimingRegistry, getTimingRegistry } from "./timing-runtime.ts"
import type { SessionSummary } from "./turn.ts"

/**
 * Read the routed session's timing from the plugin-level registry on a
 * two-second cadence. `session` is an accessor because the host keeps a panel
 * render mounted while it routes another session through it; reading the
 * accessor inside the memo keeps the snapshot on the session it shows.
 */
export function useTurnTiming(session: () => MountedSession) {
  const [tick, setTick] = createSignal(0)
  const timer = setInterval(() => setTick((value) => value + 1), 2000)
  onCleanup(() => clearInterval(timer))

  return createMemo<SessionSummary | undefined>(() => {
    tick()

    const current = session()

    // Read the store outside the reactive graph: only a session switch and the
    // two-second tick should recompute the timing row, not every event.
    return untrack(() => {
      const store = current.server.data
      const running = store.session.status(current.id) === "running"
      const registry =
        getTimingRegistry(current.server.id) ??
        ensureTimingRegistry(current.server.id)

      return registry.snapshot(
        current.id,
        store.session.message.list(current.id) ?? [],
        Date.now(),
        running,
      )
    })
  })
}
