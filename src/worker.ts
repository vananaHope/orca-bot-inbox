// The plugin's worker: reads every bot's open items through the `orca` CLI, since no host method
// lists them, and keeps reading them while Orca runs, to count what waits on you in the status bar
// and notify what newly does. Only an explicit panel request can send a handoff.
import type { OrcaWorkerApi } from 'orca/worker'
import { isSnoozed, itemKey, toBotItem } from './items.ts'
import { toItemDetail } from './detail.ts'
import { resolveLanguage, setLanguage, t } from './i18n.ts'
import type { Board, BotItem, HostInfo, ItemDetail } from './protocol.ts'
import { botAvatars } from './server/avatars.ts'
import { CommandError, parseJsonErrorEnvelope, run } from './server/exec.ts'

/** Pages of 100, the CLI's maximum; a bot past this many open items is cut short. */
const PAGE = 100
const MAX_PAGES = 5
const PARALLEL = 3

type Runner = (args: string[], timeoutMs?: number) => Promise<string>

const orcaCli: Runner = (args, timeoutMs) => run('orca', args, undefined, timeoutMs)

type Envelope<T> = { ok?: boolean; result?: T; error?: { code?: string; message?: string } }

async function cli<T>(runner: Runner, args: string[], host = LOCAL): Promise<T> {
  const parsed = JSON.parse(await runner([...args, '--json'], host.id === 'local' ? undefined : 10_000)) as Envelope<T>
  if (parsed.ok === false || parsed.result === undefined) {
    const message = parsed.error?.message ?? 'no result'
    throw new CommandError(message, { errorCode: parsed.error?.code, errorMessage: parsed.error?.message })
  }
  return parsed.result
}

function extractCliError(failure: unknown): { code: string; message: string; combined: string } {
  if (failure instanceof CommandError) {
    const parsed = parseJsonErrorEnvelope(failure.stdout) ?? parseJsonErrorEnvelope(failure.stderr)
    const code = failure.errorCode ?? parsed?.code ?? ''
    const message = failure.errorMessage ?? parsed?.message ?? failure.message
    return {
      code,
      message,
      combined: [code, message, failure.stderr, failure.stdout].filter(Boolean).join(' ')
    }
  }
  const raw = failure instanceof Error ? failure.message : String(failure)
  const parsed = parseJsonErrorEnvelope(raw)
  const code = parsed?.code ?? ''
  const message = parsed?.message ?? raw
  return { code, message, combined: [code, message].filter(Boolean).join(' ') }
}

const LOCAL: HostInfo = { id: 'local', name: 'local' }
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function discoverHosts(runner: Runner) {
  const [machine, environments] = await Promise.allSettled([
    cli<{ hosts: { id: string; machineName?: string }[] }>(runner, ['host', 'list']),
    cli<{ environments: { id: string; name?: string }[] }>(runner, ['environment', 'list'])
  ])
  const name = machine.status === 'fulfilled' && machine.value.hosts?.find((h) => h.id === 'local')?.machineName
  const hosts: HostInfo[] = [{ id: 'local', name: name || 'local' }]
  if (environments.status === 'rejected') return { hosts, error: messageOf(environments.reason) }
  if (!Array.isArray(environments.value?.environments)) return { hosts, error: 'Invalid Orca environment list' }
  for (const { id, name } of environments.value.environments) {
    if (typeof id === 'string' && id.trim() === id && id && !id.startsWith('-') && !hosts.some((h) => h.id === id))
      hosts.push({ id, name: name || id })
  }
  return { hosts, error: null }
}

export function selectHosts(hosts: HostInfo[], ids: unknown, strict: boolean): string[] {
  if (strict && !Array.isArray(ids)) throw new Error('Expected a list of host IDs')
  const selected = new Set<string>()
  for (const id of Array.isArray(ids) ? ids : []) {
    if (hosts.some((h) => h.id === id)) selected.add(id)
    else if (strict) throw new Error('Unknown Orca host')
  }
  return selected.size ? [...selected] : ['local']
}

function environmentArgs(host: HostInfo): string[] {
  return host.id === 'local' ? [] : ['--environment', host.id]
}

function showArgs(host: HostInfo, number: number): string[] {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid item number')
  return ['bot', 'item', 'show', String(number), ...environmentArgs(host)]
}

