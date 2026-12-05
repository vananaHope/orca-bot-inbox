// What the panel draws, computed from the board and the person's choices, with no DOM: tested in Node.
import { botKey, ageLabel, groupItems, isSnoozed, needsYou, searchMatches, whenLabel } from '../items'
import { language, t } from '../i18n'

export { isSnoozed }
import type { Board, BotItem, ItemDetail, ItemStatus, LinkedPr } from '../protocol'

/** Rows shown before "Show N more": more for what waits on you, so the folded headers stay near. */
export const ROW_CAP = 6
export const NEEDS_YOU_CAP = 10
export const DEFAULT_OPEN: GroupKey[] = ['needs_you', 'in_progress']

/** A status group, or the items set aside until a later day, whatever their status. */
export type GroupKey = ItemStatus | 'snoozed'

export type Choices = {
  bot: string | null
  open: GroupKey[]
  uncapped: GroupKey[]
  /** A KPI tile pressed: only that status shows, unfolded. */
  status?: ItemStatus | null
  /** The search as typed: matching rows only, every group they fall in unfolded. */
  query?: string
  /** Rows untouched this many days fold under "Older" in their group; 0 or missing never folds them. */
  olderDays?: number
  /** Groups whose older rows the person unfolded. */
  olderOpen?: GroupKey[]
  /** What details already read say of each item, by key, for the search to find too. */
  read?: Record<string, string>
}

export type BotChip = {
  key: string
  name: string
  /** The host's name once several may be on screen, else null. */
  host: string | null
  /** A bot of the same name lives on another host: the name alone does not tell them apart. */
  shared: boolean
  remote: boolean
  avatar: string | null
  needsYou: number
  open: number
}

export type HostChip = {
  id: string
  name: string
  remote: boolean
  selected: boolean
  /** The only host left selected, which a press cannot take away. */
  last: boolean
  state: 'ok' | 'reading' | 'partial' | 'failed'
  /** Why it could not be read, when it could not. */
  reason: string | null
}

export type GroupView = {
  status: GroupKey
  label: string
  count: number
  open: boolean
  rows: BotItem[]
  hidden: number
  /** Unfolded past its cap, so "Show less" can fold it back. */
  canCollapse: boolean
  /** Rows untouched past the setting's days, folded under their own line. */
  older: BotItem[]
  olderOpen: boolean
}

export type View = {
  headline: string | null
  since: string | null
  bots: BotChip[]
  bot: string | null
  /** What each host is called, or null while only this computer is read and no badge is needed. */
  hostNames: Record<string, string> | null
  groups: GroupView[]
  empty: 'none' | 'filtered' | 'search' | null
  /** The search needle in use, or '' without one. */
  needle: string
  /** Open rows the search matched, or null without a search. */
  matches: number | null
}

/** Each host as the panel calls it: hosts of one name are told apart by as much of their ids' end as it takes. */
export function hostNames(board: Pick<Board, 'hosts'>): Record<string, string> {
  const named = board.hosts.map((host) => ({
    id: host.id,
    // Orca gives this computer no name before it has listed its hosts
    name: host.id === 'local' && host.name === 'local' ? t().panel.thisComputer : host.name
  }))
  const uses = (name: string) => named.filter((host) => host.name === name).length
  const labels = (length: number) =>
    named.map(({ id, name }) => (id !== 'local' && uses(name) > 1 ? `${name} (${id.slice(-length)})` : name))
  const longest = Math.max(0, ...named.map(({ id }) => id.length))
  let length = 6
  while (length < longest && new Set(labels(length)).size < named.length) length++
  const told = labels(length)
  return Object.fromEntries(named.map(({ id }, at) => [id, told[at]!]))
}

