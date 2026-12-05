// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export type ItemStatus = 'needs_you' | 'in_progress' | 'waiting' | 'planned'

export type ActionKind = 'answer_decision' | 'comment' | 'done' | 'cancel' | 'reopen'
export type ActionInput = {
  hostId?: string
  bot: string
  number: number
  action: ActionKind
  expectedVersion?: string | number | null
  expectedQuestionEventId?: string | null
  decisionQuestion?: string
  selectedOption?: string
  replyText?: string
  note?: string
  reason?: string
  text?: string
}
export type PendingAction = {
  hostId: string
  bot: string
  itemNumber: number
  actionId: string
  action: ActionKind
  summary: string
  sentAt: number
  baseVersion: string | number | null
  baseLastEventId: string | null
  timedOut: boolean
}
export type ClosedItem = Omit<BotItem, 'status'> & { status: 'done' | 'canceled' }
export type InboxItem = BotItem | ClosedItem
export type ClosedItemSummary = Pick<
  ClosedItem,
  | 'hostId'
  | 'hostName'
  | 'bot'
  | 'number'
  | 'title'
  | 'status'
  | 'uid'
  | 'closeNote'
  | 'lastActivityAt'
  | 'closedAt'
  | 'version'
  | 'webhookConfigured'
>
export type ClosedQuery = { hostIds?: string[]; query?: string; offset?: number; limit?: number }
export type ClosedPage = { items: ClosedItemSummary[]; total: number; hasMore: boolean; truncated: boolean }
export type WebhookInfo = {
  hostId: string
  bot: string
  configured: boolean
  preview: string | null
  secretError: boolean
  isRemote: boolean
}
export type WebhookSetup = {
  shellHint: string
  supportedShells: string[]
  setupCommandPwsh: string
  setupCommand: string
  isRemote: boolean
}
export type HostInfo = {
  id: string
  name: string
  reachable?: boolean
  error?: string
  /** Bots that returned an item list, including empty lists and lists capped at 500 items. */
  readBots?: string[]
}
/** A host scopes item identity and determines which bot home opens. */
export type ItemIdentity = { hostId: string; hostName: string; key: string }

/** One open item of one bot, reduced to what the item itself already shows. */
export type BotItem = ItemIdentity & {
  version?: string | number
  uid?: string | null
  webhookConfigured?: boolean
  workers?: { id: string; title: string | null; state: string | null }[]
  runningWorkerCount?: number
  lastActivityAt?: number
  /** When a closed item was closed, as Orca records it. */
  closedAt?: number
  waitNote?: string | null
  closeNote?: string | null
  lastEventId?: string | null
  decisions?: ItemDetail['decisions']
  /** What the list already says of the detail, for an item with a description or a question. */
  preview?: ItemPreview
  bot: string
  number: number
  status: ItemStatus
  title: string
  /** The question the bot asked, when it asked one. */
  question: string | null
  /** What the item waits on, when it waits. */
  waitsOn: string | null
  /** The event of the question the bot asks now: an answer is tied to it, a new question is not. */
  questionId: string | null
  /** The reply the bot recommends when it asks one question: what the row offers in one gesture. */
  quickReply: { question: string; label: string } | null
  /** When an answer to that question left this panel, while the bot has not taken it yet. */
  answeredAt: number | null
  createdAt: number
  /** The chat the item belongs to, whose workspace a press opens. */
  chatId: string | null
  /** The first deadline the title, question or waits-on note names, or null. */
  deadline: Deadline | null
  /** The pull requests the bot linked to the item, as Orca last checked them. */
  prs: LinkedPr[]
  /** Set aside until then, in Orca or in this panel; null when it is not. */
  snoozedUntil: number | null
}

/** A pull request linked to an item; Orca fills its state when it has checked it, else only the ref. */
export type LinkedPr = {
  repo: string
  number: number
  url: string
  title: string | null
  state: 'open' | 'draft' | 'merged' | 'closed' | null
  checks: 'success' | 'failure' | 'pending' | null
}

export type Deadline = {
  /** As the row shows it, in the panel's language: `Dec 1`, `Friday`, or `Le 27/11`, `Vendredi`. */
  label: string
  /** The day it names, or null for a word such as "échéance" that names none. */
  at: number | null
  /** Announced as a deadline ("avant le 20/11") and already past. */
  overdue: boolean
}

/** One item to unfold, optionally with its description or history folds open. */
export type FocusRequest = { hostId?: string; number: number; open?: ('detail' | 'history')[]; unfold?: boolean }

