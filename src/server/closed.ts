import { t } from '../i18n.ts'
import { CLOSED_QUERY_BYTES, queryBytes, searchMatches } from '../items.ts'
import type { ClosedItem, ClosedItemSummary, ClosedPage, ClosedQuery, HostInfo, InboxItem } from '../protocol.ts'
import { untilAborted } from './abort.ts'
import { bridgeClosed, RESPONSE_BYTES, measureBridgePayload } from './bridge.ts'

type Batch = { rows: ClosedItemSummary[]; cut: boolean }
export function closedQuery(value: unknown): ClosedQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const { query, hostIds, offset, limit } = value as ClosedQuery
  if (
    (query !== undefined && typeof query !== 'string') ||
    (hostIds !== undefined && !(Array.isArray(hostIds) && hostIds.every((id) => typeof id === 'string'))) ||
    (query !== undefined && queryBytes(query) > CLOSED_QUERY_BYTES) ||
    [offset, limit].some((n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0))
  )
    throw new Error(t().invalidClosedQuery)
  return { query, hostIds, offset, limit }
}
export function closedCatalog(
  load: (host: HostInfo, bot: string, signal: AbortSignal) => Promise<{ items: InboxItem[]; cut: boolean }>,
  discover: (host: HostInfo, signal: AbortSignal) => Promise<string[]>
) {
  const catalogs = new Map<string, { bots: string[]; at: number }>()
  const totals = new Map<string, { done: number; canceled: number; cut: boolean; at: number }>()
  function counts(ids: string[]) {
    let done = 0,
      canceled = 0,
      complete = true
    for (const id of ids) {
      const catalog = catalogs.get(id)
      if (!catalog || Date.now() - catalog.at >= 30000) {
        complete = false
        continue
      }
      for (const bot of catalog.bots) {
        const count = totals.get(JSON.stringify([id, bot]))
        if (!count || Date.now() - count.at >= 30000) {
          complete = false
          continue
        }
        done += count.done
        canceled += count.canceled
        complete &&= !count.cut
      }
    }
    return { done, canceled, complete }
  }
  const cache = new Map<string, { at: number; batch: Batch }>()
  const lifetimes = new Map<string, { reads: AbortController; selected: boolean }>()
  function lifetime(id: string) {
    let host = lifetimes.get(id)
    if (!host) {
      host = { reads: new AbortController(), selected: true }
      lifetimes.set(id, host)
    }
    return host
  }
  function erase(hostId: string, bot: string) {
    const id = JSON.stringify([hostId, bot])
    cache.delete(id)
    totals.delete(id)
  }
  async function read(host: HostInfo, bot: string, signal: AbortSignal) {
    const key = JSON.stringify([host.id, bot])
    const old = cache.get(key)
    if (old && Date.now() - old.at < 30000) return old.batch
    const { items, cut } = await untilAborted(signal, () => load(host, bot, signal))
    signal.throwIfAborted()
    if (!catalogs.get(host.id)?.bots.includes(bot)) return { rows: [], cut: true }
    const rows = items
      .filter((row): row is ClosedItem => row.status === 'done' || row.status === 'canceled')
      .map((row) => ({
        hostId: host.id,
        hostName: host.name,
        bot,
        number: row.number,
        uid: row.uid,
        title: row.title.slice(0, 1024),
        status: row.status,
        closeNote: row.closeNote?.slice(0, 240) ?? null,
        lastActivityAt: row.lastActivityAt,
        ...(row.closedAt !== undefined && { closedAt: row.closedAt }),
        version: row.version
      }))
    const done = rows.filter((r) => r.status === 'done').length
    totals.set(key, { at: Date.now(), done, canceled: rows.length - done, cut })
    cache.set(key, { at: Date.now(), batch: { rows, cut } })
    return { rows, cut }
  }
  async function page(
    query: ClosedQuery,
    hosts: HostInfo[],
    registrations: Promise<Set<string>>,
    incomplete: boolean,
    caller: AbortSignal
  ): Promise<ClosedPage> {
    let truncated = incomplete
    const batches = await Promise.all(
      hosts.map(async (host) => {
        const membership = lifetime(host.id)
        const signal = AbortSignal.any([caller, membership.reads.signal, AbortSignal.timeout(12_000)])
        const rows: ClosedItemSummary[] = []
        try {
          const configuredBots = await untilAborted(signal, () => registrations)
          let catalog = catalogs.get(host.id)
          if (!catalog || Date.now() - catalog.at >= 30000) {
            const bots = await untilAborted(signal, () => discover(host, signal))
            signal.throwIfAborted()
            for (const bot of catalog?.bots ?? []) if (!bots.includes(bot)) erase(host.id, bot)
            catalog = { at: Date.now(), bots }
            catalogs.set(host.id, catalog)
          }
          for (let i = 0; i < catalog.bots.length; i += 3) {
            signal.throwIfAborted()
            await Promise.all(
              catalog.bots.slice(i, i + 3).map(async (bot) => {
                try {
                  // The host and bot identify the action target. Never shorten them to fit a page.
                  if (measureBridgePayload([host.id, bot]).bytes > RESPONSE_BYTES - 16_384) {
                    truncated = true
                    return
                  }
                  const batch = await read(host, bot, signal)
                  truncated ||= batch.cut
                  const configured = configuredBots.has(JSON.stringify([host.id, bot]))
                  rows.push(...batch.rows.map((row) => ({ ...row, webhookConfigured: configured })))
                } catch {
                  truncated = true
                }
              })
            )
          }
        } catch {
          truncated = true
        }
        return { rows, membership }
      })
    )
    caller.throwIfAborted()
    const rows = batches.flatMap((b) => (b.membership.selected ? b.rows : []))
    const needle = query.query?.trim().toLowerCase() ?? ''
    const filtered = rows.filter((r) =>
      searchMatches(needle, r.number, [r.title, r.closeNote, r.bot, r.hostName, r.number].join(' ').toLowerCase())
    )
    filtered.sort(
      (a, b) =>
        (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) ||
        a.hostId.localeCompare(b.hostId) ||
        a.bot.localeCompare(b.bot) ||
        b.number - a.number
    )
    const offset = Number.isSafeInteger(query.offset) ? Math.max(0, query.offset!) : 0
    const limit = Number.isSafeInteger(query.limit) ? Math.max(1, Math.min(500, query.limit!)) : 50
    return bridgeClosed({
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      hasMore: offset + limit < filtered.length,
      truncated
    })
  }
  function clear(hostId?: string) {
    for (const [id, host] of lifetimes) {
      if (hostId !== undefined && hostId !== id) continue
      host.reads.abort()
      host.reads = new AbortController()
      for (const bot of catalogs.get(id)?.bots ?? []) erase(id, bot)
      catalogs.delete(id)
    }
  }
  function remove(hostId?: string) {
    clear(hostId)
    for (const [id, host] of lifetimes) {
      if (hostId !== undefined && hostId !== id) continue
      host.selected = false
      lifetimes.delete(id)
    }
  }
  return { page, counts, clear, remove }
}