/** The hosts to choose from: none while no remote server is paired, so a local-only panel stays as it was. */
export function hostChips(board: Board, selected: readonly string[] = board.selectedHosts): HostChip[] {
  if (!board.hosts.some((host) => host.id !== 'local')) return []
  const names = hostNames(board)
  const count = board.hosts.filter((host) => selected.includes(host.id)).length
  return board.hosts.map((host) => {
    const on = selected.includes(host.id)
    const failures = on ? board.failures.filter((failure) => failure.hostId === host.id) : []
    const whole = failures.find((failure) => failure.wholeHost)
    const failed = host.reachable === false || whole !== undefined
    return {
      id: host.id,
      name: names[host.id]!,
      remote: host.id !== 'local',
      selected: on,
      last: on && count === 1,
      state: failed
        ? 'failed'
        : !on
          ? 'ok'
          : host.reachable === undefined
            ? 'reading'
            : failures.length
              ? 'partial'
              : 'ok',
      reason: failed ? (host.error ?? whole?.reason ?? null) : null
    }
  })
}

/** The selection once one host is pressed, in the board's order, or null when none would be left. */
export function toggleHost(board: Pick<Board, 'hosts'>, selected: readonly string[], id: string): string[] | null {
  const next = board.hosts
    .map((host) => host.id)
    .filter((host) => (host === id ? !selected.includes(host) : selected.includes(host)))
  return next.length ? next : null
}

/** A bot without a mascot on screen: always two letters when its name has two, so one word is not a single letter. */
export function initials(name: string): string {
  const words = name.split(/\s+/).flatMap((word) => {
    const letters = [...word].filter((char) => /[\p{L}\p{N}]/u.test(char))
    return letters.length ? [letters] : []
  })
  const picked = words.length > 1 ? [words[0]![0]!, words[1]![0]!] : (words[0] ?? [...name.trim()]).slice(0, 2)
  return picked.join('').toUpperCase()
}

/** A bot as a sentence names it: with its host only when its name alone is ambiguous. */
export const botLabel = (chip: Pick<BotChip, 'name' | 'host' | 'shared'>) =>
  chip.shared && chip.host ? t().panel.onHost(chip.name, chip.host) : chip.name

/** The bots in the strip: those with something waiting on you first, then by name. */
function botChips(board: Board, names: Record<string, string> | null, now: number): BotChip[] {
  const groups = new Map<string, BotChip>()
  for (const item of board.items) {
    const key = botKey(item)
    const chip = groups.get(key) ?? {
      key,
      name: item.bot,
      host: names ? (names[item.hostId] ?? item.hostName) : null,
      shared: false,
      remote: item.hostId !== 'local',
      avatar: item.hostId === 'local' ? (board.avatars[item.bot] ?? null) : null,
      needsYou: 0,
      open: 0
    }
    chip.open++
    if (item.status === 'needs_you' && !isSnoozed(item, now)) chip.needsYou++
    groups.set(key, chip)
  }
  const chips = [...groups.values()]
  for (const chip of chips) chip.shared = chips.some((other) => other !== chip && other.name === chip.name)
  return chips.sort(
    (a, b) => b.needsYou - a.needsYou || a.name.localeCompare(b.name, language()) || a.key.localeCompare(b.key)
  )
}

