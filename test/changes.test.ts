import assert from "node:assert/strict"
import test from "node:test"
import type { VcsFileStatus } from "@opencode/client"
import { createRoot, createSignal } from "solid-js"
import { createChangesLoader, type ChangesTarget } from "../src/changes.ts"

const status = (file: string, additions = 1, deletions = 0) =>
  ({ file, additions, deletions, status: "modified" }) as unknown as VcsFileStatus

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function harness() {
  const reads: Array<{
    directory: string
    d: ReturnType<typeof deferred<readonly VcsFileStatus[]>>
  }> = []
  let setTarget!: (target: ChangesTarget) => void
  let loader!: ReturnType<typeof createChangesLoader>

  const dispose = createRoot((dispose) => {
    const [target, set] = createSignal<ChangesTarget>({
      serverID: "srv",
      directory: "/astrid",
      connected: true,
    })
    setTarget = set
    loader = createChangesLoader({
      target,
      fetch: (directory) => {
        const d = deferred<readonly VcsFileStatus[]>()
        reads.push({ directory, d })
        return d.promise
      },
    })
    return dispose
  })

  return { reads, setTarget, loader, dispose }
}

test("a directory switch clears the previous files at once and reads the new directory", async () => {
  const h = harness()

  try {
    assert.deepEqual(h.reads.map((read) => read.directory), ["/astrid"])
    assert.equal(h.loader.loading(), true)
    assert.deepEqual(h.loader.files(), [])

    h.reads[0]!.d.resolve([status("astrid.rs")])
    await flush()
    assert.equal(h.loader.loading(), false)
    assert.deepEqual(h.loader.files().map((file) => file.file), ["astrid.rs"])

    h.setTarget({ serverID: "srv", directory: "/atc", connected: true })

    // The switch is synchronous: the old directory's files never show under the new one.
    assert.equal(h.loader.loading(), true)
    assert.deepEqual(h.loader.files(), [])
    assert.deepEqual(h.reads.map((read) => read.directory), ["/astrid", "/atc"])

    h.reads[1]!.d.resolve([status("atc.swift")])
    await flush()
    assert.equal(h.loader.loading(), false)
    assert.deepEqual(h.loader.files().map((file) => file.file), ["atc.swift"])
  } finally {
    h.dispose()
  }
})

test("a read for the previous directory cannot overwrite the routed one", async () => {
  const h = harness()

  try {
    // /astrid is still pending when the route moves to /atc.
    h.setTarget({ serverID: "srv", directory: "/atc", connected: true })
    assert.deepEqual(h.reads.map((read) => read.directory), ["/astrid", "/atc"])

    h.reads[1]!.d.resolve([status("atc.swift")])
    await flush()
    assert.deepEqual(h.loader.files().map((file) => file.file), ["atc.swift"])

    // The abandoned read settles late with the previous session's files.
    h.reads[0]!.d.resolve([status("astrid.rs")])
    await flush()
    assert.deepEqual(h.loader.files().map((file) => file.file), ["atc.swift"])
    assert.equal(h.loader.loading(), false)
  } finally {
    h.dispose()
  }
})

test("a refetch keeps the current files until the new read settles", async () => {
  const h = harness()

  try {
    h.reads[0]!.d.resolve([status("astrid.rs", 3, 1)])
    await flush()

    h.loader.refetch()
    assert.equal(h.loader.loading(), true)
    assert.deepEqual(h.loader.files().map((file) => file.file), ["astrid.rs"])
    assert.deepEqual(h.reads.map((read) => read.directory), ["/astrid", "/astrid"])

    h.reads[1]!.d.resolve([status("astrid.rs", 5, 2), status("new.ts", 1, 0)])
    await flush()
    assert.equal(h.loader.loading(), false)
    assert.deepEqual(h.loader.files().map((file) => file.file), ["astrid.rs", "new.ts"])
  } finally {
    h.dispose()
  }
})

test("a failed read reads as no changes", async () => {
  const h = harness()

  try {
    h.reads[0]!.d.reject(new Error("vcs unavailable"))
    await flush()
    assert.equal(h.loader.loading(), false)
    assert.deepEqual(h.loader.files(), [])
  } finally {
    h.dispose()
  }
})

test("reconnecting re-reads the routed directory without clearing it", async () => {
  const h = harness()

  try {
    h.reads[0]!.d.resolve([status("astrid.rs")])
    await flush()

    h.setTarget({ serverID: "srv", directory: "/astrid", connected: false })
    assert.equal(h.loader.loading(), true)
    assert.deepEqual(h.loader.files().map((file) => file.file), ["astrid.rs"])
    assert.deepEqual(h.reads.map((read) => read.directory), ["/astrid", "/astrid"])

    h.reads[1]!.d.resolve([status("astrid.rs", 2, 1)])
    await flush()
    assert.equal(h.loader.loading(), false)
    assert.deepEqual(h.loader.files().map((file) => file.file), ["astrid.rs"])
  } finally {
    h.dispose()
  }
})
