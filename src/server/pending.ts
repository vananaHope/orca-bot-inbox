import type { ActionKind, InboxItem, PendingAction } from '../protocol.ts'

export function pendingTracker(refresh: () => void, emit: () => void, later = setTimeout, cancel = clearTimeout) {
  const entries = new Map<string, { value: PendingAction; timers: ReturnType<typeof setTimeout>[] }>()
  const key = (row: InboxItem) => JSON.stringify([row.hostId, row.bot, row.number])
  function clear(id: string) {
    entries.get(id)?.timers.forEach((timer) => cancel(timer))
    entries.delete(id)
  }
  function start(row: InboxItem, action: ActionKind, actionId: string) {
    const id = key(row)
    clear(id)
    const value = {
      hostId: row.hostId,
      bot: row.bot,
      itemNumber: row.number,
      actionId,
      action,
      summary: `${row.bot} #${row.number} · ${action}`,
      sentAt: Date.now(),
      baseVersion: row.version ?? null,
      baseLastEventId: row.lastEventId ?? null,
      timedOut: false
    }
    const timers = [2000, 5000, 10000, 20000].map((ms) => later(refresh, ms))
    timers.push(
      later(() => {
        value.timedOut = true
        emit()
      }, 120000)
    )
    entries.set(id, { value, timers })
  }
  function observe(rows: InboxItem[]) {
    for (const row of rows) {
      const id = key(row),
        v = entries.get(id)?.value
      if (!v) continue
      const closed = row.status === 'done' || row.status === 'canceled'
      if (
        (row.version != null && row.version !== v.baseVersion) ||
        (row.lastEventId != null && row.lastEventId !== v.baseLastEventId) ||
        (v.action === 'done' && row.status === 'done') ||
        (v.action === 'cancel' && row.status === 'canceled') ||
        (v.action === 'reopen' && !closed) ||
        (v.action === 'answer_decision' && row.status !== 'needs_you')
      )
        clear(id)
    }
  }
  function remove(host?: string) {
    for (const [id, e] of entries) if (!host || e.value.hostId === host) clear(id)
  }
  return { start, observe, remove, list: () => Array.from(entries.values(), (e) => ({ ...e.value })) }
}