async function botNames(runner: Runner, host: HostInfo): Promise<string[]> {
  const { bots } = await cli<{ bots?: { name?: unknown; server?: unknown }[] }>(
    runner,
    ['bot', 'list', ...environmentArgs(host)],
    host
  )
  return (bots ?? []).flatMap((bot) =>
    typeof bot.name === 'string' && (host.id !== 'local' || !bot.server) ? [bot.name] : []
  )
}

async function openItems(runner: Runner, bot: string, host: HostInfo): Promise<{ items: BotItem[]; cut: boolean }> {
  const items: BotItem[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const args = ['bot', 'item', 'list', ...environmentArgs(host), '--bot', bot, '--limit', String(PAGE)]
    if (cursor) args.push('--cursor', cursor)
    const result = await cli<{ items?: unknown[]; nextCursor?: unknown }>(runner, args, host)
    for (const raw of result.items ?? []) {
      const item = toBotItem(bot, raw as Parameters<typeof toBotItem>[1], Date.now(), host.id, host.name)
      if (item) items.push(item)
    }
    cursor = typeof result.nextCursor === 'string' ? result.nextCursor : null
    if (!cursor) break
  }
  return { items, cut: cursor !== null }
}

async function loadHost(
  host: HostInfo,
  runner: Runner = orcaCli,
  avatars: (names: string[]) => Promise<Board['avatars']> = botAvatars
) {
  const names = await botNames(runner, host)
  const items: BotItem[] = []
  const failures: Board['failures'] = []
  let readError: string | undefined
  for (let at = 0; at < names.length; at += PARALLEL) {
    await Promise.all(
      names.slice(at, at + PARALLEL).map((bot) =>
        openItems(runner, bot, host).then(
          (found) => {
            items.push(...found.items)
            if (found.cut) failures.push({ hostId: host.id, bot, reason: t().cutAt(PAGE * MAX_PAGES) })
          },
          (error: unknown) => {
            readError = messageOf(error)
            failures.push({ hostId: host.id, bot, reason: readError })
          }
        )
      )
    )
  }
  return { items, failures, readError, avatars: host.id === 'local' ? await avatars(names).catch(() => ({})) : {} }
}

export async function loadBoard(
  runner: Runner = orcaCli,
  avatars = botAvatars,
  hosts: HostInfo[] = [LOCAL],
  selectedHosts = ['local']
): Promise<Board> {
  const selected = selectedHosts.map((id) => hosts.find((h) => h.id === id)!)
  const results = await Promise.allSettled(selected.map((host) => loadHost(host, runner, avatars)))
  const board: Board = {
    hosts: hosts.map((h) => ({ ...h })),
    selectedHosts,
    items: [],
    failures: [],
    avatars: {},
    loadedAt: Date.now(),
    snoozedHere: []
  }
  results.forEach((result, i) => {
    const host = board.hosts.find((h) => h.id === selected[i]!.id)!
    if (result.status === 'fulfilled') {
      board.items.push(...result.value.items)
      board.failures.push(...result.value.failures)
      Object.assign(board.avatars, result.value.avatars)
      const error = result.value.readError
      host.reachable = error === undefined
      if (error !== undefined) host.error = error
    } else {
      host.reachable = false
      host.error = messageOf(result.reason)
      board.failures.push({ hostId: host.id, bot: host.name, reason: host.error, wholeHost: true })
    }
  })
  return board
}

export async function readSelectedBoard(
  runner: Runner,
  storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>,
  avatars = botAvatars,
  selection?: { ids: unknown }
) {
  const { hosts, error } = await discoverHosts(runner)
  const stored = await storage.get('selectedHosts')
  const ids = selectHosts(hosts, selection ? selection.ids : stored, !!selection)
  if (selection || (!error && stored != null && JSON.stringify(stored) !== JSON.stringify(ids)))
    await storage.set('selectedHosts', ids)
  const board = await loadBoard(runner, avatars, hosts, ids)
  if (error) board.failures.push({ hostId: 'local', bot: 'Orca environments', reason: error })
  return board
}

