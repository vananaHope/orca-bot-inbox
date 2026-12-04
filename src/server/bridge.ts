import type { Board, BotItem, ClosedPage } from '../protocol.ts'

export const POST_BYTES = 240 * 1024
export const RESPONSE_BYTES = 768 * 1024
export function measureBridgePayload(value: unknown) {
  let nodes = 0,
    depth = 0,
    wireBytes = 0
  // Orca's structured-clone quota charges property names, array slots and eight-byte numbers.
  function visit(v: unknown, level: number) {
    if (v === null || typeof v !== 'object') {
      wireBytes += typeof v === 'number' ? 8 : typeof v === 'string' ? Buffer.byteLength(v) : 1
      return
    }
    nodes++
    depth = Math.max(depth, level)
    if (level >= 100) {
      wireBytes = Infinity
      return
    }
    if (Array.isArray(v)) {
      wireBytes += 8 + 4 * v.length
      for (const entry of v) visit(entry, level + 1)
    } else
      for (const [name, entry] of Object.entries(v)) {
        wireBytes += 4 + Buffer.byteLength(name)
        visit(entry, level + 1)
      }
  }
  visit(value, 0)
  const bytes = Number.isFinite(wireBytes) ? Math.max(wireBytes, Buffer.byteLength(JSON.stringify(value))) : Infinity
  return { bytes, nodes, depth }
}
function fits(value: unknown, bytes: number) {
  const measured = measureBridgePayload(value)
  return measured.bytes <= bytes && measured.nodes <= 9000 && measured.depth < 100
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
/** A row without its detail preview: the panel then reads the detail with `item.show`, as before. */
function withoutPreview({ preview: _, ...row }: BotItem): BotItem {
  return row
}
function compactItem(row: BotItem): BotItem {
  return {
    ...withoutPreview(row),
    hostName: row.hostName.slice(0, 240),
    uid: row.uid && row.uid.length > 1024 ? null : row.uid,
    chatId: row.chatId && row.chatId.length > 1024 ? null : row.chatId,
    lastEventId: row.lastEventId && row.lastEventId.length > 1024 ? null : row.lastEventId,
    questionId: row.questionId && row.questionId.length > 1024 ? null : row.questionId,
    version: typeof row.version === 'string' && row.version.length > 1024 ? undefined : row.version,
    quickReply:
      row.quickReply && row.quickReply.question.length + row.quickReply.label.length <= 1024 ? row.quickReply : null,
    deadline: row.deadline ? { ...row.deadline, label: row.deadline.label.slice(0, 160) } : null,
    title: row.title.slice(0, 1024),
    question: row.question?.slice(0, 1024) ?? null,
    waitsOn: row.waitsOn?.slice(0, 240) ?? null,
    waitNote: row.waitNote?.slice(0, 240),
    closeNote: row.closeNote?.slice(0, 240),
    workers: row.workers?.slice(0, 8).map((w) => ({
      ...w,
      id: w.id.slice(0, 240),
      state: w.state?.slice(0, 160) ?? null,
      title: w.title?.slice(0, 160) ?? null
    })),
    decisions: row.decisions?.slice(0, 5).map((d) => ({
      question: d.question.slice(0, 1024),
      replies: d.replies.slice(0, 5).map((r) => ({ ...r, label: r.label.slice(0, 240) }))
    })),
    prs: row.prs
      .slice(0, 8)
      .filter((pr) => pr.url.length < 2048)
      .map((pr) => ({ ...pr, title: pr.title?.slice(0, 240) ?? null, repo: pr.repo.slice(0, 240) }))
  }
}
export function bridgeBoard(board: Board, bytes = POST_BYTES): Board {
  if (fits(board, bytes)) return board
  const plain = { ...board, avatars: {} }
  if (fits(plain, bytes)) return plain
  // Previews go before any row does, those of what needs you last: dropping one loses no item.
  const lean = { ...plain, items: board.items.map((row) => (row.status === 'needs_you' ? row : withoutPreview(row))) }
  if (fits(lean, bytes)) return lean
  const bare = { ...plain, items: board.items.map(withoutPreview) }
  if (fits(bare, bytes)) return bare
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
  function take<K extends 'selectedHosts' | 'hosts' | 'pendingActions' | 'webhooks' | 'failures' | 'snoozedHere'>(
    key: K,
    rows: NonNullable<Board[K]>
  ) {
    const part = prefix<unknown>(rows, (part) => fits({ ...out, [key]: part }, bytes))
    Object.assign(out, { [key]: part })
  }
  take('selectedHosts', board.selectedHosts)
  take(
    'hosts',
    board.hosts.map((h) => ({ ...h, name: h.name.slice(0, 240), error: h.error?.slice(0, 240) }))
  )
  take('pendingActions', board.pendingActions ?? [])
  take('webhooks', board.webhooks ?? [])
  take(
    'failures',
    board.failures.map((f) => ({ ...f, reason: f.reason.slice(0, 240) }))
  )
  const priority = { needs_you: 0, in_progress: 1, waiting: 2, planned: 3 }
  const rows = [...board.items].sort((a, b) => priority[a.status] - priority[b.status]).map(compactItem)
  out.items = prefix(rows, (items) => fits({ ...out, items }, bytes))
  take('snoozedHere', board.snoozedHere)
  return out
}
export function bridgeClosed(page: ClosedPage): ClosedPage {
  if (fits(page, RESPONSE_BYTES)) return page
  const out = { ...page, truncated: true, hasMore: true }
  const compact = page.items.map((row) => ({
    ...row,
    hostName: row.hostName.slice(0, 240),
    title: row.title.slice(0, 1024),
    closeNote: row.closeNote?.slice(0, 240),
    uid: row.uid && row.uid.length > 1024 ? null : row.uid,
    version: typeof row.version === 'string' && row.version.length > 1024 ? undefined : row.version
  }))
  const items = prefix(compact, (items) => fits({ ...out, items }, RESPONSE_BYTES))
  return { ...out, items, hasMore: page.hasMore || items.length < page.items.length }
}