export function buildView(board: Board, chosen: Choices, now = Date.now()): View {
  const names =
    board.selectedHosts.some((id) => id !== 'local') || board.items.some((item) => item.hostId !== 'local')
      ? hostNames(board)
      : null
  const bots = botChips(board, names, now)
  // a stored choice whose bot left the board falls back to all, instead of hiding everything
  const picked = bots.find((chip) => chip.key === chosen.bot)
  const bot = picked?.key ?? null
  const needle = searchNeedle(chosen.query ?? '')
  const status = chosen.status ?? null
  const filtered = board.items.filter(
    (i) =>
      (!picked || botKey(i) === picked.key) &&
      (!status || i.status === status) &&
      (!needle ||
        searchMatches(needle, i.number, searchText(i, names?.[i.hostId] ?? i.hostName, board, chosen.read?.[i.key])))
  )
  const shown = filtered.filter((item) => !isSnoozed(item, now))
  const snoozed = filtered
    .filter((item) => isSnoozed(item, now))
    .sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || a.number - b.number || a.key.localeCompare(b.key))
  const { count, oldestAt } = needsYou(shown)
  const waitingBots = new Set(shown.filter((item) => item.status === 'needs_you').map(botKey)).size
  const sections: { status: GroupKey; label: string; items: BotItem[] }[] = [
    ...groupItems(shown),
    ...(snoozed.length ? [{ status: 'snoozed' as const, label: t().snoozedGroup, items: snoozed }] : [])
  ]
  // a search or a pressed tile shows everything it found, whatever the person folded
  const showAll = !!needle || !!status
  const groups = sections.map((group) => {
    const uncapped = showAll || chosen.uncapped.includes(group.status)
    const cap = group.status === 'needs_you' ? NEEDS_YOU_CAP : ROW_CAP
    const older = showAll ? [] : group.items.filter((row) => isOlder(row, chosen.olderDays ?? 0, now))
    const recent = older.length ? group.items.filter((row) => !older.includes(row)) : group.items
    const rows = uncapped ? recent : recent.slice(0, cap)
    return {
      status: group.status,
      label: group.label,
      count: group.items.length,
      open: showAll || chosen.open.includes(group.status),
      rows,
      hidden: recent.length - rows.length,
      canCollapse: !showAll && uncapped && recent.length > cap,
      older,
      olderOpen: (chosen.olderOpen ?? []).includes(group.status)
    }
  })
  const strings = t()
  return {
    headline:
      count === 0
        ? null
        : picked
          ? strings.forBot(botLabel(picked), strings.needYou(count))
          : `${strings.needYou(count)}${waitingBots > 1 ? strings.acrossBots(waitingBots) : ''}`,
    since:
      oldestAt === null
        ? null
        : now - oldestAt < 7 * 86_400_000
          ? strings.oldestFor(ageLabel(oldestAt, now))
          : strings.oldestSince(whenLabel(oldestAt, now)),
    bots,
    bot,
    hostNames: names,
    groups,
    empty: groups.length ? null : needle ? 'search' : board.items.length ? 'filtered' : 'none',
    needle,
    matches: needle ? filtered.length : null
  }
}

/** Whether a cached detail still matches the board item's current open question eventId. */
export function isDetailFresh(detail: Pick<ItemDetail, 'questionEventId'>, item: Pick<BotItem, 'questionId'>): boolean {
  return detail.questionEventId === (item.questionId ?? '')
}

/** Drops cached details whose questionEventId no longer matches the latest board items. */
export function pruneStaleDetails<
  T extends { status: string; detail?: Pick<ItemDetail, 'questionEventId' | 'version'> }
>(details: Record<string, T>, items: readonly Pick<BotItem, 'key' | 'questionId' | 'version'>[]): Record<string, T> {
  const byKey = new Map(items.map((item) => [item.key, item]))
  let changed = false
  const next: Record<string, T> = {}
  for (const [key, entry] of Object.entries(details)) {
    const item = byKey.get(key)
    if (
      !item ||
      ((entry.status === 'ready' || entry.status === 'preview') &&
        entry.detail &&
        !isDetailFresh(entry.detail, item)) ||
      // a preview stands for one version of the row only
      (entry.status === 'preview' && entry.detail?.version !== item.version)
    ) {
      changed = true
      continue
    }
    next[key] = entry
  }
  return changed ? next : details
}

/**
 * The cached details still worth showing once the board changed: those pruneStaleDetails keeps, less
 * any preview its row can no longer vouch for (a host or bot that failed, a host left, no preview).
 */