export async function showItem(runner: Runner, number: number, host = LOCAL): Promise<ItemDetail> {
  const detail = toItemDetail(await cli(runner, showArgs(host, number), host))
  return { ...detail, hostId: host.id, hostName: host.name, key: itemKey(host.id, number) }
}

/** One question of the item and the reply the person chose or wrote for it. */
export type Answer = { question: string; reply: string }

const MAX_REPLY = 1000
// control characters would break the bot's reading of the message, or pass for a new line of it
const clean = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()

/** The message the bot reads in the item's chat: whose answer it is, to what, and what to do with it. */
export function answerBody(number: number, title: string, answers: readonly Answer[]): string {
  return t().answerBody(number, title, answers)
}

export type AnswerResult = {
  sent: boolean
  stale?: boolean
  reason?: string
  error?: string
  question?: string
  deliveryOnly?: boolean
}

/**
 * Sends the person's answer into the chat that owns the item via `orca orchestration send --type handoff`:
 * Orca's CLI has no owner-answer write command, so this delivers a wake message to the bot while the
 * item stays honestly in `needs_you` until Orca itself records an update.
 * The item is read again first, and sending is refused if the open question changed since the panel drew it.
 */
export async function answerItem(
  runner: Runner,
  number: number,
  answers: readonly Answer[],
  alreadyAnswered: string | null = null,
  expectedQuestionEventId?: string | null,
  env: NodeJS.ProcessEnv = process.env,
  host = LOCAL
): Promise<AnswerResult> {
  const given = answers
    .map((answer) => ({ question: clean(answer.question), reply: clean(answer.reply).slice(0, MAX_REPLY) }))
    .filter((answer) => answer.reply)
  if (!given.length) return { sent: false, reason: t().pickAnAnswer, error: t().pickAnAnswer }
  const { item } = await cli<{
    item?: { status?: unknown; title?: unknown; owner?: { name?: unknown }; question?: { eventId?: unknown } | null }
  }>(runner, showArgs(host, number), host)
  const bot = item?.owner?.name
  if (item?.status !== 'needs_you' || typeof bot !== 'string')
    return { sent: false, reason: t().noLongerNeedsYou, error: t().noLongerNeedsYou }
  const question = typeof item.question?.eventId === 'string' ? item.question.eventId : ''
  if (
    (host.id !== 'local' && (!question || expectedQuestionEventId === undefined)) ||
    (expectedQuestionEventId !== undefined && (expectedQuestionEventId ?? '') !== question)
  ) {
    const message = t().questionChanged
    return { sent: false, stale: true, reason: message, error: message }
  }
  if (question && question === alreadyAnswered) {
    const message = t().alreadyAnswered(bot)
    return { sent: false, reason: message, error: message }
  }
  const title = typeof item.title === 'string' ? item.title : ''
  const args = [
    'orchestration',
    'send',
    ...(env.ORCA_AGENT_SESSION_ID?.trim() ? [] : ['--from', 'plugin:bot-inbox']),
    ...(host.id === 'local' ? [] : ['--on', host.id]),
    '--to',
    `bot:${bot}`,
    '--type',
    'handoff',
    '--item',
    String(number),
    '--subject',
    t().answerSubject(number),
    '--body',
    answerBody(number, title, given)
  ]
  try {
    await cli(runner, args, host)
  } catch (failure) {
    const info = extractCliError(failure)
    const cause = info.code && !info.message.includes(info.code) ? `${info.code}: ${info.message}` : info.message
    const message = t().sendFailedOpenChat(cause)
    return { sent: false, reason: message, error: message }
  }
  return { sent: true, question, deliveryOnly: true }
}

type OpenWorkspace = (workspaceId: string) => Promise<unknown>

export type OpenChatResult = {
  opened: boolean
  reason?: string
  code?: 'closed' | 'missing_bot' | 'permission' | 'cli_error' | 'gone'
}

const normalizeSessionId = (id: string) => id.replace(/^chat:/, '').replace(/^orca_session_id:/, '')

const PERMISSION_ERROR = /permission|denied|forbidden|unauthori|refus|fenced|consent/i
const CLOSED_CHAT_CODE = /^(?:chat_closed|chat_not_found)$/i
const CLOSED_CHAT_MESSAGE =
  /\b(?:has no open chat|no open chat|unknown chat|closed chat|archived chat)\b|\bchat\s+(?:is\s+)?(?:closed|archived|not open|not found|no longer open)\b|\bcannot\s+(?:re)?open\s+(?:a\s+)?closed\s+chat\b/i

