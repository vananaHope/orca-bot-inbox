import type { ActionKind, InboxItem, PendingAction } from '../protocol.ts'

export function pendingTracker(
  refresh: (row: InboxItem, value: PendingAction, signal: AbortSignal) => void,
  emit: () => void,
  later = setTimeout,
  cancel = clearTimeout
) {
  const entries = new Map<
    string,
    {
      row: InboxItem
      controller: AbortController
      wasOpen: boolean
      value: PendingAction
      timers: ReturnType<typeof setTimeout>[]
    }
  >()
  const key = (row: InboxItem) => JSON.stringify([row.hostId, row.bot, row.number])
  function clear(id: string) {
    entries.get(id)?.controller.abort()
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
    const controller = new AbortController()
    const timers = [2000, 5000, 10000, 20000].map((ms) => later(() => refresh(row, value, controller.signal), ms))
    timers.push(
      later(() => {
        controller.abort()
        value.timedOut = true
        emit()
      }, 120000)
    )
    entries.set(id, { row, controller, wasOpen: row.status !== 'done' && row.status !== 'canceled', value, timers })
  }
  function observe(rows: InboxItem[], baseline?: Set<string>) {
    for (const row of rows) {
      const id = key(row),
        v = entries.get(id)?.value
      if (!v || (baseline && !baseline.has(v.actionId))) continue
      if (typeof row.version === 'number' && typeof v.baseVersion === 'number' && row.version < v.baseVersion) continue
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
  function reconcile(
    host: string,
    rows: InboxItem[],
    failures: { bot: string; wholeHost?: boolean }[],
    baseline: Set<string>
  ) {
    const present = new Set(rows.map(key))
    for (const [id, { value, wasOpen }] of entries) {
      if (
        wasOpen &&
        value.hostId === host &&
        baseline.has(value.actionId) &&
        !present.has(id) &&
        !failures.some((f) => f.wholeHost || f.bot === value.bot)
      )
        clear(id)
    }
  }
  function remove(host?: string) {
    for (const [id, e] of entries) if (!host || e.value.hostId === host) clear(id)
  }
  function closedActions(host: string) {
    return [...entries.values()].filter((e) => !e.wasOpen && !e.value.timedOut && e.row.hostId === host)
  }
  return {
    start,
    observe,
    reconcile,
    remove,
    closedActions,
    list: () => Array.from(entries.values(), (e) => ({ ...e.value }))
  }
}