export function validDetails<T extends { status: string; detail?: Pick<ItemDetail, 'questionEventId' | 'version'> }>(
  details: Record<string, T>,
  board: Pick<Board, 'items' | 'hosts' | 'selectedHosts' | 'failures'>
): Record<string, T> {
  const kept = pruneStaleDetails(details, board.items)
  const byKey = new Map(board.items.map((item) => [item.key, item]))
  const stale = Object.keys(kept).filter(
    (key) => kept[key]!.status === 'preview' && !previewDetail(board, byKey.get(key)!)
  )
  if (!stale.length) return kept
  return Object.fromEntries(Object.entries(kept).filter(([key]) => !stale.includes(key)))
}

/** What a read detail adds to the search of its item: its description, explanation and questions. */
export function detailText(detail: Pick<ItemDetail, 'description' | 'explanation' | 'decisions'>): string {
  return [
    detail.description,
    detail.explanation,
    ...detail.decisions.flatMap((d) => [d.question, ...d.replies.map((r) => r.label)])
  ]
    .filter(Boolean)
    .join('\n')
}

/** What a row says it waits on: the bot's question, else its waits-on note. */
export function askOf(item: BotItem): string | null {
  return item.question ?? (item.waitsOn ? t().waitsOn(item.waitsOn) : null)
}

export const moreLabel = (hidden: number) => t().more(hidden)

/** What a linked pull request needs, worst first: `rank` orders them, `tone` colours the chip. */
export function prSummary(pr: LinkedPr): { label: string; tone: '' | 'danger' | 'success' | 'muted'; rank: number } {
  const labels = t().pr
  if (pr.state === 'open' && pr.checks === 'failure') return { label: labels.failing, tone: 'danger', rank: 0 }
  if (pr.state === 'open' && pr.checks === 'pending') return { label: labels.running, tone: '', rank: 1 }
  if (pr.state === 'open')
    return { label: pr.checks === 'success' ? labels.passed : labels.open, tone: 'success', rank: 2 }
  if (pr.state === 'draft') return { label: labels.draft, tone: '', rank: 3 }
  if (pr.state === null) return { label: `#${pr.number}`, tone: '', rank: 4 }
  return { label: pr.state === 'merged' ? labels.merged : labels.closed, tone: 'muted', rank: 5 }
}

const MORNING_HOUR = 9

function morning(from: number, days: number): number {
  const date = new Date(from)
  date.setDate(date.getDate() + days)
  date.setHours(MORNING_HOUR, 0, 0, 0)
  return date.getTime()
}

/** Tomorrow, next Monday and a week from now, each at nine in the morning, local time. */
export function snoozeChoices(now: number): { label: string; until: number; name: string; when: string }[] {
  const weekday = new Date(now).getDay()
  const toMonday = (8 - weekday) % 7 || 7
  const strings = t().snooze
  const choices = [
    { label: strings.tomorrow, until: morning(now, 1) },
    { label: strings.monday, until: morning(now, toMonday) },
    { label: strings.week, until: morning(now, 7) }
  ]
  // on a Sunday Monday is tomorrow, on a Monday it is a week out: the first name of a day wins
  return choices
    .filter((choice, index) => choices.findIndex((other) => other.until === choice.until) === index)
    .map((choice) => ({ ...choice, name: strings.name(choice.until), when: strings.when(choice.until) }))
}

export const seenValue = (item: BotItem) => item.questionId ?? `${item.status}:${item.createdAt}`

export function readSeen(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}

  const entries = value as Record<string, string>
  const keys = Object.keys(entries)
  // An empty or numeric legacy store already has a local unread baseline.
  return !keys.length || keys.some((key) => /^\d+$/.test(key)) ? { 'seen-host:local:seeded': '1', ...entries } : entries
}

const botPrefix = (hostId: string) => 'seen-bot:' + JSON.stringify(hostId) + ':'
export const botSeenKey = (hostId: string, bot: string) => botPrefix(hostId) + bot + ':seeded'

