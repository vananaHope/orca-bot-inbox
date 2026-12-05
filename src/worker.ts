// The plugin's worker: reads every bot's open items through the `orca` CLI, since no host method
// lists them, and keeps reading them while Orca runs, to count what waits on you in the status bar
// and notify what newly does. Only an explicit panel request can send a handoff.
import { bridgeBoard, isBoard, POST_BYTES } from './server/bridge.ts'
import { untilAborted } from './server/abort.ts'
import { closedCatalog, closedQuery } from './server/closed.ts'
import { randomUUID } from 'node:crypto'
import {
  WebhookStore,
  WebhookFailure,
  actionPayload,
  deliver,
  redactUrls,
  UnknownDelivery,
  validateIdentity,
  buildWebhookSetupCommand
} from './server/webhooks.ts'
import { pendingTracker } from './server/pending.ts'
import type { PluginRequests, PluginRequestInput, PluginRequestOutput } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { botKey, isSnoozed, itemKey, parseInboxItem } from './items.ts'
import { plainText, toItemDetail } from './detail.ts'
import { resolveLanguage, setLanguage, t } from './i18n.ts'
import type { ActionInput, Board, BotItem, InboxItem, HostInfo, ItemDetail } from './protocol.ts'
import { hostPoller, serialQueue } from './server/polling.ts'
import { botAvatars } from './server/avatars.ts'
import { CommandError, parseJsonErrorEnvelope, run } from './server/exec.ts'

/** Pages of 100, the CLI's maximum; a bot past this many open items is cut short. */
const PAGE = 100
const MAX_PAGES = 5
const PARALLEL = 3

type Runner = (args: string[], timeoutMs?: number, signal?: AbortSignal) => Promise<string>

const orcaCli: Runner = (args, timeoutMs, signal) => run('orca', args, undefined, timeoutMs, signal)

type Envelope<T> = { ok?: boolean; result?: T; error?: { code?: string; message?: string } }