function isClosedChatError(info: { code: string; message: string }): boolean {
  return CLOSED_CHAT_CODE.test(info.code) || CLOSED_CHAT_MESSAGE.test(info.message)
}

async function openWorkspaceFallback(
  runner: Runner,
  open: OpenWorkspace,
  chatId: string,
  bot: string
): Promise<boolean> {
  try {
    const { agents } = await cli<{ agents?: { orcaSessionId?: unknown; worktreeId?: unknown; workspace?: unknown }[] }>(
      runner,
      ['agent', 'list']
    )
    const byChat = chatId
      ? agents?.find(
          (agent) => typeof agent.orcaSessionId === 'string' && normalizeSessionId(agent.orcaSessionId) === chatId
        )?.worktreeId
      : undefined
    const byBot =
      typeof byChat !== 'string' && bot ? agents?.find((agent) => agent.workspace === bot)?.worktreeId : undefined
    const workspaceId = typeof byChat === 'string' ? byChat : byBot
    if (typeof workspaceId !== 'string') return false
    await open(workspaceId)
    return true
  } catch {
    return false
  }
}

/**
 * Opens the exact bot chat tab via `orca bot chats open <chatId> --bot <bot> --focus` first,
 * falling back to opening the workspace only when the chat is closed or no chatId is available.
 */
export async function openChat(
  runner: Runner,
  open: OpenWorkspace,
  chatId?: string | null,
  bot?: string
): Promise<OpenChatResult> {
  const rawChatId = typeof chatId === 'string' ? chatId.trim() : ''
  const target = rawChatId ? normalizeSessionId(rawChatId) : ''
  const ownerBot = typeof bot === 'string' ? bot.trim() : ''

  if (target && ownerBot) {
    try {
      const reopened = await cli<{ chatId?: unknown; focused?: unknown }>(runner, [
        'bot',
        'chats',
        'open',
        target,
        '--bot',
        ownerBot,
        '--focus'
      ])
      if (typeof reopened?.chatId === 'string' && reopened.focused === true) return { opened: true }
      return { opened: false, code: 'cli_error', reason: t().chatCliFailed('unexpected response') }
    } catch (failure) {
      const info = extractCliError(failure)
      if (PERMISSION_ERROR.test(info.code) || PERMISSION_ERROR.test(info.combined)) {
        const cause = info.code && !info.message.includes(info.code) ? `${info.code}: ${info.message}` : info.message
        return { opened: false, code: 'permission', reason: t().chatPermissionDenied(cause) }
      }
      if (isClosedChatError(info)) {
        if (await openWorkspaceFallback(runner, open, target, ownerBot))
          return { opened: true, code: 'closed', reason: t().chatClosedOpenedWorkspace }
        return { opened: false, code: 'closed', reason: t().chatClosed }
      }
      const cause = info.code && !info.message.includes(info.code) ? `${info.code}: ${info.message}` : info.message
      return { opened: false, code: 'cli_error', reason: t().chatCliFailed(cause) }
    }
  }

  if (!target && ownerBot) {
    if (await openWorkspaceFallback(runner, open, '', ownerBot)) return { opened: true }
    return { opened: false, code: 'gone', reason: t().chatGone }
  }

  if (target && !ownerBot) {
    if (await openWorkspaceFallback(runner, open, target, '')) return { opened: true }
    return { opened: false, code: 'missing_bot', reason: t().chatMissingBot }
  }

  return { opened: false, code: 'gone', reason: t().chatGone }
}

/** Snoozes kept by this plugin, by item number, with the time each one ends. */
export type Snoozes = Record<string, number>

/** This panel's snoozes on top of Orca's: the later date holds, an ended one is ignored. */
export function withSnoozes(board: Board, snoozes: Snoozes, now: number): Board {
  const snoozedHere: string[] = []
  const items = board.items.map((item) => {
    const until = snoozes[item.key]
    if (typeof until !== 'number' || until <= now) return item
    snoozedHere.push(item.key)
    return { ...item, snoozedUntil: Math.max(until, item.snoozedUntil ?? 0) }
  })
  return { ...board, items, snoozedHere }
}