const hostSeenKey = (id: string) => 'seen-host:' + id + ':seeded'
const seeded = (value: string | undefined) => value === '1' || value === '2'

export function isUnread(item: BotItem, seen: Record<string, string> | null, now: number) {
  return (
    seen !== null &&
    seeded(seen[hostSeenKey(item.hostId)]) &&
    seen[botSeenKey(item.hostId, item.bot)] !== 'pending' &&
    item.status === 'needs_you' &&
    !isSnoozed(item, now) &&
    seen[item.key] !== seenValue(item)
  )
}

export function seedSeen(board: Board, seen: Record<string, string>) {
  const next = { ...seen }
  let changed = false
  const selected = new Set(board.selectedHosts)
  for (const marker of Object.keys(next)) {
    if (!marker.startsWith('seen-host:') || !marker.endsWith(':seeded') || next[marker] === 'inactive') continue
    const id = marker.slice('seen-host:'.length, -':seeded'.length)
    if (selected.has(id)) continue
    next[marker] = 'inactive'
    for (const key of Object.keys(next)) if (key.startsWith(botPrefix(id)) && key.endsWith(':seeded')) delete next[key]
    changed = true
  }
  for (const host of board.hosts) {
    if (!selected.has(host.id) || !host.reachable) continue
    const marker = hostSeenKey(host.id)
    const first = !seeded(next[marker])
    const read = new Set(host.readBots)
    if (first) {
      for (const failure of board.failures)
        if (failure.hostId === host.id && !read.has(failure.bot)) next[botSeenKey(host.id, failure.bot)] = 'pending'
      next[marker] = '2'
      changed = true
    }
    const seedBots = new Set<string>()
    for (const bot of read) {
      const key = botSeenKey(host.id, bot)
      if (!first && next[key] !== 'pending') continue
      seedBots.add(bot)
      delete next[key]
      changed = true
    }
    if (seedBots.size) {
      for (const row of board.items)
        if (row.hostId === host.id && seedBots.has(row.bot) && row.status === 'needs_you')
          next[row.key] = seenValue(row)
    }
  }
  return changed ? next : seen
}

/**
 * The detail a row's own preview gives at once, or null when the row cannot vouch for it: same host,
 * item, version and question as the row, read from a host and bot that answered. Display only: it
 * never enables sending, and `item.show` always follows it.
 */
export function previewDetail(
  board: Pick<Board, 'hosts' | 'selectedHosts' | 'failures'>,
  item: BotItem
): ItemDetail | null {
  const preview = item.preview
  if (
    !preview ||
    item.version === undefined ||
    preview.version !== item.version ||
    preview.questionEventId !== (item.questionId ?? '') ||
    !board.selectedHosts.includes(item.hostId) ||
    board.hosts.find((host) => host.id === item.hostId)?.reachable !== true ||
    board.failures.some((f) => f.hostId === item.hostId && (f.wholeHost || f.bot === item.bot))
  )
    return null
  return {
    hostId: item.hostId,
    hostName: item.hostName,
    key: item.key,
    version: preview.version,
    questionEventId: preview.questionEventId,
    decisions: preview.decisions,
    moreDecisions: preview.moreDecisions,
    explanation: preview.explanation,
    description: preview.description,
    history: []
  }
}

/** A search needle as typed: trimmed, lower case, and inner spaces folded, or '' for none. */
export const searchNeedle = (query: string) => query.trim().replace(/\s+/g, ' ').toLocaleLowerCase()

/**
 * What a search reads of an open item: its title, number, question, waits-on note, bot and host, the
 * description its row carries while the row can vouch for it, and what a detail already read says.
 */
export function searchText(
  item: BotItem,
  hostName = item.hostName,
  board?: Pick<Board, 'hosts' | 'selectedHosts' | 'failures'>,
  read?: string
): string {
  return [
    item.number,
    item.title,
    item.question,
    item.waitsOn,
    board && previewDetail(board, item) ? item.preview?.description : null,
    read,
    ...(item.decisions ?? []).flatMap((d) => [d.question, ...d.replies.map((r) => r.label)]),
    item.bot,
    hostName
  ]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join('\n')
    .toLocaleLowerCase()
}

