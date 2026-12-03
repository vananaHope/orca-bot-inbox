import type { OrcaWorkerApi } from 'orca/worker'
import type { Board, HostInfo } from '../protocol.ts'
import { t } from '../i18n.ts'

type HostRead = Pick<Board, 'items' | 'avatars' | 'failures'>
type Snapshot = HostRead & { error?: string; at: number }
const CATALOG_TTL = 90_000
const local: HostInfo = { id: 'local', name: 'local' }

export function serialQueue() {
  let pending: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>) => {
    const task = pending.then(work)
    pending = task.catch(() => undefined)
    return task
  }
}

/** A generation owns its in-flight reads. Only selection writes and short publications are serialized. */
export function hostPoller(
  storage: OrcaWorkerApi['storage'],
  discover: () => Promise<HostInfo[]>,
  load: (host: HostInfo) => Promise<HostRead>,
  publish: (board: Board, current: () => boolean) => Promise<void>,
  deselected: (id: string) => void,
  log: (error: unknown) => void
) {
  let catalog = [local]
  let selected = ['local']
  let generation = 0
  let catalogAt = 0
  let discoveryError: string | undefined
  let discovering: Promise<void> | undefined
  const snapshots = new Map<string, Snapshot>()
  let reads = new Map<string, Promise<void>>()
  const change = serialQueue()
  const post = serialQueue()
  const initialized = storage
    .get('selectedHosts')
    .then((value) => {
      if (Array.isArray(value)) {
        const ids = value.filter((id): id is string => typeof id === 'string')
        if (ids.length) selected = [...new Set(ids)]
      }
    })
    .catch(() => undefined)

  function discovery() {
    discovering ??= discover()
      .then((hosts) => {
        catalog = hosts
        catalogAt = Date.now()
        discoveryError = undefined
      })
      .catch((error) => {
        discoveryError = t().discoveryFailed(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        discovering = undefined
      })
    return discovering
  }
  async function resolve(id = 'local', cachedForStorage = false) {
    if (id === 'local') return catalog[0]!
    if (!catalogAt || (!cachedForStorage && Date.now() - catalogAt > CATALOG_TTL)) await discovery()
    const host = catalog.find((h) => h.id === id)
    if (!host || (!cachedForStorage && Date.now() - catalogAt > CATALOG_TTL)) throw new Error(t().unknownHost)
    return host
  }
  function board(): Board {
    const hosts = catalog.map((host) => {
      const snapshot = snapshots.get(host.id)
      return snapshot
        ? {
            ...host,
            reachable: snapshot.error === undefined,
            ...(snapshot.error !== undefined && { error: snapshot.error })
          }
        : host
    })
    const active = selected.flatMap((id) => snapshots.get(id) ?? [])
    return {
      hosts,
      selectedHosts: [...selected],
      items: active.flatMap((s) =>
        s.items.map((item) =>
          item.hostId === 'local' && item.hostName !== catalog[0]!.name ? { ...item, hostName: catalog[0]!.name } : item
        )
      ),
      failures: active.flatMap((s) => s.failures),
      avatars: snapshots.get('local')?.avatars ?? {},
      snoozedHere: [],
      loadedAt: Date.now(),
      ...(discoveryError && { discoveryError })
    }
  }
  function emit(version = generation) {
    return post(async () => {
      if (version !== generation) return
      const state = board()
      // Before the first local success, keep board.load's failure and the panel's existing rows.
      if (selected.length === 1 && selected[0] === 'local' && !snapshots.get('local')?.at) return
      await publish(state, () => version === generation)
    })
  }
  function readHost(host: HostInfo, version: number) {
    const flights = reads
    let task = flights.get(host.id)
    if (task) return task
    task = (async () => {
      let snapshot: Snapshot
      try {
        snapshot = { ...(await load(host)), at: Date.now() }
      } catch (failure) {
        if (version !== generation) return
        const previous = snapshots.get(host.id)
        const error = failure instanceof Error ? failure.message : String(failure)
        snapshot = {
          items: host.id === 'local' ? (previous?.items ?? []) : [],
          avatars: previous?.avatars ?? {},
          at: previous?.at ?? 0,
          error,
          failures: [{ hostId: host.id, bot: host.name, wholeHost: true, reason: error }]
        }
        snapshots.set(host.id, snapshot)
        if (host.id === 'local' && selected.length === 1 && !previous?.at) throw failure
      }
      if (version !== generation) return
      snapshots.set(host.id, snapshot)
      await emit(version)
    })().finally(() => flights.delete(host.id))
    flights.set(host.id, task)
    return task
  }
  async function save(ids: string[]) {
    await storage.set('selectedHosts', ids)
    for (const id of selected)
      if (!ids.includes(id)) {
        snapshots.delete(id)
        deselected(id)
      }
    selected = ids
    generation++
    reads = new Map()
  }
  async function refresh(waitForRemote = false): Promise<void> {
    await initialized
    const version = generation
    const localRead = selected.includes('local') ? readHost(catalog[0]!, version) : undefined
    const remoteRead = (async () => {
      await discovery()
      if (version !== generation) return
      if (!discoveryError && selected.some((id) => !catalog.some((h) => h.id === id))) {
        const changed = await change(async () => {
          if (version !== generation) return false
          const live = selected.filter((id) => catalog.some((h) => h.id === id))
          await save(live.length ? live : ['local'])
          return true
        })
        if (changed) await refresh(true)
        return
      }
      const remote =
        Date.now() - catalogAt <= CATALOG_TTL ? catalog.filter((h) => h.id !== 'local' && selected.includes(h.id)) : []
      if (version !== generation) return
      await Promise.all(remote.map((h) => readHost(h, version)))
      // Publish catalog-only changes even when no remote host is selected.
      if (!remote.length && (!localRead || snapshots.has('local'))) await emit(version)
    })()
    if (localRead && (!waitForRemote || selected.length === 1)) {
      void remoteRead.catch(log)
      await localRead
    } else await Promise.all([localRead, remoteRead])
  }
  async function select(hostIds: unknown) {
    await initialized
    await change(async () => {
      if (!Array.isArray(hostIds)) throw new Error(t().unknownHost)
      const ids: string[] = []
      for (const id of hostIds) {
        if (typeof id !== 'string') throw new Error(t().unknownHost)
        const host = await resolve(id)
        if (!ids.includes(host.id)) ids.push(host.id)
      }
      await save(ids.length ? ids : ['local'])
    })
    await refresh(true)
  }
  function completeAt(id: string) {
    const snapshot = snapshots.get(id)
    return snapshot && !snapshot.failures.length ? snapshot.at : 0
  }
  return { refresh, select, resolve, emit, completeAt, board }
}