async function cli<T>(runner: Runner, args: string[], host = LOCAL): Promise<T> {
  let parsed: Envelope<T>
  try {
    parsed = JSON.parse(await runner([...args, '--json'], host.id === 'local' ? undefined : 8000))
  } catch (e) {
    if (e instanceof CommandError) {
      const envelope = parseJsonErrorEnvelope(e.stdout) ?? parseJsonErrorEnvelope(e.stderr)
      throw new CommandError(redactUrls(e), {
        errorCode: e.errorCode ?? envelope?.code,
        errorMessage: redactUrls(e.errorMessage ?? envelope?.message ?? e.message),
        stdout: redactUrls(e.stdout),
        stderr: redactUrls(e.stderr)
      })
    }
    throw new Error(redactUrls(e))
  }
  if (parsed.ok === false || parsed.result === undefined) {
    const message = redactUrls(parsed.error?.message ?? 'no result')
    throw new CommandError(message, { errorCode: parsed.error?.code, errorMessage: message })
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
const messageOf = redactUrls

function safeValue(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value === value.trim() && !/^-|[\x00-\x1f\x7f-\x9f]/.test(value)
  )
}

function option(flag: string, value: string) {
  if (!safeValue(value)) throw new Error(t().invalidOption)
  return `--${flag}=${value}`
}

async function discoverHosts(runner: Runner) {
  const [machine, environments] = await Promise.all([
    cli<{ hosts: { id: string; machineName?: string }[] }>(runner, ['host', 'list']).catch(() => null),
    cli<{ environments: unknown[] }>(runner, ['environment', 'list'])
  ])
  if (!Array.isArray(environments?.environments)) throw new Error(t().invalidList)
  const hosts = [{ id: 'local', name: machine?.hosts?.find((h) => h.id === 'local')?.machineName || LOCAL.name }]
  for (const row of environments.environments) {
    if (!row || typeof row !== 'object' || !('id' in row) || !safeValue(row.id) || hosts.some((h) => h.id === row.id))
      continue
    hosts.push({ id: row.id, name: ('name' in row && typeof row.name === 'string' && row.name) || row.id })
  }
  return hosts
}

function environmentArgs(host: HostInfo): string[] {
  return host.id === 'local' ? [] : [option('environment', host.id)]
}

function showArgs(host: HostInfo, number: number): string[] {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(t().invalidItemNumber)
  return ['bot', 'item', 'show', String(number), ...environmentArgs(host)]
}

async function botNames(runner: Runner, host: HostInfo): Promise<string[]> {
  const { bots } = await cli<{ bots?: { name?: unknown; server?: unknown }[] }>(
    runner,
    ['bot', 'list', ...environmentArgs(host)],
    host
  )
  return [
    ...new Set((bots ?? []).flatMap((bot) => (bot && typeof bot.name === 'string' && !bot.server ? [bot.name] : [])))
  ]
}

async function listBotItems(runner: Runner, bot: string, host: HostInfo, closed = false) {
  const items: InboxItem[] = []
  let cursor: string | null = null
  let cut = false
  for (let page = 0; page < MAX_PAGES; page++) {
    const args = ['bot', 'item', 'list', ...environmentArgs(host), option('bot', bot), '--limit', String(PAGE)]
    if (closed) args.push('--status', 'done,canceled')
    if (cursor) args.push(option('cursor', cursor))
    let result: { items?: unknown[]; nextCursor?: unknown }
    try {
      result = await cli<typeof result>(runner, args, host)
    } catch (error) {
      if (!closed || !items.length) throw error
      return { items, cut: true }
    }
    const batch = result.items ?? []
    if (batch.length > PAGE) cut = true
    for (const raw of batch.slice(0, PAGE)) {
      const item = parseInboxItem(bot, raw as Parameters<typeof parseInboxItem>[1], Date.now(), host.id, host.name)
      if (item && (item.status === 'done' || item.status === 'canceled') === closed) items.push(item)
    }
    cursor = typeof result.nextCursor === 'string' ? result.nextCursor : null
    if (!cursor) break
  }
  return { items, cut: cut || !!cursor }
}

type Avatars = (names: string[]) => Promise<Board['avatars']>

export async function loadHost(
  host: HostInfo,
  runner: Runner = orcaCli,
  avatars: Avatars = botAvatars,
  budgetMs = 14_000,
  parent?: AbortSignal
) {
  parent?.throwIfAborted()
  if (host.id === 'local') return readItems(host, (args, timeout) => runner(args, timeout, parent), avatars)
  const deadline = Date.now() + budgetMs
  const controller = new AbortController()
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error(t().hostTimeout))
    }, budgetMs)
  })
  const bounded: Runner = (args, timeout = 8_000) => {
    const remaining = deadline - Date.now()
    signal.throwIfAborted()
    if (remaining <= 0) throw new Error(t().hostTimeout)
    return runner(args, Math.min(remaining, timeout), signal)
  }
  try {
    return await Promise.race([
      readItems(host, bounded, avatars, () => signal.aborted || Date.now() >= deadline),
      expired
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function readItems(host: HostInfo, runner: Runner, avatars: Avatars, expired = () => false) {
  const names = await botNames(runner, host)
  const items: BotItem[] = []
  const failures: Board['failures'] = []
  const failedBots = new Set<string>()

  for (let at = 0; at < names.length; at += PARALLEL) {
    if (expired()) throw new Error(t().hostTimeout)
    await Promise.all(
      names.slice(at, at + PARALLEL).map((bot) =>
        listBotItems(runner, bot, host).then(
          (found) => {
            items.push(...(found.items as BotItem[]))
            if (found.cut) failures.push({ hostId: host.id, bot, reason: t().cutAt(PAGE * MAX_PAGES) })
          },
          (error: unknown) => {
            failedBots.add(bot)
            failures.push({ hostId: host.id, bot, reason: messageOf(error) })
          }
        )
      )
    )
  }
  return {
    items,
    failures,
    readBots: names.filter((name) => !failedBots.has(name)),
    avatars: host.id === 'local' ? await avatars(names).catch(() => ({})) : {}
  }
}

type ShowResult = Parameters<typeof toItemDetail>[0] & {
  item?: {
    uid?: unknown
    lastEventId?: unknown
    status?: unknown
    version?: unknown
    title?: unknown
    owner?: { name?: unknown }
  }
}

export async function showItem(
  runner: Runner,
  number: number,
  host = LOCAL,
  remember?: (raw: ShowResult) => void
): Promise<ItemDetail> {
  const raw = await cli<ShowResult>(runner, showArgs(host, number), host)
  const detail = toItemDetail(raw)
  remember?.(raw)
  const version = raw.item?.version
  return {
    ...detail,
    ...(typeof version === 'string' || typeof version === 'number' ? { version } : {}),
    hostId: host.id,
    hostName: host.name,
    key: itemKey(host.id, number)
  }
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
  outcome?: 'unknown'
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
 * A matching recent local detail can satisfy the preflight. A changed question always prevents delivery.
 */
export async function answerItem(
  runner: Runner,
  number: number,
  answers: readonly Answer[],
  alreadyAnswered: string | null = null,
  expectedQuestionEventId?: string | null,
  env: NodeJS.ProcessEnv = process.env,
  cached?: ShowResult
): Promise<AnswerResult> {
  const given = answers
    .map((answer) => ({ question: clean(answer.question), reply: clean(answer.reply).slice(0, MAX_REPLY) }))
    .filter((answer) => answer.reply)
  if (!given.length) return { sent: false, reason: t().pickAnAnswer, error: t().pickAnAnswer }
  const { item } = cached ?? (await cli<ShowResult>(runner, showArgs(LOCAL, number)))
  const bot = item?.owner?.name
  if (item?.status !== 'needs_you' || typeof bot !== 'string')
    return { sent: false, reason: t().noLongerNeedsYou, error: t().noLongerNeedsYou }
  const question = typeof item.question?.eventId === 'string' ? item.question.eventId : ''
  if (expectedQuestionEventId !== undefined && (expectedQuestionEventId ?? '') !== question) {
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
    await cli(runner, args)
  } catch (failure) {
    const info = extractCliError(failure)
    const cause = info.code && !info.message.includes(info.code) ? `${info.code}: ${info.message}` : info.message
    const message = t().sendFailedOpenChat(redactUrls(cause))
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

const PERMISSION_ERROR = /permission|denied|forbidden|unauthori|acc[èe]s refus[ée]|fenced|consent/i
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

  if ((target && !safeValue(target)) || (ownerBot && !safeValue(ownerBot)))
    return { opened: false, code: 'cli_error', reason: t().invalidOption }
  if (target && ownerBot) {
    try {
      const reopened = await cli<{ chatId?: unknown; focused?: unknown }>(runner, [
        'bot',
        'chats',
        'open',
        target,
        option('bot', ownerBot),
        '--focus'
      ])
      if (typeof reopened?.chatId === 'string' && reopened.focused === true) return { opened: true }
      return { opened: false, code: 'cli_error', reason: t().chatCliFailed('unexpected response') }
    } catch (failure) {
      const info = extractCliError(failure)
      if (PERMISSION_ERROR.test(info.code) || PERMISSION_ERROR.test(info.combined)) {
        const cause = info.code && !info.message.includes(info.code) ? `${info.code}: ${info.message}` : info.message
        return { opened: false, code: 'permission', reason: t().chatPermissionDenied(redactUrls(cause)) }
      }
      if (isClosedChatError(info)) {
        if (await openWorkspaceFallback(runner, open, target, ownerBot))
          return { opened: true, code: 'closed', reason: t().chatClosedOpenedWorkspace }
        return { opened: false, code: 'closed', reason: t().chatClosed }
      }
      const cause = info.code && !info.message.includes(info.code) ? `${info.code}: ${info.message}` : info.message
      return { opened: false, code: 'cli_error', reason: t().chatCliFailed(redactUrls(cause)) }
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
  unread: readonly string[] = [],
  discoveryError?: string,
  active = 0
): {
  text: string
  tone: 'neutral' | 'warning'
  tooltip: string
} {
  const bots = new Set(waiting.map(botKey)).size
  // a bot that could not be read may hold more: the count says it is a floor
  const missing = [unread.length ? t().unreadable(unread) : '', discoveryError]
    .filter(Boolean)
    .map((line) => '\n' + line)
    .join('')
  const partial = missing ? '+' : ''
  if (!waiting.length)
    return {
      text: t().activityCounts(0, active, partial),
      tone: 'neutral',
      tooltip: missing ? t().tooltipIncomplete(missing) : t().tooltipNothing()
    }
  return {
    text: t().activityCounts(waiting.length, active, partial),
    tone: 'warning',
    tooltip: t().tooltipWaiting(t().needYou(waiting.length), bots > 1 ? t().acrossBots(bots) : '', missing)
  }
}

/** The status bar item when no read succeeds: it says so instead of keeping a count it cannot vouch for. */
export const failedLine = (reason: string) => ({
  text: `${t().botsLabel} !`,
  tone: 'neutral' as const,
  tooltip: t().tooltipFailed(reason)
})

const hostOfKey = (key: string) => (key.includes(':') ? key.slice(0, key.lastIndexOf(':')) : 'local')

/** What newly waits on you since the last read; the first read only sets what is already known. */
export function arrivals(known: ReadonlyMap<number, string> | null, waiting: readonly BotItem[]): BotItem[] {
  return known === null ? [] : waiting.filter((item) => !known.has(item.number))
}

/**
 * What the next read compares against: what waits now, plus what an unreadable bot had, so its
 * items do not all read as new once it answers again.
 */
export function nextKnown(
  known: ReadonlyMap<number, string> | null,
  waiting: readonly BotItem[],
  failures: Board['failures']
): Map<number, string> {
  const next = new Map(waiting.map((item) => [item.number, item.bot] as const))
  for (const [key, bot] of known ?? []) {
    if (failures.some((f) => f.wholeHost || f.bot === bot)) next.set(key, bot)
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
  JSON.stringify([
    board.discoveryError,
    board.hosts,
    board.selectedHosts,
    board.items,
    board.failures,
    board.snoozedHere,
    board.webhooks,
    board.pollIntervalSec,
    board.counts,
    board.closedCountsComplete,
    board.pendingActions,
    board.webhookIndexError,
    board.webhookLegacyError
  ])

/** Shows this plugin's panel: no host method does, so the CLI opens it by the key Orca gave the plugin. */
async function openPanel(runner: Runner): Promise<void> {
  const { plugins } = await cli<{ plugins?: { pluginKey?: unknown }[] }>(runner, ['plugin', 'list'])
  const key = plugins?.map((plugin) => plugin.pluginKey).find((k) => typeof k === 'string' && k.endsWith('.bot-inbox'))
  if (typeof key === 'string') await runner(['plugin', 'open', key, '--panel', 'bot-inbox', '--json'])
}

let stopWorker: (() => void) | undefined
export function deactivate() {
  stopWorker?.()
  stopWorker = undefined
}
/** An agent's status moves in bursts: one read once the burst settles. */
const SETTLE_MS = 3_000
const FRESH_MS = 15_000
const FRESH_DETAIL_MS = 15_000
const SNOOZES_KEY = 'snoozes'
const ANSWERS_KEY = 'answers'
const STATUS_ITEM = 'needs-you'

export default function activate(
  orca: OrcaWorkerApi,
  {
    runner = orcaCli,
    avatars = botAvatars,
    interval = setInterval,
    cancelInterval = clearInterval,
    later = setTimeout,
    request = fetch
  } = {}
) {
  let stopped = false
  let pollIntervalSec = 30
  const hooks = new WebhookStore(orca.secrets, orca.storage, (message) => orca.log(message))
  const lifetime = new AbortController()
  const detailChecks = new Set<string>()
  async function checkClosed(row: InboxItem, actionId: string, signal: AbortSignal) {
    if (signal.aborted || detailChecks.has(actionId)) return
    detailChecks.add(actionId)
    try {
      const host = { id: row.hostId, name: row.hostName }
      const { item } = await cli<ShowResult>((args, ms) => runner(args, ms, signal), showArgs(host, row.number), host)
      if (signal.aborted || item?.owner?.name !== row.bot) return
      const next = parseInboxItem(
        row.bot,
        { ...item, number: row.number, title: item.title || row.title },
        Date.now(),
        host.id,
        host.name
      )
      if (next) {
        const before = pending.list().length
        pending.observe([next], new Set([actionId]))
        if (before !== pending.list().length) {
          closed.clear(host.id)
          await poll.emit()
        }
      }
    } catch {
      /* The next poll retries while the action is pending. */
    } finally {
      detailChecks.delete(actionId)
    }
  }
  const pending = pendingTracker(
    (row, action, signal) => {
      if ((row.status !== 'done' && row.status !== 'canceled') || action.action === 'reopen') void read().catch(log)
      else void checkClosed(row, action.actionId, signal)
    },
    () => void poll.emit().catch(log),
    later
  )
  function track(row: InboxItem, action: ActionInput['action'], id: string) {
    if (!stopped && poll.board().selectedHosts.includes(row.hostId)) pending.start(row, action, id)
  }
  const closed = closedCatalog(
    (host, bot, signal) =>
      listBotItems(
        (args, ms) => {
          signal.throwIfAborted()
          return runner(args, ms, signal)
        },
        bot,
        host,
        true
      ),
    (host, signal) => botNames((args, ms) => runner(args, ms, signal), host)
  )
  const flight = new Map<string, { seq: number; host: string; controller: AbortController }>()
  // Canceled transports may confirm delivery after a newer question has been answered.
  const deliveries = new Map<string, { active: number; confirmedAnswer: number }>()
  let sequence = 0
  function cancelHost(host?: string) {
    for (const [key, f] of flight)
      if (host === undefined || host === f.host) {
        f.controller.abort()
        flight.delete(key)
        answering.delete(key)
      }
  }
  let latest: Board | null = null
  const snapshots = new Map<string, { raw: ShowResult; fetchedAt: number }>()
  const detailRequests = new Map<string, symbol>()
  function clearDetails() {
    snapshots.clear()
    detailRequests.clear()
  }
  const snapshotKey = (row: BotItem) => JSON.stringify([row.hostId, row.bot, row.number])
  function matches(raw: ShowResult, row: BotItem) {
    const item = raw.item
    return (
      row.hostId === 'local' &&
      row.status === 'needs_you' &&
      item?.status === row.status &&
      row.version !== undefined &&
      row.version === item.version &&
      row.bot === item.owner?.name &&
      !!row.questionId &&
      row.questionId === item.question?.eventId
    )
  }
  let shown = ''
  let shownStatus = ''
  const answering = new Set<string>()
  const known = new Map<string, { items: Map<number, string>; pending: Set<string> }>()
  const write = serialQueue()

  // Retain confirmed deliveries until a successful read/merge/write can persist them.
  const unpersisted: Answered = {}
  let savedAnswers: Answered = {}
  async function storedAnswers(): Promise<Answered> {
    const stored = await orca.storage.get(ANSWERS_KEY)
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Answered) : {}
  }

  async function answered(): Promise<Answered> {
    const stored = await storedAnswers().catch(() => savedAnswers)
    return { ...stored, ...unpersisted }
  }

  async function snoozes(): Promise<Snoozes> {
    const stored = await orca.storage.get(SNOOZES_KEY).catch(() => null)
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Snoozes) : {}
  }

  /** Applies the snoozes, updates the count, notifies what is new, and tells the panels of a change. */
  async function publish(raw: Board, current: () => boolean) {
    const now = Date.now()
    const board = withAnswers(withSnoozes(raw, await snoozes(), now), await answered())
    const targets = board.hosts
      .filter((h) => board.selectedHosts.includes(h.id))
      .flatMap((h) =>
        [
          ...new Set([
            ...(h.readBots ?? []),
            ...board.failures.filter((f) => !f.wholeHost && f.hostId === h.id).map((f) => f.bot)
          ])
        ].map((bot) => ({ hostId: h.id, bot }))
      )
    try {
      board.webhooks = await hooks.metadata(targets, board.selectedHosts)
    } catch {
      board.webhooks = []
      board.webhookIndexError = true
    }
    if (hooks.legacyUnreadable) board.webhookLegacyError = true
    if (!current() || stopped) return
    const configured = new Set(board.webhooks.filter((w) => w.configured).map(botKey))
    board.items = board.items.map((row) => (configured.has(botKey(row)) ? { ...row, webhookConfigured: true } : row))
    const counts = {
      needsYou: 0,
      inProgress: 0,
      waiting: 0,
      planned: 0,
      open: board.items.length,
      done: 0,
      canceled: 0
    }
    for (const row of board.items)
      counts[row.status === 'needs_you' ? 'needsYou' : row.status === 'in_progress' ? 'inProgress' : row.status]++
    const history = closed.counts(board.selectedHosts)
    board.closedCountsComplete = history.complete
    counts.done = history.done
    counts.canceled = history.canceled
    board.counts = counts

    board.pendingActions = pending.list()
    board.pollIntervalSec = pollIntervalSec
    if (snapshots.size) {
      const rows = new Map(board.items.map((row) => [snapshotKey(row), row]))
      for (const [key, snapshot] of snapshots) {
        const row = rows.get(key)
        if (
          !row ||
          !matches(snapshot.raw, row) ||
          now - snapshot.fetchedAt > FRESH_DETAIL_MS ||
          board.failures.some((f) => f.hostId === row.hostId && (f.wholeHost || f.bot === row.bot))
        )
          snapshots.delete(key)
      }
    }
    latest = board
    const waiting = waitingOnYou(board, now)
    const newItems: BotItem[] = []
    for (const host of board.hosts) {
      if (!host.reachable) continue
      const prior = known.get(host.id)
      const own = waiting.filter((i) => i.hostId === host.id)
      const failures = board.failures.filter((f) => f.hostId === host.id)
      // Only bots unreadable at the host's first snapshot defer their baseline until recovery.
      const pending = prior?.pending ?? new Set(failures.map((f) => f.bot))
      newItems.push(...arrivals(prior?.items ?? null, own).filter((item) => !pending.has(item.bot)))
      for (const bot of host.readBots ?? []) pending.delete(bot)
      known.set(host.id, { pending, items: nextKnown(prior?.items ?? null, own, failures) })
    }
    const unread = board.failures.map((f) => (f.wholeHost ? t().hostLabel(f.bot) : f.bot))
    for (const id of board.selectedHosts) {
      const host = board.hosts.find((h) => h.id === id)
      if (host?.reachable === undefined) unread.push(t().hostLabel(host?.name ?? id))
    }
    const discoveryError = board.selectedHosts.some((id) => id !== 'local') ? board.discoveryError : undefined
    const allUnavailable = board.selectedHosts.every((id) => !board.hosts.find((h) => h.id === id)?.reachable)
    const line = allUnavailable
      ? failedLine(
          [
            ...new Set([
              ...board.failures.filter((f) => f.hostId === 'local').map((f) => f.reason),
              ...board.failures.filter((f) => f.hostId !== 'local').map((f) => f.reason),
              ...(discoveryError ? [discoveryError] : [])
            ])
          ].join('\n')
        )
      : attentionLine(
          waiting,
          unread,
          discoveryError,
          board.items.filter((i) => i.status === 'in_progress' && !isSnoozed(i, now)).length
        )
    const print = fingerprint(board)
    if (print !== shown) {
      shown = print
      orca.panels.post('board.changed', bridgeBoard(board, POST_BYTES))
    }
    const note = notificationOf(newItems)
    const status = JSON.stringify(line)
    const update = status !== shownStatus
    shownStatus = status
    await Promise.all([
      update &&
        orca.host.call('statusBar.update', { id: STATUS_ITEM, ...line }).catch(() => {
          shownStatus = ''
        }),
      note && orca.host.call('notifications.show', note).catch(() => undefined)
    ])
  }
  const log = (error: unknown) => {
    const reason = redactUrls(error)
    shownStatus = ''
    orca.log(`read failed: ${reason}`)
    void orca.host.call('statusBar.update', { id: STATUS_ITEM, ...failedLine(reason) }).catch(() => undefined)
  }
  // Keep the transport occupied until the process actually exits, even if the board deadline fired earlier.
  const active = new Map<string, Set<Promise<string>>>()
  async function load(host: HostInfo, signal: AbortSignal) {
    const calls = active.get(host.id) ?? new Set<Promise<string>>()
    active.set(host.id, calls)
    const previous = Promise.allSettled([...calls])
    const guarded: Runner = async (args, timeout, abort) => {
      await previous
      abort?.throwIfAborted()
      const call = runner(args, timeout, abort)
      calls.add(call)
      try {
        return await call
      } finally {
        calls.delete(call)
      }
    }
    const baseline = new Set(pending.list().map((a) => a.actionId))
    const result = await loadHost(host, guarded, avatars, 14000, signal)
    if (!signal.aborted && !stopped) {
      const before = pending.list().length
      pending.observe(result.items, baseline)
      pending.reconcile(host.id, result.items, result.failures, baseline)
      if (before !== pending.list().length) closed.clear(host.id)
      for (const e of pending.closedActions(host.id)) void checkClosed(e.row, e.value.actionId, e.controller.signal)
    }
    return result
  }
  const poll = hostPoller(
    orca.storage,
    () => discoverHosts(runner),
    load,
    publish,
    (id) => {
      known.delete(id)
      pending.remove(id)
      cancelHost(id)
      closed.remove(id)
    },
    log
  )
  async function read(force = false) {
    if (force) {
      clearDetails()
      closed.clear()
    }
    await poll.refresh(false, force)
    return latest && poll.matchesSelection(latest.selectedHosts) ? latest : poll.board()
  }
  // the Language setting picks the strings the worker writes (deadlines, status bar, notifications,
  // answers to bots): read it before the first read, and read the bots again when it changes
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let settingsRevision = 0
  async function applySettings() {
    const revision = ++settingsRevision
    const [lang, value] = await Promise.all(
      ['language', 'pollIntervalSec'].map((k) => orca.settings.get(k).catch(() => undefined))
    )
    if (stopped || revision !== settingsRevision) return
    setLanguage(resolveLanguage(lang))
    const seconds =
      typeof value === 'number' && Number.isFinite(value) ? Math.max(5, Math.min(300, Math.round(value))) : 30
    if (!pollTimer || seconds !== pollIntervalSec) {
      cancelInterval(pollTimer)
      pollIntervalSec = seconds
      pollTimer = interval(() => void read().catch(log), seconds * 1000)
    }
    await read()
  }
  void applySettings().catch(log)
  const settingsSubscription = orca.settings.onDidChange(() => void applySettings().catch(log))
  let settle: ReturnType<typeof setTimeout> | undefined
  const eventSubscription = orca.events.on('agent.status.changed', () => {
    clearTimeout(settle)
    settle = later(() => void read().catch(log), SETTLE_MS)
  })

  function handle<K extends keyof PluginRequests>(
    name: K,
    respond: (
      input: PluginRequestInput<K>,
      signal: AbortSignal
    ) => PluginRequestOutput<K> | Promise<PluginRequestOutput<K>>
  ) {
    orca.panels.handle(name, async (input, ctx) => {
      try {
        const value = await respond(input, ctx?.signal ?? new AbortController().signal)
        return isBoard(value) ? (bridgeBoard(value) as PluginRequestOutput<K>) : value
      } catch (error) {
        throw new Error(redactUrls(error))
      }
    })
  }
  orca.commands.register('bot-inbox.open', async () => {
    try {
      await openPanel(runner)
    } catch (error) {
      throw new Error(redactUrls(error))
    }
  })
  handle('board.load', (input) =>
    !input?.refresh && latest && poll.matchesSelection(latest.selectedHosts) && Date.now() - latest.loadedAt < FRESH_MS
      ? latest
      : read(input?.refresh)
  )
  handle('hosts.select', async ({ hostIds }) => {
    clearDetails()
    await poll.select(hostIds)
    return latest && poll.matchesSelection(latest.selectedHosts) ? latest : poll.board()
  })
  function currentBoard() {
    return latest && poll.matchesSelection(latest.selectedHosts) ? latest : poll.board()
  }
  handle('items.closed', async (input, caller) => {
    const query = closedQuery(input)
    const signal = AbortSignal.any([caller, lifetime.signal])
    await untilAborted(signal, () => poll.ready)
    const board = poll.board()
    const ids = board.selectedHosts.filter((id) => !query.hostIds || query.hostIds.includes(id))
    signal.throwIfAborted()
    const hosts = board.hosts.filter((h) => ids.includes(h.id))
    const configured = hosts.length
      ? hooks.configuredBots().catch(() => new Set<string>())
      : Promise.resolve(new Set<string>())
    const page = await closed.page(query, hosts, configured, hosts.length !== ids.length, caller)
    if (!stopped) void poll.emit().catch(log)
    return page
  })
  handle('webhook.setupCommand', ({ hostId, bot }) => {
    validateIdentity(hostId, bot)
    return {
      isRemote: hostId !== 'local',
      setupCommand: buildWebhookSetupCommand(bot),
      setupCommandPwsh: buildWebhookSetupCommand(bot, true),
      supportedShells: ['bash', 'zsh', 'PowerShell 7 (pwsh)'],
      shellHint: t().shellHint
    }
  })
  handle('webhook.save', async ({ hostId, bot, url }) => {
    validateIdentity(hostId, bot)
    if (url !== '') {
      if (!latest) await read()
      const b = currentBoard()
      if (
        !b.selectedHosts.includes(hostId) ||
        !bot?.trim() ||
        !(
          b.hosts.find((h) => h.id === hostId)?.readBots?.includes(bot) ||
          b.failures.some((f) => f.hostId === hostId && !f.wholeHost && f.bot === bot)
        )
      )
        throw new Error(t().webhook.unknown)
    }
    await hooks.save(hostId, bot, url)
    if (!latest) return read()
    await poll.emit()
    return currentBoard()
  })
  async function receipt(key: string, question: string) {
    unpersisted[key] = { question, at: Date.now() }
    await write(async () => {
      const stored = await storedAnswers().catch(() => null)
      if (!stored) return
      const confirmed = { ...unpersisted }
      const sent = { ...stored, ...confirmed }
      // Prune only hosts with a complete snapshot. Offline and unselected hosts keep their receipts.
      if (latest) {
        const questions = new Map(poll.board().items.map((i) => [i.key, i.questionId]))
        for (const [storedKey, receipt] of Object.entries(sent)) {
          if (poll.completeAt(hostOfKey(storedKey)) > receipt.at && questions.get(storedKey) !== receipt.question)
            delete sent[storedKey]
        }
      }
      // This delivery always wins over an older polling snapshot used for pruning.
      Object.assign(sent, confirmed)
      try {
        await orca.storage.set(ANSWERS_KEY, sent)
        savedAnswers = sent
        for (const [k, v] of Object.entries(confirmed)) if (unpersisted[k] === v) delete unpersisted[k]
      } catch (error) {
        orca.log(messageOf(error))
      }
    })
  }
  type Reply = { question: string; reply: string; selectedOption?: string }
  async function sendAction(
    input: ActionInput,
    caller: AbortSignal,
    replies?: Reply[]
  ): Promise<AnswerResult & { actionId?: string }> {
    const { hostId = 'local', number, action, expectedVersion } = input
    if (
      !replies &&
      (typeof hostId !== 'string' || !hostId.trim() || typeof input.bot !== 'string' || !input.bot.trim())
    )
      return { sent: false, error: t().webhook.identity, reason: t().webhook.identity }
    const key = itemKey(hostId, number)
    if (flight.has(key)) return { sent: false, reason: t().answerInFlight, error: t().answerInFlight }
    const order = deliveries.get(key) ?? { active: 0, confirmedAnswer: 0 }
    order.active++
    deliveries.set(key, order)
    const seq = ++sequence,
      controller = new AbortController()
    flight.set(key, { seq, controller, host: hostId })
    answering.add(key)
    const deadline = AbortSignal.timeout(52_000)
    const signal = AbortSignal.any([caller, controller.signal, deadline])
    const guarded: Runner = (args, timeout) => {
      signal.throwIfAborted()
      return runner(args, timeout, signal)
    }
    const stale = (reason = t().questionChanged) => {
      void read().catch(log)
      return { sent: false, stale: true, error: reason, reason }
    }
    let webhookBoundary = !replies
    try {
      const board = poll.board()
      if (!board.selectedHosts.includes(hostId)) {
        const reason = hostId === 'local' ? t().webhook.unknown : t().remoteReadOnly
        return { sent: false, reason, error: reason }
      }
      const row = board.items.find((r) => r.key === key)
      if (input.bot && row && input.bot !== row.bot) throw new WebhookFailure(t().webhook.unknown)
      const host = await untilAborted(signal, () => poll.resolve(hostId))
      const snapshot = row && snapshots.get(snapshotKey(row))
      if (row) snapshots.delete(snapshotKey(row))
      const expectedQuestion =
        input.expectedQuestionEventId === undefined ? row?.questionId : input.expectedQuestionEventId
      const fresh =
        row &&
        snapshot &&
        matches(snapshot.raw, row) &&
        !board.failures.some((f) => f.hostId === hostId && (f.wholeHost || f.bot === row.bot)) &&
        Date.now() - snapshot.fetchedAt <= FRESH_DETAIL_MS &&
        expectedVersion != null &&
        expectedVersion === row.version &&
        !!expectedQuestion &&
        expectedQuestion === row.questionId
      const target = row?.bot || input.bot
      let url = target ? await untilAborted(signal, () => hooks.lookup(hostId, target)) : undefined
      webhookBoundary ||= !!url
      if (target && hostId !== 'local' && !url && replies)
        return { sent: false, error: t().remoteReadOnly, reason: t().remoteReadOnly }
      if (!url && !replies) throw new WebhookFailure(t().webhook.unavailable)
      let raw: ShowResult
      try {
        raw =
          !url && fresh
            ? snapshot!.raw
            : await untilAborted(signal, () => cli<ShowResult>(guarded, showArgs(host, number), host))
      } catch (error) {
        if (webhookBoundary) throw new WebhookFailure(t().webhook.detail)
        throw error
      }

      const detail = raw.item
      if (!target && typeof detail?.owner?.name === 'string') {
        const bot = detail.owner.name
        url = await untilAborted(signal, () => hooks.lookup(hostId, bot))
        webhookBoundary ||= !!url
        if (hostId !== 'local' && !url) return { sent: false, error: t().remoteReadOnly, reason: t().remoteReadOnly }
      }
      if (!url && replies && hostId === 'local' && detail?.status !== 'needs_you') return stale(t().noLongerNeedsYou)
      if (!detail || typeof detail.owner?.name !== 'string' || (target && detail.owner.name !== target)) return stale()
      const verified = parseInboxItem(
        detail.owner.name,
        { ...detail, number, title: detail.title || row?.title || String(number) },
        Date.now(),
        hostId,
        host.name
      )
      if (
        !verified ||
        ((action === 'done' || action === 'cancel') &&
          (verified.status === 'done' || verified.status === 'canceled')) ||
        (action === 'reopen' && verified.status !== 'done' && verified.status !== 'canceled') ||
        (action === 'answer_decision' &&
          (verified.status !== 'needs_you' ||
            (expectedQuestion !== undefined && (expectedQuestion ?? '') !== (verified.questionId ?? ''))))
      )
        return stale(action === 'answer_decision' ? t().questionChanged : t().webhook.state)
      const previous = action === 'answer_decision' ? (await untilAborted(signal, answered))[key]?.question : null
      if (verified.questionId && previous === verified.questionId)
        throw new WebhookFailure(t().alreadyAnswered(verified.bot))
      let result: AnswerResult, actionId: string
      signal.throwIfAborted()
      if (!url && replies && hostId === 'local') {
        result = await answerItem(guarded, number, replies, previous ?? null, expectedQuestion, process.env, raw)
        actionId = 'act_' + randomUUID()
      } else {
        if (!url) throw new WebhookFailure(t().webhook.unavailable)
        const fields = { ...input, expectedVersion: verified.version }
        const pairs = replies?.map(({ question, reply, selectedOption }) => {
          if (
            !question?.trim() ||
            !reply?.trim() ||
            question.length > 4000 ||
            reply.length > 4000 ||
            (selectedOption !== undefined && selectedOption !== reply)
          )
            throw new WebhookFailure(t().webhook.text)
          return { question, selected_option: selectedOption ?? null, reply_text: selectedOption ? null : reply }
        })
        if (pairs) {
          if (!pairs.length) throw new WebhookFailure(t().pickAnAnswer)
          fields.decisionQuestion = pairs[0]!.question
          fields.selectedOption = pairs[0]!.selected_option ?? undefined
          fields.replyText = pairs[0]!.reply_text ?? undefined
        }
        if (action === 'answer_decision') {
          const decisions = verified.decisions ?? []
          // The panel renders Markdown labels as plain text. Compare their displayed form.
          const submitted = pairs ?? [
            { question: fields.decisionQuestion ?? '', selected_option: fields.selectedOption }
          ]
          for (const entry of submitted) {
            const decision = decisions.find((d) => plainText(d.question) === plainText(entry.question))
            if (decisions.length && !decision) return stale()
            if (
              entry.selected_option &&
              decision &&
              !decision.replies.some((r) => plainText(r.label) === plainText(entry.selected_option!))
            )
              return stale()
          }
        }
        const payload = actionPayload(verified, fields, pairs)
        actionId = await deliver(url, payload, request, undefined, undefined, signal)
        result = {
          sent: true,
          deliveryOnly: false,
          question: action === 'answer_decision' ? (verified.questionId ?? '') : undefined
        }
      }
      if (!result.sent) signal.throwIfAborted()
      if (result.sent) {
        if (flight.get(key)?.seq === seq) track(verified, action, actionId)
        let persist = Promise.resolve()
        if (result.question && seq > order.confirmedAnswer) {
          order.confirmedAnswer = seq
          persist = receipt(key, result.question)
        }
        closed.clear(hostId)
        const published = persist.then(() => (stopped ? undefined : poll.emit())).catch(log)
        if (!signal.aborted) await untilAborted(signal, () => published).catch(() => undefined)
      }
      return { ...result, actionId: result.sent ? actionId : undefined }
    } catch (error) {
      const timedOut = signal.aborted && (signal.reason === deadline.reason || signal.reason?.name === 'TimeoutError')
      if (error instanceof UnknownDelivery) {
        const reason = timedOut ? t().webhook.timeout + ' · ' + error.message : error.message
        return { sent: false, outcome: 'unknown', reason, error: reason }
      }
      const reason = signal.aborted
        ? timedOut
          ? t().webhook.timeout
          : t().webhook.aborted
        : webhookBoundary && !(error instanceof WebhookFailure)
          ? t().webhook.network
          : redactUrls(error) || t().webhook.detail
      return { sent: false, reason, error: reason }
    } finally {
      if (--order.active === 0) deliveries.delete(key)
      if (flight.get(key)?.seq === seq) {
        flight.delete(key)
        answering.delete(key)
        detailRequests.delete(key)
      }
    }
  }
  handle('item.action', (input, signal) => sendAction(input, signal))
  handle('item.answer', ({ answers, ...input }, signal) =>
    sendAction({ ...input, bot: '', action: 'answer_decision' }, signal, answers)
  )
  handle('item.snooze', async ({ number, until, hostId }) => {
    const host = await poll.resolve(hostId, true)
    await write(async () => {
      const key = itemKey(host.id, number)
      if (!Number.isSafeInteger(number) || number < 1) throw new Error(t().invalidItemNumber)
      const now = Date.now()
      // ended snoozes are dropped as the next one is written, so the store never grows
      const kept = Object.fromEntries(Object.entries(await snoozes()).filter(([, end]) => end > now))
      if (until === null || until <= now) {
        delete kept[key]
        // brought back by hand, it is no news: only a snooze reaching its day notifies
        known.get(host.id)?.items.set(number, latest?.items.find((i) => i.key === key)?.bot ?? '')
      } else kept[key] = until
      await orca.storage.set(SNOOZES_KEY, kept)
    })
    if (!latest && poll.board().selectedHosts.includes('local')) return read()
    await poll.emit()
    return latest && poll.matchesSelection(latest.selectedHosts) ? latest : poll.board()
  })
  handle('item.show', async ({ number, hostId }) => {
    const key = itemKey(hostId ?? 'local', number)
    const request = Symbol()
    const previous = latest?.items.find((row) => row.key === key)
    if (previous) snapshots.delete(snapshotKey(previous))
    detailRequests.set(key, request)
    try {
      const host = await poll.resolve(hostId)
      return await showItem(runner, number, host, (raw) => {
        const row = latest?.items.find((row) => row.key === key)
        if (
          !row ||
          host.id !== 'local' ||
          detailRequests.get(key) !== request ||
          answering.has(key) ||
          !matches(raw, row)
        )
          return
        // Retain only the fields needed by answerItem, never the description or event history.
        const { status, version, title, owner, question, lastEventId, uid } = raw.item!
        snapshots.set(snapshotKey(row), {
          raw: {
            item: {
              status,
              version,
              title,
              owner,
              lastEventId,
              uid,
              question: { eventId: question?.eventId, decisions: question?.decisions }
            }
          },
          fetchedAt: Date.now()
        })
      })
    } finally {
      if (detailRequests.get(key) === request) detailRequests.delete(key)
    }
  })
  handle('chat.open', async ({ chatId, bot, hostId }) => {
    const host = await poll.resolve(hostId)
    const open = (workspaceId: string) => orca.host.call('workspace.open', { workspaceId })
    return host.id === 'local' ? openChat(runner, open, chatId, bot) : openRemoteChat(runner, host.id, bot, open)
  })
  handle('item.focus', async (request) => {
    const host = await poll.resolve(request.hostId)
    orca.panels.post('item.focus', { ...request, hostId: host.id, open: request.open ?? [] })
    return { posted: true }
  })
  stopWorker = () => {
    stopped = true
    lifetime.abort()
    cancelInterval(pollTimer)
    clearTimeout(settle)
    settingsSubscription?.dispose()
    eventSubscription?.dispose()
    cancelHost()
    closed.remove()
    pending.remove()
  }
  return { refresh: read, dispose: stopWorker }
}

async function openRemoteChat(
  runner: Runner,
  hostId: string,
  bot: string | undefined,
  open: OpenWorkspace
): Promise<OpenChatResult> {
  try {
    const result = await cli<{
      worktrees: { botHome?: boolean; workspaceKind: string; hostId: string; bot: string; worktreeId: unknown }[]
      hostScope?: { omittedHostIds?: string[] }
      truncated: boolean
    }>(runner, ['worktree', 'ps', '--since', '30d'])
    if (result?.hostScope?.omittedHostIds?.includes(`runtime:${hostId}`))
      return { opened: false, code: 'gone', reason: t().unreachableHost }
    const matches =
      Array.isArray(result?.worktrees) && result.truncated === false && safeValue(bot)
        ? result.worktrees.filter(
            (row) =>
              row?.botHome === true &&
              row.workspaceKind === 'folder-workspace' &&
              row.hostId === `runtime:${hostId}` &&
              row.bot === bot
          )
        : []
    const id = matches[0]?.worktreeId
    if (
      matches.length !== 1 ||
      typeof id !== 'string' ||
      !/^folder:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
    )
      return { opened: false, code: 'gone', reason: t().botHomeMissing }
    await open(id)
    return { opened: true }
  } catch (error) {
    const code =
      error instanceof CommandError
        ? (error.errorCode ?? '')
        : error && typeof error === 'object' && 'code' in error
          ? String(error.code)
          : ''
    const reason = messageOf(error)
    return PERMISSION_ERROR.test(code + ' ' + reason) || code === 'not_permitted'
      ? { opened: false, code: 'permission', reason: t().chatPermissionDenied(reason) }
      : { opened: false, code: 'cli_error', reason: t().chatCliFailed(reason) }
  }
}
