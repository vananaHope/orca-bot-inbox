import type { ClosedItem, ClosedItemSummary, ClosedPage, ClosedQuery, HostInfo, InboxItem } from '../protocol.ts'
import { bridgeClosed } from './bridge.ts'

type Batch = { rows: ClosedItemSummary[]; cut: boolean }
export function closedCatalog(
  load: (host: HostInfo, bot: string) => Promise<{ items: InboxItem[]; cut: boolean }>,
  discover: (host: HostInfo) => Promise<string[]>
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
  const cache = new Map<string, { at: number; batch: Promise<Batch> }>()
  function read(host: HostInfo, bot: string) {
    const key = JSON.stringify([host.id, bot])
    const old = cache.get(key)
    if (old && Date.now() - old.at < 30000) return old.batch
    const batch = load(host, bot)
      .then(({ items, cut }) => ({
        rows: items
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
            version: row.version
          })),
        cut
      }))
      .then((result) => {
        if (cache.get(key)?.batch === batch) {
          const done = result.rows.filter((r) => r.status === 'done').length
          totals.set(key, { at: Date.now(), done, canceled: result.rows.length - done, cut: result.cut })
        }
        return result
      })
      .catch(() => {
        if (cache.get(key)?.batch === batch) cache.delete(key)
        return { rows: [], cut: true }
      })
    cache.set(key, { at: Date.now(), batch })
    return batch
  }
  async function page(
    query: ClosedQuery,
    hosts: HostInfo[],
    configuredBots: Set<string>,
    incomplete: boolean
  ): Promise<ClosedPage> {
    let truncated = incomplete
    const targets: { host: HostInfo; bot: string; configured: boolean }[] = []
    for (const host of hosts) {
      let catalog = catalogs.get(host.id)
      if (!catalog || Date.now() - catalog.at >= 30000) {
        try {
          catalog = { at: Date.now(), bots: await discover(host) }
          catalogs.set(host.id, catalog)
        } catch {
          truncated = true
          continue
        }
      }
      for (const bot of catalog.bots)
        targets.push({ host, bot, configured: configuredBots.has(JSON.stringify([host.id, bot])) })
    }
    const rows: ClosedItemSummary[] = []
    for (let i = 0; i < targets.length; i += 3) {
      await Promise.all(
        targets.slice(i, i + 3).map(async ({ host, bot, configured }) => {
          const batch = await read(host, bot)
          truncated ||= batch.cut
          rows.push(...batch.rows.map((r) => ({ ...r, hostName: host.name, webhookConfigured: configured })))
        })
      )
    }
    const needle = query.query?.trim().toLowerCase() ?? ''
    const filtered = rows.filter((r) =>
      [r.title, r.closeNote, r.bot, r.hostName, r.number].join(' ').toLowerCase().includes(needle)
    )
    filtered.sort(
      (a, b) =>
        (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || a.hostId.localeCompare(b.hostId) || b.number - a.number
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
  return {
    page,
    counts,
    clear: () => {
      cache.clear()
      catalogs.clear()
      totals.clear()
    }
  }
}