/** Answers sent from this panel, by item number: the question they answered and when they left. */
export type Answered = Record<string, { question: string; at: number }>

/**
 * Marks items whose current question already received a handoff message from this panel without
 * hiding them from `needs_you`: the item stays honestly in `needs_you` until Orca itself moves it
 * or replaces its question.
 */
export function withAnswers(board: Board, answered: Answered): Board {
  const items = board.items.map((item) => {
    const sent = answered[item.key]
    if (!sent || item.status !== 'needs_you' || item.questionId === null || sent.question !== item.questionId)
      return item
    return {
      ...item,
      answeredAt: sent.at
    }
  })
  return { ...board, items }
}

/** What waits on you now: the items that ask for you, less those set aside. */
export function waitingOnYou(board: Board, now: number): BotItem[] {
  return board.items.filter((item) => item.status === 'needs_you' && !isSnoozed(item, now))
}

/** The status bar item: a count you can read at a glance, coloured only when something waits. */
export function attentionLine(
  waiting: readonly BotItem[],
  unread: readonly string[] = []
): {
  text: string
  tone: 'neutral' | 'warning'
  tooltip: string
} {
  const bots = new Set(waiting.map((item) => JSON.stringify([item.hostId, item.bot]))).size
  // a bot that could not be read may hold more: the count says it is a floor
  const partial = unread.length ? '+' : ''
  const missing = unread.length ? `\n${t().unreadable(unread)}` : ''
  if (!waiting.length) return { text: `Bots 0${partial}`, tone: 'neutral', tooltip: t().tooltipNothing(missing) }
  return {
    text: `Bots ${waiting.length}${partial}`,
    tone: 'warning',
    tooltip: t().tooltipWaiting(t().needYou(waiting.length), bots > 1 ? t().acrossBots(bots) : '', missing)
  }
}

/** The status bar item when no read succeeds: it says so instead of keeping a count it cannot vouch for. */
export const failedLine = (reason: string) => ({
  text: 'Bots !',
  tone: 'neutral' as const,
  tooltip: t().tooltipFailed(reason)
})

const hostOfKey = (key: string) => (key.includes(':') ? key.slice(0, key.lastIndexOf(':')) : 'local')

/** What newly waits on you since the last read; the first read only sets what is already known. */
export function arrivals(known: ReadonlyMap<string, string> | null, waiting: readonly BotItem[]): BotItem[] {
  return known === null ? [] : waiting.filter((item) => !known.has(item.key))
}

/**
 * What the next read compares against: what waits now, plus what an unreadable bot had, so its
 * items do not all read as new once it answers again.
 */
export function nextKnown(
  known: ReadonlyMap<string, string> | null,
  waiting: readonly BotItem[],
  failures: Board['failures']
): Map<string, string> {
  const next = new Map(waiting.map((item) => [item.key, item.bot] as const))
  for (const [key, bot] of known ?? []) {
    const hostId = hostOfKey(key)
    if (failures.some((f) => f.hostId === hostId && (f.wholeHost || f.bot === bot))) next.set(key, bot)
  }
  return next
}

/** One notification for one arrival, a single summary for several. */
export function notificationOf(items: readonly BotItem[]): { title: string; body: string } | null {
  if (!items.length) return null
  if (items.length === 1) return { title: t().notifyOne(items[0]!.bot), body: `${items[0]!.number} ${items[0]!.title}` }
  const bots = [...new Set(items.map((item) => item.bot))]
  return { title: t().notifyMany(items.length), body: bots.join(', ') }
}

/** What a read changed, without the time it was made: a panel hears of a change, not of every read. */
const fingerprint = (board: Board) =>
  JSON.stringify([board.hosts, board.selectedHosts, board.items, board.failures, board.snoozedHere])

/** Shows this plugin's panel: no host method does, so the CLI opens it by the key Orca gave the plugin. */
async function openPanel(runner: Runner): Promise<void> {
  const { plugins } = await cli<{ plugins?: { pluginKey?: unknown }[] }>(runner, ['plugin', 'list'])
  const key = plugins?.map((plugin) => plugin.pluginKey).find((k) => typeof k === 'string' && k.endsWith('.bot-inbox'))
  if (typeof key === 'string') await runner(['plugin', 'open', key, '--panel', 'bot-inbox', '--json'])
}