/** The text cut around each match of the needle, for `<mark>`: an empty needle marks nothing. */
export function highlight(text: string, needle: string): { text: string; hit: boolean }[] {
  if (!needle) return [{ text, hit: false }]
  const parts: { text: string; hit: boolean }[] = []
  const lower = text.toLocaleLowerCase()
  let at = 0
  // lower casing can change a string's length (İ): then the text is shown whole, unmarked
  if (lower.length !== text.length) return [{ text, hit: lower.includes(needle) }]
  for (let found = lower.indexOf(needle); found >= 0; found = lower.indexOf(needle, found + needle.length)) {
    if (found > at) parts.push({ text: text.slice(at, found), hit: false })
    parts.push({ text: text.slice(found, found + needle.length), hit: true })
    at = found + needle.length
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false })
  return parts.length ? parts : [{ text, hit: false }]
}

/** One line of a compressed timeline: an event as it is, or a run folded into one summary line. */
export type TimelineEntry =
  | { kind: 'event'; event: ItemDetail['history'][number] }
  | { kind: 'run'; reason: 'status' | 'source'; who: 'owner' | 'bot'; events: ItemDetail['history'] }

/**
 * The history with runs folded: two or more status moves in a row, or three or more events in a
 * row from the same side (the bot or you). The newest stays first; a run keeps its events to unfold.
 */
export function compressTimeline(history: ItemDetail['history']): TimelineEntry[] {
  const entries: TimelineEntry[] = []
  for (let at = 0; at < history.length;) {
    const first = history[at]!
    let statusEnd = at
    while (statusEnd < history.length && history[statusEnd]!.kind === 'status') statusEnd++
    if (statusEnd - at >= 2) {
      entries.push({ kind: 'run', reason: 'status', who: first.who, events: history.slice(at, statusEnd) })
      at = statusEnd
      continue
    }
    let sourceEnd = at
    while (
      sourceEnd < history.length &&
      history[sourceEnd]!.who === first.who &&
      // a status run starting inside folds on its own
      !(history[sourceEnd]!.kind === 'status' && history[sourceEnd + 1]?.kind === 'status' && sourceEnd > at)
    )
      sourceEnd++
    if (sourceEnd - at >= 3) {
      entries.push({ kind: 'run', reason: 'source', who: first.who, events: history.slice(at, sourceEnd) })
      at = sourceEnd
      continue
    }
    entries.push({ kind: 'event', event: first })
    at++
  }
  return entries
}

/** How the panel folds by default; the person's own unfolding stays as it is across refreshes. */
export type FoldSettings = {
  /** The closed items section starts folded. */
  closed: boolean
  /** Rows untouched for this many days fold under "Older" in their group; 0 never folds them. */
  olderDays: number
  /** Which status groups start open. */
  groups: 'default' | 'needsYou' | 'all' | 'none'
}
export const DEFAULT_FOLDS: FoldSettings = { closed: true, olderDays: 0, groups: 'default' }

/** The settings as stored, each one checked: an unknown or missing value keeps its default. */
export function readFoldSettings(values: { closed?: unknown; olderDays?: unknown; groups?: unknown }): FoldSettings {
  const groups = ['default', 'needsYou', 'all', 'none'].includes(values.groups as string)
    ? (values.groups as FoldSettings['groups'])
    : DEFAULT_FOLDS.groups
  const days = typeof values.olderDays === 'number' && Number.isFinite(values.olderDays) ? values.olderDays : 0
  return {
    closed: typeof values.closed === 'boolean' ? values.closed : DEFAULT_FOLDS.closed,
    olderDays: Math.max(0, Math.min(365, Math.round(days))),
    groups
  }
}

