// What the panel draws, computed from the board and the person's choices, with no DOM: tested in Node.
import { botKey, ageLabel, groupItems, isSnoozed, needsYou, whenLabel } from '../items'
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
}

export type View = {
  headline: string | null
  since: string | null
  bots: BotChip[]
  bot: string | null
  /** What each host is called, or null while only this computer is read and no badge is needed. */
  hostNames: Record<string, string> | null
  groups: GroupView[]
  empty: 'none' | 'filtered' | null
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
  const filtered = picked ? board.items.filter((i) => botKey(i) === picked.key) : board.items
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
  const groups = sections.map((group) => {
    const uncapped = chosen.uncapped.includes(group.status)
    const cap = group.status === 'needs_you' ? NEEDS_YOU_CAP : ROW_CAP
    const rows = uncapped ? group.items : group.items.slice(0, cap)
    return {
      status: group.status,
      label: group.label,
      count: group.items.length,
      open: chosen.open.includes(group.status),
      rows,
      hidden: group.items.length - rows.length,
      canCollapse: uncapped && group.items.length > cap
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
    empty: groups.length ? null : board.items.length ? 'filtered' : 'none'
  }
}

/** Whether a cached detail still matches the board item's current open question eventId. */
export function isDetailFresh(detail: Pick<ItemDetail, 'questionEventId'>, item: Pick<BotItem, 'questionId'>): boolean {
  return detail.questionEventId === (item.questionId ?? '')
}

/** Drops cached details whose questionEventId no longer matches the latest board items. */
export function pruneStaleDetails<T extends { status: string; detail?: Pick<ItemDetail, 'questionEventId'> }>(
  details: Record<string, T>,
  items: readonly Pick<BotItem, 'key' | 'questionId'>[]
): Record<string, T> {
  const byKey = new Map(items.map((item) => [item.key, item]))
  let changed = false
  const next: Record<string, T> = {}
  for (const [key, entry] of Object.entries(details)) {
    const item = byKey.get(key)
    if (!item || (entry.status === 'ready' && entry.detail && !isDetailFresh(entry.detail, item))) {
      changed = true
      continue
    }
    next[key] = entry
  }
  return changed ? next : details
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
