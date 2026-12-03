import type { VcsFileStatus } from "@opencode/client"
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js"

export type ChangesTarget = {
  readonly serverID: string
  readonly directory: string
  readonly connected: boolean
}

type ChangesState = {
  /** The server and directory the files were read for. */
  readonly key: string
  readonly files: readonly VcsFileStatus[]
  readonly loading: boolean
}

export type ChangesLoader = {
  /** The routed directory's files; empty while another directory's files still fill the slot. */
  readonly files: () => readonly VcsFileStatus[]
  /** Whether the routed directory's files are still being read. */
  readonly loading: () => boolean
  /** Reads the routed directory again, keeping its files on screen until the new read settles. */
  readonly refetch: () => void
}

export function changesKey(target: Pick<ChangesTarget, "serverID" | "directory">): string {
  return `${target.serverID}\0${target.directory}`
}

/**
 * Reads the routed session's working-tree status without suspending. A `createResource` here would
 * sit inside the session route's `<Suspense>` and suspend the router's navigation transition, so a
 * slow `vcs.status` would freeze session switching and let the previous session's files overwrite
 * the new one's. This keeps the read imperative: a new directory clears the row at once, a late
 * read for an earlier directory is dropped, and a refetch keeps the current files while it runs.
 */
export function createChangesLoader(input: {
  /** The server and directory the section shows. Reading it tracks the routed session. */
  readonly target: () => ChangesTarget
  /** Reads one directory's working-tree status. A rejection reads as no changes. */
  readonly fetch: (directory: string) => Promise<readonly VcsFileStatus[]>
}): ChangesLoader {
  const [state, setState] = createSignal<ChangesState>({ key: "", files: [], loading: true })
  let request = 0
  let disposed = false

  onCleanup(() => {
    disposed = true
    request += 1
  })

  const targetKey = () => changesKey(input.target())

  const load = () => {
    if (disposed) return

    const target = input.target()
    const key = changesKey(target)
    const current = untrack(state)
    const id = ++request

    // A new directory starts empty rather than showing the previous session's files. A refetch of the
    // directory already shown keeps its files, so the row does not blink while it re-reads.
    setState({
      key,
      files: current.key === key ? current.files : [],
      loading: true,
    })

    let read: Promise<readonly VcsFileStatus[]>
    try {
      read = Promise.resolve(input.fetch(target.directory))
    } catch {
      read = Promise.resolve([])
    }

    void read
      .then(
        (files) => files,
        () => [] as readonly VcsFileStatus[],
      )
      .then((files) => {
        if (disposed || id !== request) return
        // A directory switch that landed after this read started owns the section now.
        if (targetKey() !== key) return
        setState({ key, files, loading: false })
      })
  }

  // Read the mounted directory at once, then again whenever the routed session moves to another
  // server or directory, or reconnects. The read is outside the session route's Suspense, so a slow
  // `vcs.status` never suspends navigation.
  load()
  createEffect(
    on(
      () => [input.target().serverID, input.target().directory, input.target().connected] as const,
      () => load(),
      { defer: true },
    ),
  )

  return {
    files() {
      const current = state()
      return current.key === targetKey() ? current.files : []
    },
    loading() {
      const current = state()
      return current.key !== targetKey() || current.loading
    },
    refetch: load,
  }
}