/** The status groups open before the person unfolds or folds any. */
export function openGroups(settings: FoldSettings): GroupKey[] {
  switch (settings.groups) {
    case 'needsYou':
      return ['needs_you']
    case 'all':
      return ['needs_you', 'in_progress', 'waiting', 'planned', 'snoozed']
    case 'none':
      return []
    default:
      return DEFAULT_OPEN
  }
}

/** Whether a row counts as older under the settings: untouched for `olderDays` full days. */
export function isOlder(item: Pick<BotItem, 'lastActivityAt' | 'createdAt'>, olderDays: number, now: number) {
  return olderDays > 0 && now - (item.lastActivityAt ?? item.createdAt) >= olderDays * 86_400_000
}

/**
 * Whether a closed item closed today, by the closing time Orca recorded. Without one it may have closed today
 * or long before its last activity: 'unsure' when that activity is today, else not today.
 */
export function closedTodayOf(
  row: { closedAt?: number | null; lastActivityAt?: number },
  startOfToday: number
): boolean | 'unsure' {
  if (typeof row.closedAt === 'number') return row.closedAt >= startOfToday
  return (row.lastActivityAt ?? 0) >= startOfToday ? 'unsure' : false
}

/** One tile at the top of the board: a count of one status, pressed to show only that status. */
export type KpiTile = { key: ItemStatus | 'closedToday'; label: string; count: number | null; partial: boolean }

/**
 * The counts on top of the board: the open statuses from the worker's counts (else counted from the
 * rows), and the items known to have closed today among those already read, or null while none were read.
 */
export function kpiTiles(
  board: Pick<Board, 'counts' | 'items' | 'truncated'>,
  closed: { items: { lastActivityAt?: number; closedAt?: number | null }[]; complete: boolean } | null,
  now: number
): KpiTile[] {
  const counted = (status: ItemStatus) => board.items.filter((row) => row.status === status).length
  const counts = board.counts
  const startOfToday = new Date(new Date(now).toDateString()).getTime()
  const strings = t()
  // a row with no closing time may have closed today, or long before its last activity: not counted, but it
  // leaves the count short of certain
  const closedToday = closed?.items.filter((row) => closedTodayOf(row, startOfToday) === true)
  const unsure = closed?.items.some((row) => closedTodayOf(row, startOfToday) === 'unsure')
  const open = (key: ItemStatus, value: number | undefined): KpiTile => ({
    key,
    label: strings.status[key],
    count: value ?? counted(key),
    partial: !!board.truncated
  })
  return [
    open('needs_you', counts?.needsYou),
    open('in_progress', counts?.inProgress),
    open('waiting', counts?.waiting),
    open('planned', counts?.planned),
    {
      key: 'closedToday',
      label: strings.panel.closedToday,
      count: closedToday ? closedToday.length : null,
      partial: !!closed && (!closed.complete || !!unsure)
    }
  ]
}

/** The workers a row shows live: running ones first, then by id, so a refresh never reorders the chips. */
export function workerChips(item: Pick<BotItem, 'workers'>): { id: string; label: string; running: boolean }[] {
  return (item.workers ?? [])
    .map((worker) => ({
      id: worker.id,
      label: worker.title ?? worker.id,
      running: ['working', 'running'].includes(worker.state ?? '')
    }))
    .sort((a, b) => Number(b.running) - Number(a.running) || a.id.localeCompare(b.id))
}

/** What the row says of an action the worker still watches: sent, being confirmed, or past its time. */
export function pendingOf(
  board: Pick<Board, 'pendingActions'>,
  item: Pick<BotItem, 'hostId' | 'bot' | 'number'>
): NonNullable<Board['pendingActions']>[number] | null {
  return (
    board.pendingActions?.find(
      (action) => action.hostId === item.hostId && action.bot === item.bot && action.itemNumber === item.number
    ) ?? null
  )
}