const POLL_MS = 45_000
/** An agent's status moves in bursts: one read once the burst settles. */
const SETTLE_MS = 3_000
const FRESH_MS = 15_000
const SNOOZES_KEY = 'snoozes'
const ANSWERS_KEY = 'answers'
const STATUS_ITEM = 'needs-you'

export default function activate(orca: OrcaWorkerApi): void {
  let latest: Board | null = null
  // as the CLI read it: a snooze removed must not keep the date it put on the item
  let latestRead: Board | null = null
  let shown = ''
  let known: Map<string, string> | null = null
  // two panels, the timer, or a timed-out request retried, share the read already running
  let inFlight: Promise<Board> | null = null

  async function answered(): Promise<Answered> {
    const stored = await orca.storage.get(ANSWERS_KEY)
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Answered) : {}
  }

  async function snoozes(): Promise<Snoozes> {
    const stored = await orca.storage.get(SNOOZES_KEY).catch(() => null)
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Snoozes) : {}
  }

  /** Applies the snoozes, updates the count, notifies what is new, and tells the panels of a change. */
  async function publish(raw: Board): Promise<Board> {
    const now = Date.now()
    latestRead = raw
    const board = withAnswers(withSnoozes(raw, await snoozes(), now), await answered().catch(() => ({})))
    latest = board
    const waiting = waitingOnYou(board, now)
    const unread = board.failures.map((failure) => failure.bot)
    const allUnavailable = board.selectedHosts.every((id) => board.failures.some((f) => f.hostId === id && f.wholeHost))
    const line = allUnavailable
      ? failedLine(board.failures.map((f) => f.reason).join(', '))
      : attentionLine(waiting, unread)
    await orca.host.call('statusBar.update', { id: STATUS_ITEM, ...line }).catch(() => undefined)
    const note = notificationOf(arrivals(known, waiting))
    known = nextKnown(known, waiting, board.failures)
    if (note) await orca.host.call('notifications.show', note).catch(() => undefined)
    const print = fingerprint(board)
    if (print !== shown) {
      shown = print
      orca.panels.post('board.changed', board)
    }
    return board
  }

  // Serialize reads and storage mutations so an earlier poll cannot overwrite a newer selection.
  let pending: Promise<unknown> = Promise.resolve()
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = pending.then(work)
    pending = task.catch(() => undefined)
    return task
  }
  async function refresh(selection?: { ids: unknown }) {
    return publish(await readSelectedBoard(orcaCli, orca.storage, botAvatars, selection))
  }
  async function resolveHost(id: string = 'local') {
    if (id === 'local') return latest?.hosts.find((h) => h.id === id) ?? LOCAL
    const { hosts } = await discoverHosts(orcaCli)
    const host = hosts.find((h) => h.id === id)
    if (!host) throw new Error('Unknown Orca host')
    return host
  }
  function read(): Promise<Board> {
    inFlight ??= enqueue(() => refresh()).finally(() => {
      inFlight = null
    })
    return inFlight
  }

  const log = (error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error)
    orca.log(`read failed: ${reason}`)
    void orca.host.call('statusBar.update', { id: STATUS_ITEM, ...failedLine(reason) }).catch(() => undefined)
  }
  // the Language setting picks the strings the worker writes (deadlines, status bar, notifications,
  // answers to bots): read it before the first read, and read the bots again when it changes
  const applyLanguage = async () =>
    setLanguage(resolveLanguage(await orca.settings.get('language').catch(() => undefined)))
  void applyLanguage()
    .then(() => read())
    .catch(log)
  orca.settings.onDidChange(() => {
    void applyLanguage()
      .then(() => read())
      .catch(log)
  })
  setInterval(() => void read().catch(log), POLL_MS)
  let settle: ReturnType<typeof setTimeout> | undefined
  orca.events.on('agent.status.changed', () => {
    clearTimeout(settle)
    settle = setTimeout(() => void read().catch(log), SETTLE_MS)
  })

  orca.commands.register('bot-inbox.open', () => openPanel(orcaCli))
  orca.panels.handle('board.load', () => (latest && Date.now() - latest.loadedAt < FRESH_MS ? latest : read()))
  orca.panels.handle('hosts.select', ({ hostIds }) => enqueue(() => refresh({ ids: hostIds })))
  orca.panels.handle('item.answer', ({ number, answers, expectedQuestionEventId, hostId }) =>
    enqueue(async () => {
      const host = await resolveHost(hostId)
      const key = itemKey(host.id, number)
      const sent = await answered()
      const result = await answerItem(
        orcaCli,
        number,
        answers,
        sent[key]?.question ?? null,
        expectedQuestionEventId,
        process.env,
        host
      )
      if (result.stale) {
        await refresh().catch(log)
        return result
      }
      if (result.sent && result.question) {
        // Prune only hosts with a complete snapshot. Offline and unselected hosts keep their receipts.
        if (latestRead) {
          const complete = new Set(latestRead.selectedHosts)
          for (const failure of latestRead.failures) complete.delete(failure.hostId)
          const questions = new Map(latestRead.items.map((item) => [item.key, item.questionId]))
          for (const [storedKey, receipt] of Object.entries(sent)) {
            if (
              latestRead.loadedAt > receipt.at &&
              complete.has(hostOfKey(storedKey)) &&
              questions.get(storedKey) !== receipt.question
            )
              delete sent[storedKey]
          }
        }
        sent[key] = { question: result.question, at: Date.now() }
        await orca.storage.set(ANSWERS_KEY, sent)
        if (latestRead) await publish(latestRead)
      }
      // the bot picks it up within seconds: read again soon to reflect any real Orca status transition
      if (result.sent) setTimeout(() => void read().catch(log), SETTLE_MS)
      return result
    })
  )
  orca.panels.handle('item.snooze', ({ number, until, hostId }) =>
    enqueue(async () => {
      const host = await resolveHost(hostId)
      const key = itemKey(host.id, number)
      if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid item number')
      const now = Date.now()
      // ended snoozes are dropped as the next one is written, so the store never grows
      const kept = Object.fromEntries(Object.entries(await snoozes()).filter(([, end]) => end > now))
      if (until === null || until <= now) {
        delete kept[key]
        // brought back by hand, it is no news: only a snooze reaching its day notifies
        known?.set(key, latestRead?.items.find((item) => item.key === key)?.bot ?? '')
      } else kept[key] = until
      await orca.storage.set(SNOOZES_KEY, kept)
      return latestRead ? publish(latestRead) : refresh()
    })
  )
  orca.panels.handle('item.show', async ({ number, hostId }) => showItem(orcaCli, number, await resolveHost(hostId)))
  orca.panels.handle('chat.open', async ({ chatId, bot, hostId }) => {
    const host = await resolveHost(hostId)
    const open = (workspaceId: string) => orca.host.call('workspace.open', { workspaceId })
    return host.id === 'local'
      ? openChat(orcaCli, open, chatId, bot)
      : openRemoteChat(host.id, bot, () => orca.host.call('workspace.list'), open)
  })
  orca.panels.handle('item.focus', async (request) => {
    const host = await resolveHost(request.hostId)
    orca.panels.post('item.focus', { ...request, hostId: host.id, open: request.open ?? [] })
    return { posted: true }
  })
}

export async function openRemoteChat(
  hostId: string,
  bot: string | undefined,
  list: () => Promise<{ workspaces: { id: string; hostId: string | null; name: string }[] }>,
  open: OpenWorkspace
): Promise<OpenChatResult> {
  try {
    const matches = (await list()).workspaces.filter((w) => w.hostId === `runtime:${hostId}` && w.name === bot)
    if (matches.length !== 1)
      return {
        opened: false,
        code: 'gone',
        reason: t().chatCliFailed(`Expected one workspace for ${bot ?? '?'} on ${hostId}, found ${matches.length}`)
      }
    await open(matches[0]!.id)
    return { opened: true }
  } catch (error) {
    const reason = messageOf(error)
    return PERMISSION_ERROR.test(reason)
      ? { opened: false, code: 'permission', reason: t().chatPermissionDenied(reason) }
      : { opened: false, code: 'cli_error', reason: t().chatCliFailed(reason) }
  }
}
