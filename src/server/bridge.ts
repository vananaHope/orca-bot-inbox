import type { Board, ClosedPage } from '../protocol.ts'

export const POST_BYTES = 200 * 1024
export const RESPONSE_BYTES = 768 * 1024
export function measureBridgePayload(value: unknown) {
  let nodes = 0
  const json = JSON.stringify(value, (_key, v: unknown) => {
    if (v !== null && typeof v === 'object') nodes++
    return v
  })
  return { bytes: Buffer.byteLength(json), nodes }
}
function fits(value: unknown, bytes: number) {
  const measured = measureBridgePayload(value)
  return measured.bytes <= bytes && measured.nodes <= 8000
}
// Binary search a prefix. A large excluded row cannot make the bridge drop the whole snapshot.
function prefix<T>(rows: T[], accept: (rows: T[]) => boolean) {
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (accept(rows.slice(0, mid))) lo = mid
    else hi = mid - 1
  }
  return rows.slice(0, lo)
}
export function isBoard(value: unknown): value is Board {
  return !!value && typeof value === 'object' && 'selectedHosts' in value && 'items' in value && 'loadedAt' in value
}
export function bridgeBoard(board: Board, bytes = RESPONSE_BYTES): Board {
  if (fits(board, bytes)) return board
  const out: Board = {
    ...board,
    truncated: true,
    items: [],
    avatars: {},
    snoozedHere: [],
    pendingActions: [],
    webhooks: [],
    failures: [],
    hosts: [],
    selectedHosts: [],
    discoveryError: board.discoveryError?.slice(0, 240)
  }
  function take<
    K extends 'selectedHosts' | 'hosts' | 'items' | 'pendingActions' | 'webhooks' | 'snoozedHere' | 'failures'
  >(key: K) {
    const rows =
      key === 'items'
        ? board.items.map((row) => ({
            ...row,
            title: row.title.slice(0, 1024),
            question: row.question?.slice(0, 1024) ?? null,
            waitsOn: row.waitsOn?.slice(0, 240) ?? null,
            waitNote: row.waitNote?.slice(0, 240),
            closeNote: row.closeNote?.slice(0, 240),
            workers: row.workers?.slice(0, 8).map((w) => ({ ...w, title: w.title?.slice(0, 160) ?? null })),
            decisions: row.decisions?.slice(0, 5).map((d) => ({
              question: d.question.slice(0, 1024),
              replies: d.replies.slice(0, 5).map((r) => ({ ...r, label: r.label.slice(0, 240) }))
            })),
            prs: row.prs.slice(0, 8)
          }))
        : (board[key] ?? [])
    const picked = prefix<unknown>(rows, (part) => fits({ ...out, [key]: part }, bytes))
    Object.assign(out, { [key]: picked })
  }
  take('selectedHosts')
  take('hosts')
  take('items')
  take('pendingActions')
  take('webhooks')
  take('failures')
  take('snoozedHere')
  return out
}
export function bridgeClosed(page: ClosedPage): ClosedPage {
  if (fits(page, RESPONSE_BYTES)) return page
  const out = { ...page, truncated: true, hasMore: true }
  return { ...out, items: prefix(page.items, (items) => fits({ ...out, items }, RESPONSE_BYTES)) }
}