export type ItemDetail = ItemIdentity & {
  /** The eventId of the question this detail was loaded for, or empty string when none. */
  version?: string | number
  questionEventId: string
  /** What the bot asks, at most five, each with the replies it offers (the recommended one marked). */
  decisions: { question: string; replies: { label: string; recommended: boolean }[] }[]
  /** Questions past the fifth, left to the chat. */
  moreDecisions: number
  /** The text that explains the ask: the question's own prose, else the bot's latest comment. Markdown. */
  explanation: string | null
  /** The item's description, Markdown as the bot wrote it. */
  description: string | null
  /** The activity, newest first, without what the explanation already shows. */
  history: { at: number; who: 'owner' | 'bot'; text: string; kind?: HistoryKind }[]
}

/** What an activity entry records: a timeline folds runs of status moves and of one actor's events. */
export type HistoryKind = 'status' | 'comment' | 'made' | 'edited'

/**
 * The part of an item's detail `orca bot item list` already returns, carried on the row so the
 * detail shows without waiting on `item.show`. Display only: `item.show` always follows, and an
 * answer is still checked against the item as read right before sending.
 */
export type ItemPreview = {
  version: string | number
  questionEventId: string
  description: string | null
  decisions: ItemDetail['decisions']
  moreDecisions: number
  /** The question's own prose; a comment that may explain it more only comes with `item.show`. */
  explanation: string | null
}

export type Board = {
  truncated?: boolean
  closedCountsComplete?: boolean
  counts?: Record<'needsYou' | 'inProgress' | 'waiting' | 'planned' | 'done' | 'canceled' | 'open', number>
  pendingActions?: PendingAction[]
  webhookIndexError?: boolean
  /** The pre-index webhook key could not be read: a bot registered only there falls back to chat meanwhile. */
  webhookLegacyError?: boolean
  webhooks?: WebhookInfo[]
  pollIntervalSec?: number
  hosts: HostInfo[]
  discoveryError?: string
  selectedHosts: string[]
  items: BotItem[]
  /** Bots whose items could not be read, with why. */
  failures: { wholeHost?: boolean; hostId: string; bot: string; reason: string }[]
  loadedAt: number
  /** Each local bot's mascot as Orca draws it, a data URL keyed by bot name; a bot without one is left out. */
  avatars: Record<string, string>
  /** Items this panel set aside, which it can bring back; one set aside in Orca is only shown. */
  snoozedHere: string[]
}

declare module 'orca' {
  interface PluginRequests {
    'webhook.setupCommand': { input: { hostId: string; bot: string }; output: WebhookSetup }
    'items.closed': { input: ClosedQuery | null | undefined; output: ClosedPage }
    'webhook.save': { input: { hostId: string; bot: string; url: string }; output: Board }
    'item.action': {
      input: ActionInput
      output: { sent: boolean; actionId?: string; stale?: boolean; error?: string; outcome?: 'unknown' }
    }
    /** Save the host selection and return a freshly polled board. */
    'hosts.select': { input: { hostIds: string[] }; output: Board }
    'board.load': { input: { refresh?: boolean } | undefined; output: Board }
    /** One item's full content, as `orca bot item show` gives it. */
    'item.show': { input: { hostId?: string; number: number }; output: ItemDetail }
    /** Shows the bot's chat or workspace, where the person answers. */
    'chat.open': {
      input: { hostId?: string; chatId?: string | null; bot?: string }
      output: {
        opened: boolean
        reason?: string
        code?: 'closed' | 'missing_bot' | 'permission' | 'cli_error' | 'gone'
      }
    }
    /** Unfolds one item in every open panel: what a command or `orca plugin dev request` uses to show it. */
    'item.focus': { input: FocusRequest; output: { posted: boolean } }
    /** Delivers verified answers by bot webhook or local chat handoff. */
    'item.answer': {
      input: {
        hostId?: string
        number: number
        answers: { question: string; reply: string; selectedOption?: string }[]
        expectedVersion?: string | number | null
        expectedQuestionEventId?: string | null
      }
      output: {
        sent: boolean
        stale?: boolean
        reason?: string
        error?: string
        question?: string
        outcome?: 'unknown'
        deliveryOnly?: boolean
      }
    }
    /** Sets an item aside until a time, or brings it back with null; kept in the plugin's own store. */
    'item.snooze': { input: { hostId?: string; number: number; until: number | null }; output: Board }
  }
  interface PluginPanelEvents {
    'item.focus': FocusRequest
    /** What the bots show changed since the panel last heard. */
    'board.changed': Board
  }
}
