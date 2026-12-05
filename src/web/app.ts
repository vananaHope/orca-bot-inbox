// The panel: a header that says what waits on you, a strip of bot tiles to filter by, then the
// items grouped by status. A press unfolds an item; its bot's chat is one more press away.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact.mjs'
import { CLOSED_QUERY_BYTES, itemKey, numberQuery, queryBytes, searchMatches, shorten, whenLabel } from '../items'
import { t } from '../i18n'
import type {
  ActionKind,
  Board,
  BotItem,
  ClosedItemSummary,
  ClosedPage,
  FocusRequest,
  ItemDetail,
  ItemStatus,
  LinkedPr,
  PendingAction
} from '../protocol'
import { plainText } from '../detail'
import { copyText } from './clipboard'
import {
  defaultHook,
  hookEntries,
  hookKey,
  hookSummary,
  reasonOf,
  WebhookCard,
  type HookEntry,
  type HookPhase,
  type HookSaveResult
} from './webhook'
import { parseInline, parseMarkdown, type Inline } from './markdown'
import {
  askOf,
  botLabel,
  buildView,
  closedTodayOf,
  detailText,
  isOlder,
  validDetails,
  compressTimeline,
  DEFAULT_FOLDS,
  DEFAULT_OPEN,
  highlight,
  kpiTiles,
  openGroups,
  pendingOf,
  previewDetail,
  readFoldSettings,
  searchNeedle,
  workerChips,
  type FoldSettings,
  type KpiTile,
  hostChips,
  initials,
  isDetailFresh,
  readSeen,
  seedSeen,
  isUnread,
  seenValue,
  isSnoozed,
  moreLabel,
  prSummary,
  snoozeChoices,
  toggleHost,
  type BotChip,
  type GroupKey,
  type GroupView,
  type HostChip
} from './view'

export function requestPanelAction<K extends 'item.answer' | 'item.action'>(
  name: K,
  input: import('orca/host').PluginRequestInput<K>
) {
  return orca.plugin.request(name, input, { timeoutMs: 60_000 })
}

const REFRESH_EVERY_MS = 3 * 60_000
const SEEN_KEY = 'seen'
/** How long a reply sent from a row can still be taken back. */
const UNDO_MS = 4_000
const FIRST_READ_RETRIES = 3
const RETRY_AFTER_MS = 3_000

const PATHS = {
  refresh: [
    'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
    'M21 3v5h-5',
    'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
    'M8 16H3v5'
  ],
  chevron: ['m9 18 6-6-6-6'],
  keyboard: [
    'M10 8h.01',
    'M12 12h.01',
    'M14 8h.01',
    'M16 12h.01',
    'M18 8h.01',
    'M6 8h.01',
    'M7 16h10',
    'M8 12h.01',
    'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z'
  ],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7v5l3 2'],
  check: ['M20 6 9 17l-5-5'],
  monitor: ['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z', 'M8 21h8', 'M12 17v4'],
  server: [
    'M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z',
    'M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z',
    'M6 6h.01',
    'M6 18h.01'
  ],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  webhook: [
    'M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2',
    'm6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06',
    'm12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8'
  ]
} as const

function Icon({ name, size = 14, spin = false }: { name: keyof typeof PATHS; size?: number; spin?: boolean }) {
  return html`<svg
    class=${`icon${spin ? ' spin' : ''}`}
    width=${size}
    height=${size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    ${PATHS[name].map((d) => html`<path d=${d} />`)}
  </svg>`
}

/** Linear-style status rings: needs you is a filled amber dot, in progress half full, waiting a quarter, planned dashed. */
function StatusRing({ status }: { status: GroupKey }) {
  if (status === 'snoozed')
    return html`<svg class="icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--waiting)" stroke-width="1.5" />
      <path d="M7 4.2V7l1.9 1.2" fill="none" stroke="var(--waiting)" stroke-width="1.3" stroke-linecap="round" />
    </svg>`
  const color = {
    needs_you: 'var(--needs)',
    in_progress: 'var(--progress)',
    waiting: 'var(--waiting)',
    planned: 'var(--waiting)'
  }[status]
  return html`<svg class="icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <circle
      cx="7"
      cy="7"
      r="5.5"
      fill="none"
      stroke=${color}
      stroke-width="1.5"
      stroke-dasharray=${status === 'planned' ? '2 1.6' : 'none'}
    />
    ${status === 'needs_you' ? html`<circle cx="7" cy="7" r="2.6" fill=${color} />` : null}
    ${status === 'in_progress' ? html`<path d="M7 3.5 A3.5 3.5 0 0 1 7 10.5 Z" fill=${color} />` : null}
    ${status === 'waiting' ? html`<path d="M7 7 L7 3.5 A3.5 3.5 0 0 1 10.5 7 Z" fill=${color} />` : null}
  </svg>`
}

function Avatar({ name, src, size, remote }: { name: string; src: string | null; size: number; remote: boolean }) {
  if (src)
    return html`<img
      class="avatar"
      src=${src}
      alt=""
      width=${size}
      height=${size}
      style=${`width:${size}px;height:${size}px`}
    />`
  return html`<span
    class=${`avatar fallback${remote ? ' remote' : ''}`}
    style=${`width:${size}px;height:${size}px`}
    aria-hidden="true"
    >${initials(name)}</span
  >`
}

/** The hosts the panel reads, once a remote server is paired: each press adds one or takes one away. */
function HostStrip({
  hosts,
  updating,
  onToggle
}: {
  hosts: HostChip[]
  updating: boolean
  onToggle: (id: string) => void
}) {
  if (!hosts.length) return null
  const strings = t().panel
  return html`<div class="hosts" role="group" aria-label=${strings.chooseHosts} aria-busy=${updating}>
    ${hosts.map((host) => {
      const status =
        host.state === 'failed'
          ? strings.hostUnreachable(host.reason)
          : host.state === 'partial'
            ? strings.partial
            : host.state === 'reading'
              ? strings.hostReading
              : null
      const hint = host.last
        ? strings.hostLast
        : host.selected
          ? strings.hostHide(host.name)
          : strings.hostShow(host.name)
      return html`<button
        class=${`host ${host.state}`}
        key=${host.id}
        data-host=${host.id}
        aria-pressed=${host.selected}
        aria-disabled=${host.last}
        aria-label=${status ? `${host.name}, ${status}` : host.name}
        title=${[status, hint].filter(Boolean).join('\n')}
        onClick=${() => onToggle(host.id)}
      >
        <${Icon} name=${host.remote ? 'server' : 'monitor'} size=${12} />
        <span class="truncate">${host.name}</span>
        ${host.state === 'failed' || host.state === 'partial' ? html`<span class="host-flag" aria-hidden="true">!</span>` : null}
      </button>`
    })}
    ${
      updating
        ? html`<span class="hosts-note" role="status"
            ><${Icon} name="refresh" size=${11} spin=${true} />${strings.hostsUpdating}</span
          >`
        : null
    }
  </div>`
}

/** Which host an item or a bot lives on, shown only once there is more than this computer to tell apart. */
function HostBadge({ name, remote }: { name: string; remote: boolean }) {
  const strings = t().panel
  return html`<span class="host-badge truncate" title=${remote ? strings.itemOnRemote(name) : strings.itemOn(name)}
    >${name}</span
  >`
}

function BotStrip({
  bots,
  current,
  onPick
}: {
  bots: BotChip[]
  current: string | null
  onPick: (bot: string | null) => void
}) {
  const strings = t().panel
  return html`<div class="bots" role="group" aria-label=${strings.filterByBot}>
    <button class="bot all" aria-pressed=${current === null} onClick=${() => onPick(null)}>${strings.all}</button>
    ${bots.map(
      (bot) =>
        html`<button
          class=${`bot${bot.shared ? ' shared' : ''}`}
          aria-pressed=${current === bot.key}
          title=${strings.botTitle(bot.host ? strings.onHost(bot.name, bot.host) : bot.name, bot.needsYou, bot.open)}
          aria-label=${strings.botLabel(bot.host ? strings.onHost(bot.name, bot.host) : bot.name, bot.needsYou)}
          onClick=${() => onPick(current === bot.key ? null : bot.key)}
        >
          <${Avatar} name=${bot.name} src=${bot.avatar} size=${26} remote=${bot.remote} />
          ${bot.shared ? html`<span class="bot-host truncate" aria-hidden="true">${bot.host}</span>` : null}
          ${bot.needsYou ? html`<span class="count" aria-hidden="true">${bot.needsYou}</span>` : null}
        </button>`
    )}
  </div>`
}

/**
 * A detail being read, read, or not readable. `preview` is what the row already carried: shown at
 * once while `item.show` reads the rest (the history, a comment that explains), never sent against.
 */
type DetailState =
  | { status: 'loading' }
  | { status: 'preview'; detail: ItemDetail; failed?: string }
  | { status: 'ready'; detail: ItemDetail }
  | { status: 'failed'; reason: string }

/** The text with each match of the search marked. */
function Marked({ text, needle }: { text: string; needle: string }) {
  return highlight(text, needle).map((part) => (part.hit ? html`<mark>${part.text}</mark>` : part.text))
}

/** An action sent from the panel, as the panel saw it go: under way, gone, refused, or of unknown outcome. */
type PanelAction = Exclude<ActionKind, 'answer_decision'>
type ActionPhase =
  | { action: PanelAction; phase: 'sending' | 'sent' | 'unknown' }
  | { action: PanelAction; phase: 'failed'; error: string }

/** What a row says of its latest action: what the panel sent, then what the worker still waits to see. */
function actionNote(state: ActionPhase | undefined, pending: PendingAction | null): string | null {
  const strings = t().panel.act
  if (state?.phase === 'sending') return strings.sending
  if (state?.phase === 'unknown') return strings.unknown
  if (pending) return pending.timedOut ? strings.timedOut : strings.confirming
  return null
}

const ACTION_FIELD = { comment: 'text', cancel: 'reason', done: 'note', reopen: 'note' } as const

type HookSetup = { failing: boolean; onSetup: () => void }

/** A key pressed while an input method (Korean, Japanese…) still composes: its Enter confirms the text, never sends. */
const composing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229

/**
 * Comment, done, cancel or reopen from the panel, through the bot's action webhook. Done and cancel
 * ask for a second press; after an outcome Orca could not confirm, sending again takes a press that
 * says the chat was checked: nothing is ever sent again on its own.
 */
function ActionBar({
  closed,
  enabled,
  state,
  pending,
  setup = null,
  onAction
}: {
  closed: boolean
  enabled: boolean
  state: ActionPhase | undefined
  pending: PendingAction | null
  /** The bot's webhook to set up, or to save again when its secret cannot be read: opens the card on it. */
  setup?: HookSetup | null
  onAction: (action: PanelAction, text: string, confirmed: boolean) => void
}) {
  const [mode, setMode] = useState<PanelAction | null>(null)
  const [text, setText] = useState('')
  const strings = t().panel.act
  const kinds = closed ? (['comment', 'reopen'] as const) : (['comment', 'done', 'cancel'] as const)
  const busy = state?.phase === 'sending'
  const unknown = state?.phase === 'unknown'
  const required = mode === 'comment' || mode === 'cancel'
  const can = !!mode && enabled && !busy && (!required || !!text.trim())
  const submit = () => {
    if (!can || !mode) return
    onAction(mode, text.trim(), unknown)
    setMode(null)
    setText('')
  }
  const note = actionNote(state, pending)
  const line =
    state?.phase === 'failed'
      ? html`<p class="note error" role="alert">${strings.failed(state.error)}</p>`
      : note
        ? html`<p class=${`note ${unknown || pending?.timedOut ? 'warn' : 'muted'}`} role="status">${note}</p>`
        : state?.phase === 'sent'
          ? html`<p class="note muted" role="status">${strings.sent(strings[state.action])}</p>`
          : null
  return html`<div class="action-area">
    <div class="action-bar" role="group" aria-label=${strings.label}>
      ${kinds.map(
        (kind) =>
          html`<button
            class="act"
            data-action=${kind}
            aria-pressed=${mode === kind}
            disabled=${!enabled || busy}
            title=${enabled ? '' : strings.needsWebhook}
            onClick=${() => {
              setMode(mode === kind ? null : kind)
              setText('')
            }}
          >
            ${strings[kind]}
          </button>`
      )}
    </div>
    ${
      mode
        ? html`<div class="action-form">
            <input
              class="own"
              type="text"
              maxlength="4000"
              aria-label=${mode === 'comment' ? strings.commentPlaceholder : mode === 'cancel' ? strings.reasonPlaceholder : strings.notePlaceholder}
              placeholder=${mode === 'comment' ? strings.commentPlaceholder : mode === 'cancel' ? strings.reasonPlaceholder : strings.notePlaceholder}
              value=${text}
              onInput=${(event: Event) => setText((event.target as HTMLInputElement).value)}
              onKeyDown=${(event: KeyboardEvent) => {
                if (composing(event)) return
                // after an unknown outcome only the button that says so sends again
                if (event.key === 'Enter' && mode === 'comment' && !unknown && !event.repeat) submit()
                if (event.key === 'Escape') setMode(null)
              }}
            />
            <div class="action-buttons">
              <button class="act primary" data-submit=${mode} disabled=${!can} onClick=${submit}>
                ${unknown ? strings.resend : mode === 'done' || mode === 'cancel' ? strings.confirm(strings[mode]) : strings.submit}
              </button>
              <button class="act" onClick=${() => setMode(null)}>${strings.close}</button>
            </div>
          </div>`
        : null
    }
    ${
      !enabled
        ? html`<div class="hook-hint">
            <p class="note muted small">${strings.needsWebhook}</p>
            ${setup ? html`<button class="link hook-open" onClick=${setup.onSetup}>${t().panel.hook.setUp}</button>` : null}
          </div>`
        : setup?.failing
          ? html`<div class="hook-hint">
              <p class="note warn small">${t().panel.hook.secretNote}</p>
              <button class="link hook-open" onClick=${setup.onSetup}>${t().panel.hook.fix}</button>
            </div>`
          : null
    }
    ${line}
  </div>`
}

/** The history, newest first, with runs of status moves and of one side's events folded into one line. */
function Timeline({ history, all, now }: { history: ItemDetail['history']; all: boolean; now: number }) {
  const strings = t().panel
  const [open, setOpen] = useState<string[]>([])
  const entries = compressTimeline(history)
  const shown = all ? entries : entries.slice(0, HISTORY_SHOWN)
  const line = (event: ItemDetail['history'][number]) =>
    html`<li title=${event.text}>
      <span class="muted tabular when">${whenLabel(event.at, now)}</span>
      <span class="clamp2"
        >${event.who === 'owner' ? html`<strong>${strings.you} · </strong>` : null}${event.text}</span
      >
    </li>`
  return html`<ol class="events">
    ${shown.map((entry) => {
      if (entry.kind === 'event') return line(entry.event)
      const id = `${entry.events[0]!.at}:${entry.events.length}:${entry.reason}`
      const unfolded = open.includes(id)
      const latest = entry.events[0]!
      const summary =
        entry.reason === 'status'
          ? strings.runStatus(entry.events.length, latest.text)
          : strings.runSource(entry.who === 'owner' ? strings.you : strings.runBot, entry.events.length)
      return html`<li class="run">
        <span class="muted tabular when">${whenLabel(latest.at, now)}</span>
        <span>
          <button
            class="link run-head"
            aria-expanded=${unfolded}
            onClick=${() => setOpen(unfolded ? open.filter((other) => other !== id) : [...open, id])}
          >
            ${summary} · ${unfolded ? strings.runCollapse : strings.runExpand}
          </button>
          ${
            unfolded
              ? html`<ol class="events nested">
                  ${entry.events.map(line)}
                </ol>`
              : null
          }
        </span>
      </li>`
    })}
  </ol>`
}

/** Older entries past this many lines wait behind "Show N older". */
function timelineLength(history: ItemDetail['history']) {
  return compressTimeline(history).length
}

/** Past this many characters the description folds under "Details", so the decision stays on screen. */
const LONG_DESCRIPTION = 480
const HISTORY_SHOWN = 5

function InlineText({ parts }: { parts: Inline[] }) {
  return parts.map((part) =>
    part.kind === 'strong'
      ? html`<strong>${part.text}</strong>`
      : part.kind === 'em'
        ? html`<em>${part.text}</em>`
        : part.kind === 'code'
          ? html`<code>${part.text}</code>`
          : part.text
  )
}

function Markdown({ source }: { source: string }) {
  return html`<div class="md">
    ${parseMarkdown(source).map((block) => {
      switch (block.kind) {
        case 'heading':
          return html`<p class=${`md-h md-h${Math.min(block.level, 3)}`}><${InlineText} parts=${block.inline} /></p>`
        case 'paragraph':
          return html`<p><${InlineText} parts=${block.inline} /></p>`
        case 'quote':
          return html`<blockquote><${InlineText} parts=${block.inline} /></blockquote>`
        case 'code':
          return html`<pre><code>${block.text}</code></pre>`
        case 'rule':
          return html`<hr />`
        case 'list':
          return block.ordered
            ? html`<ol>
                ${block.items.map((parts) => html`<li><${InlineText} parts=${parts} /></li>`)}
              </ol>`
            : html`<ul>
                ${block.items.map((parts) => html`<li><${InlineText} parts=${parts} /></li>`)}
              </ul>`
      }
    })}
  </div>`
}

/** A fold with its label and a count, as the groups have: closed until the person opens it. */
function Fold({
  label,
  note,
  open,
  onToggle,
  children
}: {
  label: string
  note?: string
  open: boolean
  onToggle: () => void
  children: unknown
}) {
  return html`<section class="fold">
    <button class="fold-head" aria-expanded=${open} onClick=${onToggle}>
      <span class="chevron"><${Icon} name="chevron" size=${11} /></span>
      <span class="fold-label">${label}</span>
      ${note ? html`<span class="muted tabular">${note}</span>` : null}
    </button>
    ${open ? html`<div class="fold-body">${children}</div>` : null}
  </section>`
}

/** The pull requests linked to the item, each opening on GitHub: merging stays where its checks are. */
function PullRequests({ prs }: { prs: LinkedPr[] }) {
  if (!prs.length) return null
  return html`<section class="prs" aria-label=${t().panel.linkedPrs}>
    ${prs.map((pr) => {
      const summary = prSummary(pr)
      return html`<button
        class="pr"
        title=${pr.url}
        aria-label=${t().panel.openPr(`${pr.repo}#${pr.number}`, pr.state ? summary.label : null)}
        onClick=${() => void orca.shell?.openExternal(pr.url)}
      >
        ${pr.state ? html`<span class=${`chip ${summary.tone}`}>${summary.label}</span>` : html`<span class="chip muted">PR</span>`}
        <span class="pr-title clamp1">${pr.title ?? `${pr.repo}#${pr.number}`}</span>
        <span class="muted tabular">${pr.title ? `${pr.repo.split('/')[1]}#${pr.number}` : ''}</span>
        <${Icon} name="external" size=${11} />
      </button>`
    })}
  </section>`
}

/**
 * Sets the item aside until a later morning, or brings it back; a snooze made in Orca is only
 * shown. A quiet action beside the answer, never its equal: its menu names each day and hour.
 */
function Snooze({
  item,
  local,
  onSnooze
}: {
  item: BotItem
  local: boolean
  onSnooze: (until: number | null) => void
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const now = Date.now()
  const strings = t().panel
  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) trigger.current?.focus()
  }
  useEffect(() => {
    if (!open) return
    anchor.current?.querySelector<HTMLButtonElement>('.menu button')?.focus()
    const outside = (event: PointerEvent) => {
      if (!anchor.current?.contains(event.target as Node)) close(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  if (isSnoozed(item, now))
    return local
      ? html`<button class="quiet" onClick=${() => onSnooze(null)}>
          <${Icon} name="clock" size=${13} />${strings.snoozedBringBack(dayLabel(item.snoozedUntil!))}
        </button>`
      : html`<span class="quiet static"
          ><${Icon} name="clock" size=${13} />${strings.snoozedInOrca(dayLabel(item.snoozedUntil!))}</span
        >`
  return html`<span
    class="menu-anchor"
    ref=${anchor}
    onKeyDown=${(event: KeyboardEvent) => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation()
        close(true)
      }
    }}
    onFocusOut=${(event: FocusEvent) => {
      if (open && !anchor.current?.contains(event.relatedTarget as Node | null)) close(false)
    }}
  >
    <button
      class="quiet"
      ref=${trigger}
      aria-expanded=${open}
      aria-controls=${`snooze-${item.key}`}
      onClick=${() => setOpen(!open)}
    >
      <${Icon} name="clock" size=${13} />${strings.snooze}
    </button>
    ${
      open
        ? html`<span class="menu" id=${`snooze-${item.key}`} aria-label=${strings.snoozeMenu}>
            ${snoozeChoices(now).map(
              (choice) =>
                html`<button
                  aria-label=${choice.name}
                  onClick=${() => {
                    setOpen(false)
                    onSnooze(choice.until)
                  }}
                >
                  <span>${choice.label[0]!.toUpperCase()}${choice.label.slice(1)}</span>
                  <span class="muted tabular">${choice.when}</span>
                </button>`
            )}
          </span>`
        : null
    }
  </span>`
}

/** The detail's first line after the bot's name: what the bot does with the card now. */
function waitLine(item: BotItem): string {
  const line = t().panel.waitLine
  if (item.status === 'needs_you') return item.answeredAt ? line.answered : line.needsYou
  if (item.status === 'waiting') return line.waiting
  if (item.status === 'in_progress') return line.working
  return line.planned
}

const dayLabel = (at: number) => t().dayLabel(at)

type Draft = { picked: Record<number, string>; typed: Record<number, string> }
const emptyDraft: Draft = { picked: {}, typed: {} }
const replyKey = (item: BotItem) => JSON.stringify([item.hostId, item.bot, item.number, item.questionId])

function Detail({
  item,
  hostName,
  state,
  opening,
  onOpenChat,
  draft,
  onDraft,
  onDelivery,
  onRefreshDetail,
  openNote,
  snoozedHere,
  onSnooze,
  quick,
  actionBar = null,
  needle = '',
  folds = []
}: {
  item: BotItem
  hostName: string | null
  state: DetailState | undefined
  actionBar?: unknown
  needle?: string
  opening: boolean
  onOpenChat: (copy?: string) => void
  draft: Draft
  onDraft: (draft: Draft) => void
  onDelivery: (next: QuickState) => void
  onRefreshDetail: () => void
  openNote: { text: string; error: boolean } | null
  snoozedHere: boolean
  onSnooze: (until: number | null) => void
  quick?: QuickState
  folds?: FocusRequest['open']
}) {
  const later = html`<${Snooze} item=${item} local=${snoozedHere} onSnooze=${onSnooze} />`
  const strings = t().panel
  const [explained, setExplained] = useState(false)
  // "Read more" only when three lines really cut the text, measured once it is drawn
  const clampRef = useRef<HTMLDivElement | null>(null)
  const [clipped, setClipped] = useState(false)
  useEffect(() => {
    const element = clampRef.current
    if (element && !explained) setClipped(element.scrollHeight > element.clientHeight + 1)
  })
  const [descriptionOpen, setDescriptionOpen] = useState<boolean | null>(folds.includes('detail') ? true : null)
  // what is shown: the row's preview at once, then what item.show read; only the latter is sent against
  const content = state?.status === 'ready' || state?.status === 'preview' ? state.detail : null
  const authoritative = state?.status === 'ready'
  // the description's fold is set once, by the first content shown: item.show arriving never folds it
  const descriptionDefault = useRef<boolean | null>(null)
  if (descriptionDefault.current === null && content)
    descriptionDefault.current = (content.description?.length ?? 0) <= LONG_DESCRIPTION && !content.explanation
  const [historyOpen, setHistoryOpen] = useState(folds.includes('history'))
  const [historyAll, setHistoryAll] = useState(false)
  // per question: the reply picked in its list, or what the person typed instead
  const { picked, typed } = draft
  const sending = quick
  const busy = useRef(false)
  const sendNote = typeof sending === 'object' ? sending.error : null
  const now = Date.now()
  const decisions = content?.decisions ?? []
  const detailFresh = !!content && isDetailFresh(content, item)
  const replyOf = (index: number) => (typed[index]?.trim() ? typed[index]!.trim() : (picked[index] ?? ''))
  // the panel delivers a handoff for the displayed question; Orca's own chat stays one press away
  const deliveredPending = item.status === 'needs_you' && item.answeredAt !== null
  const remote = item.hostId !== 'local' && !item.webhookConfigured
  const canAnswer =
    decisions.length > 0 && item.status === 'needs_you' && detailFresh && sending !== 'sent' && !deliveredPending
  const ready = canAnswer && authoritative && decisions.every((_, index) => replyOf(index))
  const uncertain = typeof sending === 'object' && !!sending.unknown
  async function send(): Promise<void> {
    if (remote || !ready || busy.current || sending === 'sending' || sending === 'pending' || state?.status !== 'ready')
      return
    busy.current = true
    onDelivery('sending')
    try {
      const answer = await requestPanelAction('item.answer', {
        number: item.number,
        hostId: item.hostId,
        answers: decisions.map((decision, index) => ({
          question: plainText(decision.question),
          reply: replyOf(index),
          ...(!typed[index]?.trim() && { selectedOption: picked[index] })
        })),
        expectedVersion: state.detail.version,
        expectedQuestionEventId: state.detail.questionEventId
      })
      if (answer.stale) {
        onDelivery({ error: answer.error ?? answer.reason ?? t().questionChanged })
        onRefreshDetail()
        return
      }
      if (answer.sent) onDelivery('sent')
      else
        onDelivery({
          error:
            answer.outcome === 'unknown' ? t().webhook.uncertain : (answer.error ?? answer.reason ?? strings.notSent),
          unknown: answer.outcome === 'unknown'
        })
    } catch (failure) {
      // the request may have reached the worker: what happened to it is not known here
      onDelivery({ error: failure instanceof Error ? failure.message : String(failure), unknown: true })
    } finally {
      busy.current = false
    }
  }
  const single = decisions.length === 1 && replyOf(0) && !typed[0]?.trim() ? replyOf(0) : null
  // a message in the chat, never the owner's approval in Orca: it says so right under the button
  const submit =
    canAnswer && !remote
      ? html`<div class="submit">
          <button
            class="send-answer"
            disabled=${!ready || sending === 'sending' || sending === 'pending'}
            onClick=${() => void send()}
          >
            <span class="truncate"
              >${sending === 'sending' ? strings.sending : !authoritative ? strings.checkingDetail : uncertain ? strings.act.resend : strings.send(single)}</span
            >
          </button>
          <p class="note muted delivery-only">
            ${item.webhookConfigured ? strings.webhookDelivery : strings.deliveryOnly}
          </p>
        </div>`
      : null
  const copy = decisions
    .flatMap((decision, index) => {
      const reply = replyOf(index)
      return reply ? [decisions.length === 1 ? reply : plainText(decision.question) + '\n' + reply] : []
    })
    .join('\n\n')
  const chat =
    item.chatId || item.bot
      ? html`<button
          class="open-chat"
          onClick=${() => onOpenChat()}
          aria-busy=${opening}
          aria-label=${strings.openChatOf(hostName ? strings.onHost(item.bot, hostName) : item.bot)}
        >
          <span class="truncate">${opening ? strings.openingChat : strings.openChat}</span
          ><${Icon} name="external" size=${12} />
        </button>`
      : null
  // setting aside is for what waits on you: a card the bot holds is not yours to postpone
  const snoozable = item.status === 'needs_you' || isSnoozed(item, now)
  // Open chat comes first, above the question: every item can be settled there, a remote one only there
  const actions = html`<div class="actions">${chat}${!snoozable ? null : later}</div>
    ${actionBar}
    ${openNote ? html`<p class=${openNote.error ? 'note error' : 'note muted'} role="status">${openNote.text}</p>` : null}
    ${remote && item.status === 'needs_you' ? html`<p class="note remote-note">${t().remoteReadOnly}</p>` : null}`
  const badges = html`${hostName ? html`<${HostBadge} name=${hostName} remote=${remote} />` : null}${
    remote ? html`<span class="read-only">${strings.readOnly}</span>` : null
  }`
  const header = html`<p class="who">
    <span class=${`dot ${item.status}`}></span><strong>${item.bot}</strong> ${waitLine(item)}${badges}
  </p>`
  const sentNote = sendNote
    ? html`<p class="note error" role="alert">${sendNote}</p>`
    : sending === 'sent'
      ? html`<p class="sent" role="status"><${Icon} name="check" size=${12} />${strings.sentTo(item.bot)}</p>`
      : deliveredPending
        ? html`<p class="sent" role="status">
            <${Icon} name="check" size=${12} />${strings.deliveredPending(item.bot, t().time(item.answeredAt!))}
          </p>`
        : null
  if (!state || state.status === 'loading' || !content)
    return html`<div class="detail">
      ${header}${actions}
      ${
        state?.status === 'failed'
          ? html`<p class="note error" role="alert">
              ${strings.unreadableContent(state.reason)}
              <button class="link" onClick=${onRefreshDetail}>${strings.retry}</button>
            </p>`
          : html`<div class="skeleton small" aria-hidden="true"></div>
              <p class="note muted" role="status">${strings.loadingItem}…</p>`
      }
    </div>`
  const detail = content
  const asks = detail.decisions.length > 0
  // with an explanation above, the description folds even when short: the same facts are not shown twice
  const showDescription = descriptionOpen ?? descriptionDefault.current ?? false
  const entries = timelineLength(detail.history)
  return html`<div class="detail">
    <section class="decision" aria-label=${asks ? strings.botAsks : strings.itemStands}>
      ${header}${actions}
      ${
        asks
          ? detail.decisions.map(
              (decision, index) =>
                html`<div class="ask-block">
                  <p class="q">
                    ${detail.decisions.length > 1 ? html`<span class="q-n tabular">${index + 1}.</span>` : null}<${InlineText}
                      parts=${parseInline(decision.question)}
                    />
                  </p>
                  ${
                    decision.replies.length
                      ? html`<ol class="replies cards" aria-label=${strings.suggested}>
                            ${decision.replies.slice(0, 5).map((reply, at) => {
                              const label = plainText(reply.label)
                              const chosen = picked[index] === label && !typed[index]?.trim()
                              const inner = html`<span class="k tabular">${at + 1}</span>
                                <span class="label">${label}</span>
                                ${reply.recommended ? html`<span class="tag">${strings.recommended}</span>` : html`<span></span>`}`
                              return html`<li class=${reply.recommended ? 'card recommended' : 'card'}>
                                ${
                                  canAnswer
                                    ? html`<button
                                        class=${`reply${chosen ? ' chosen' : ''}`}
                                        disabled=${sending === 'sending'}
                                        aria-pressed=${chosen}
                                        onClick=${() => {
                                          onDraft({
                                            picked: { ...picked, [index]: label },
                                            typed: { ...typed, [index]: '' }
                                          })
                                        }}
                                      >
                                        ${inner}
                                      </button>`
                                    : inner
                                }
                              </li>`
                            })}
                          </ol>
                          ${decision.replies.length > 5 ? html`<p class="muted small">${strings.moreReplies(decision.replies.length - 5)}</p>` : null}`
                      : null
                  }
                  ${
                    canAnswer
                      ? html`<input
                          class="own"
                          disabled=${sending === 'sending'}
                          type="text"
                          maxlength="1000"
                          aria-label=${decision.replies.length ? strings.ownAnswer : strings.yourAnswer}
                          placeholder=${decision.replies.length ? strings.writeOwn : strings.write}
                          value=${typed[index] ?? ''}
                          onInput=${(event: Event) => {
                            const value = (event.target as HTMLInputElement).value
                            onDraft({ picked, typed: { ...typed, [index]: value } })
                          }}
                          onKeyDown=${(event: KeyboardEvent) => {
                            if (composing(event) || event.repeat) return
                            if (event.key === 'Enter' && !remote && ready && !uncertain) void send()
                          }}
                        />`
                      : remote || decision.replies.length
                        ? null
                        : html`<p class="free muted">${strings.freeAnswer}</p>`
                  }
                </div>`
            )
          : item.waitsOn
            ? html`<p class="q waits">${item.waitsOn}</p>`
            : null
      }
      ${detail.moreDecisions ? html`<p class="muted small">${strings.moreQuestions(detail.moreDecisions)}</p>` : null}
      ${canAnswer && copy ? html`<button class="copy-chat" disabled=${opening || sending === 'sending'} onClick=${() => onOpenChat(copy)}>${strings.copyChat}</button>` : null}
      ${submit}${sentNote}
    </section>
    ${
      detail.explanation
        ? html`<div class=${`explanation${asks ? '' : ' news'}`}>
            <div class=${explained ? '' : 'clamp3'} ref=${clampRef}><${Markdown} source=${detail.explanation} /></div>
            ${
              explained || clipped
                ? html`<button class="link" aria-expanded=${explained} onClick=${() => setExplained(!explained)}>
                    ${explained ? strings.showLess : strings.readMore}
                  </button>`
                : null
            }
          </div>`
        : null
    }
    <${PullRequests} prs=${item.prs} />
    ${
      detail.description
        ? html`<${Fold}
            label=${strings.details}
            open=${showDescription}
            onToggle=${() => setDescriptionOpen(!showDescription)}
          >
            <${Markdown} source=${detail.description} />
          <//>`
        : null
    }
    ${
      // not read yet, unreadable, or read and empty: three different things, said differently
      state.status === 'preview'
        ? state.failed
          ? html`<p class="note error history-state" role="alert">
              ${strings.historyFailed(state.failed)}
              <button class="link" onClick=${onRefreshDetail}>${strings.retry}</button>
            </p>`
          : html`<p class="note muted history-state" role="status">${strings.loadingHistory}</p>`
        : detail.history.length
          ? html`<${Fold}
              label=${strings.history}
              note=${String(detail.history.length)}
              open=${historyOpen}
              onToggle=${() => setHistoryOpen(!historyOpen)}
            >
              <${Timeline} history=${detail.history} all=${historyAll} now=${now} />
              ${
                entries > HISTORY_SHOWN
                  ? html`<button class="link" onClick=${() => setHistoryAll(!historyAll)}>
                      ${historyAll ? strings.showLess : strings.older(entries - HISTORY_SHOWN)}
                    </button>`
                  : null
              }
            <//>`
          : html`<p class="note muted history-state">${strings.historyNone}</p>`
    }
  </div>`
}

function Row({
  item,
  hostName,
  opening,
  avatar,
  now,
  showBot,
  expanded,
  detail,
  openNote,
  folds,
  snoozedHere,
  fresh,
  quick,
  selected,
  onToggle,
  onOpenChat,
  draft,
  onDraft,
  onDelivery,
  onRefreshDetail,
  onSnooze,
  onQuick,
  onUndo,
  needle = '',
  note = null,
  actionBar = null
}: {
  needle?: string
  note?: string | null
  actionBar?: unknown
  item: BotItem
  hostName: string | null
  opening: boolean
  avatar: string | null
  now: number
  showBot: boolean
  expanded: boolean
  detail: DetailState | undefined
  openNote: { text: string; error: boolean } | null
  folds: { open: FocusRequest['open']; seq: number } | null
  snoozedHere: boolean
  fresh: boolean
  quick: QuickState | undefined
  selected: boolean
  onToggle: () => void
  onOpenChat: (copy?: string) => void
  draft: Draft
  onDraft: (draft: Draft) => void
  onDelivery: (next: QuickState) => void
  onRefreshDetail: () => void
  onSnooze: (until: number | null) => void
  onQuick: () => void
  onUndo: () => void
}) {
  // every folded row offers its chat first, on hover or keyboard focus; what waits on you adds its triage
  const triage = !expanded && item.status === 'needs_you' && !isSnoozed(item, now)
  const ask = askOf(item)
  // the pull request that most needs a look stands for all of them on the row
  const lead = [...item.prs].sort((a, b) => prSummary(a).rank - prSummary(b).rank)[0]
  const leadSummary = lead ? prSummary(lead) : null
  const strings = t().panel
  const remote = item.hostId !== 'local' && !item.webhookConfigured
  const quickReply = triage && !remote ? item.quickReply : null
  const chatLabel = strings.openChatOf(hostName ? strings.onHost(item.bot, hostName) : item.bot)
  const line =
    showBot || ask
      ? html`<span class="ask clamp1"
          >${showBot ? html`<span class="by"><${Marked} text=${item.bot} needle=${needle} /></span>` : null}${showBot && ask ? ' · ' : ''}<${Marked}
            text=${ask ?? ''}
            needle=${needle}
        /></span>`
      : null
  const workers = workerChips(item)
  const running = workers.filter((worker) => worker.running)
  // the count is the item's own: a board cut to fit keeps only the first workers, to name an agent
  const runningCount = item.runningWorkerCount ?? running.length
  // the chip stays the same element across refreshes: only its count and label change
  const workerChip = runningCount
    ? html`<span
        class="worker-chip"
        title=${strings.workersTitle(workers.map((w) => `${w.running ? '●' : '○'} ${w.label}`).join('\n'))}
        ><span class="pulse" aria-hidden="true"></span
        >${strings.workersRunning(runningCount)}${running[0] ? html`<span class="agent clamp1">${shorten(running[0].label, 18)}</span>` : null}</span
      >`
    : null
  const noteChip = note ? html`<span class="chip pending-chip" role="status">${note}</span>` : null
  const meta =
    hostName || workerChip || noteChip
      ? html`<span class="meta"
          >${hostName ? html`<${HostBadge} name=${hostName} remote=${remote} />` : null}${noteChip}${workerChip}${line}</span
        >`
      : line
  return html`<li
    id=${`item-${item.key}`}
    class=${[expanded ? 'expanded' : 'acts', quickReply ? 'three' : '', selected ? 'selected' : ''].filter(Boolean).join(' ')}
  >
    <button
      class="item"
      data-number=${item.key}
      aria-expanded=${expanded}
      title=${`${item.number} ${item.title}${hostName ? `\n${strings.onHost(item.bot, hostName)}` : ''}${ask ? `\n${ask}` : ''}`}
      onClick=${onToggle}
    >
      <${Avatar} name=${item.bot} src=${avatar} size=${28} remote=${item.hostId !== 'local'} />
      <span class="text">
        <span class=${`title ${expanded ? '' : 'clamp1'}`}
          >${fresh ? html`<span class="fresh" title=${strings.newSince}><span class="visually-hidden">${strings.newPrefix}</span></span>` : null}<${MarkedNumber}
            number=${item.number}
            needle=${needle} /><${Marked} text=${item.title} needle=${needle}
        /></span>
        ${
          quick === 'sent'
            ? html`<span class="ask delivery-state" role="status">${strings.waitLine.answered}</span>`
            : quick === 'sending'
              ? html`<span class="ask delivery-state" role="status">${strings.sending}</span>`
              : expanded
                ? noteChip || workerChip
                  ? html`<span class="meta">${noteChip}${workerChip}</span>`
                  : null
                : meta
        }
      </span>
      <span class="side">
        <span class="age tabular">${whenLabel(item.createdAt, now)}</span>
        ${(() => {
          // one chip under the age, so a row is never taller than its two lines of text: the one that
          // most needs a look wins, and both stay in its tooltip and in the unfolded card
          const prChip =
            lead && leadSummary && !expanded
              ? {
                  tone: leadSummary.tone,
                  text: `PR ${leadSummary.label}${item.prs.length > 1 ? ` +${item.prs.length - 1}` : ''}`
                }
              : null
          const dueChip = item.deadline
            ? { tone: item.deadline.overdue ? 'overdue' : '', text: item.deadline.label }
            : null
          const title = [
            dueChip?.text,
            ...item.prs.map((pr) => strings.prOf(`${pr.repo}#${pr.number}`, prSummary(pr).label))
          ]
            .filter(Boolean)
            .join('\n')
          if (isSnoozed(item, now))
            return expanded
              ? null
              : html`<span class="chip">${strings.snoozedUntil(dayLabel(item.snoozedUntil!))}</span>`
          const chip = dueChip?.tone === 'overdue' ? dueChip : prChip?.tone === 'danger' ? prChip : (dueChip ?? prChip)
          return chip ? html`<span class=${`chip ${chip.tone}`.trim()} title=${title}>${chip.text}</span>` : null
        })()}
      </span>
    </button>
    ${
      expanded
        ? null
        : html`<div class=${`quickbar${(triage && quick) || opening ? ' active' : ''}`}>
            ${
              item.chatId || item.bot
                ? html`<button
                    class="icon-button small chat"
                    onClick=${() => onOpenChat()}
                    aria-busy=${opening}
                    title=${`${chatLabel} (C)`}
                    aria-label=${chatLabel}
                  >
                    <${Icon} name=${opening ? 'refresh' : 'external'} size=${13} spin=${opening} />
                  </button>`
                : null
            }
            ${
              !triage
                ? null
                : quick === 'pending'
                  ? html`<button
                      class="icon-button small undo"
                      onClick=${onUndo}
                      title=${strings.undoTitle(item.quickReply?.label ?? '')}
                      aria-label=${strings.undoLabel(item.quickReply?.label ?? '')}
                    >
                      ${strings.undo}
                    </button>`
                  : quick === 'sending'
                    ? html`<span class="quick-note" role="status" aria-label=${strings.sendingNow}>…</span>`
                    : quick === 'sent' || item.answeredAt !== null
                      ? html`<span
                          class="quick-note sent"
                          role="status"
                          title=${
                            item.answeredAt !== null
                              ? strings.deliveredPending(item.bot, t().time(item.answeredAt))
                              : strings.sentTo(item.bot)
                          }
                          aria-label=${strings.sentShort(item.bot)}
                          ><${Icon} name="check" size=${14}
                        /></span>`
                      : html`${
                            // after an outcome nobody could confirm, sending again goes through the detail
                            quickReply && !(typeof quick === 'object' && quick.unknown)
                              ? html`<button
                                  class="icon-button small send"
                                  onClick=${onQuick}
                                  data-tip=${item.webhookConfigured ? strings.webhookDelivery + ' · ' + quickReply.label : strings.replyTip(quickReply.label, item.bot)}
                                  aria-label=${item.webhookConfigured ? strings.send(quickReply.label) : strings.replyLabel(quickReply.label, item.bot)}
                                >
                                  <${Icon} name="check" size=${14} />
                                </button>`
                              : null
                          }
                          <button
                            class="icon-button small"
                            onClick=${() => onSnooze(snoozeChoices(Date.now())[0]!.until)}
                            title=${strings.snoozeTomorrowKey}
                            aria-label=${strings.snoozeTomorrow}
                          >
                            <${Icon} name="clock" size=${14} />
                          </button>`
            }
          </div>`
    }
    ${!expanded && typeof quick === 'object' ? html`<p class="row-note note error" role="alert">${quick.error}</p>` : null}
    ${
      // a chat opened from the folded row has no detail to say why it failed
      !expanded && openNote
        ? html`<p
            class=${`row-note note ${openNote.error ? 'error' : 'muted'}`}
            role=${openNote.error ? 'alert' : 'status'}
          >
            ${openNote.text}
          </p>`
        : null
    }
    ${
      expanded
        ? html`<${Detail}
            key=${JSON.stringify([folds?.seq, replyKey(item)])}
            quick=${quick}
            draft=${draft}
            onDraft=${onDraft}
            onDelivery=${onDelivery}
            item=${item}
            hostName=${hostName}
            opening=${opening}
            state=${detail}
            onOpenChat=${onOpenChat}
            onRefreshDetail=${onRefreshDetail}
            openNote=${openNote}
            snoozedHere=${snoozedHere}
            onSnooze=${onSnooze}
            actionBar=${actionBar}
            needle=${needle}
            folds=${folds?.open ?? []}
          />`
        : null
    }
  </li>`
}

/** A one-gesture answer from the row: under way, gone, or refused with why. */
type QuickState = 'pending' | 'sending' | 'sent' | { error: string; unknown?: boolean }

type Delivery = Exclude<QuickState, 'sent'> | { sentVersion: BotItem['version'] }
const displayDelivery = (delivery: Delivery | undefined): QuickState | undefined =>
  delivery && typeof delivery === 'object' && 'sentVersion' in delivery ? 'sent' : delivery

type RowActions = {
  opening: (item: BotItem) => boolean
  hostName: (item: BotItem) => string | null
  fresh: (item: BotItem) => boolean
  quick: (item: BotItem) => QuickState | undefined
  onQuick: (item: BotItem) => void
  onUndo: (item: BotItem) => void
  selected: string | null
  expanded: string | null
  details: Record<string, DetailState>
  openNote: { key: string; text: string; error: boolean } | null
  foldsOpen: { key: string; open: FocusRequest['open']; seq: number } | null
  onToggle: (item: BotItem) => void
  onOpenChat: (item: BotItem, copy?: string) => void
  draft: (item: BotItem) => Draft
  onDraft: (item: BotItem, draft: Draft) => void
  onDelivery: (item: BotItem, next: QuickState) => void
  onRefreshDetail: (item: BotItem) => void
  onSnooze: (item: BotItem, until: number | null) => void
  needle: string
  note: (item: BotItem) => string | null
  actionBar: (item: BotItem) => unknown
}

function Group({
  group,
  board,
  showBot,
  actions,
  onToggle,
  onMore,
  onOlder
}: {
  group: GroupView
  board: Board
  showBot: boolean
  actions: RowActions
  onToggle: () => void
  onMore: () => void
  onOlder: () => void
}) {
  const row = (item: BotItem) =>
    html`<${Row}
      key=${item.key}
      item=${item}
      needle=${actions.needle}
      note=${actions.note(item)}
      actionBar=${actions.expanded === item.key ? actions.actionBar(item) : null}
      hostName=${actions.hostName(item)}
      opening=${actions.opening(item)}
      avatar=${item.hostId === 'local' ? (board.avatars[item.bot] ?? null) : null}
      now=${Date.now()}
      showBot=${showBot}
      expanded=${actions.expanded === item.key}
      detail=${actions.details[item.key]}
      openNote=${
        actions.openNote?.key === replyKey(item) ? { text: actions.openNote.text, error: actions.openNote.error } : null
      }
      folds=${actions.foldsOpen?.key === item.key ? actions.foldsOpen : null}
      snoozedHere=${board.snoozedHere.includes(item.key)}
      fresh=${actions.fresh(item)}
      quick=${actions.quick(item)}
      selected=${actions.selected === item.key}
      onToggle=${() => actions.onToggle(item)}
      draft=${actions.draft(item)}
      onDraft=${(draft: Draft) => actions.onDraft(item, draft)}
      onDelivery=${(next: QuickState) => actions.onDelivery(item, next)}
      onOpenChat=${(copy?: string) => actions.onOpenChat(item, copy)}
      onRefreshDetail=${() => actions.onRefreshDetail(item)}
      onSnooze=${(until: number | null) => actions.onSnooze(item, until)}
      onQuick=${() => actions.onQuick(item)}
      onUndo=${() => actions.onUndo(item)}
    />`
  return html`<section class="group">
    <button class="group-head" aria-expanded=${group.open} onClick=${onToggle}>
      <span class="chevron"><${Icon} name="chevron" size=${12} /></span>
      <${StatusRing} status=${group.status} />
      <span class="group-label">${group.label}</span>
      <span class="group-count tabular">${group.count}</span>
    </button>
    ${
      group.open
        ? html`<ul class="rows" aria-label=${group.label}>
              ${group.rows.map(row)}
            </ul>
            ${
              group.hidden > 0 || group.canCollapse
                ? html`<button class="more" onClick=${onMore}>
                    ${group.hidden > 0 ? moreLabel(group.hidden) : t().panel.showLess}
                  </button>`
                : null
            }
            ${
              group.older.length
                ? html`<button class="more older" aria-expanded=${group.olderOpen} onClick=${onOlder}>
                      <span class="chevron"><${Icon} name="chevron" size=${10} /></span
                      >${t().panel.olderFold(group.older.length)}
                    </button>
                    ${
                      group.olderOpen
                        ? html`<ul class="rows older-rows" aria-label=${t().panel.olderFold(group.older.length)}>
                            ${group.older.map(row)}
                          </ul>`
                        : null
                    }`
                : null
            }`
        : null
    }
  </section>`
}
/** How far one closed list was read: the offset of its next page, and whether there is more. */
type ClosedCursor = {
  loaded: boolean
  loading: boolean
  /** Rows read page by page, the offset of the next page: rows reopened since are no longer counted. */
  paged: number
  total: number
  hasMore: boolean
  truncated: boolean
  error: string | null
}
/** The rows read so far, and when each was last read, by item: of two lists, the later read of a row is shown. */
type ClosedState = ClosedCursor & { items: ClosedItemSummary[]; readAt: Record<string, number> }
type ClosedStore = {
  /** The whole list, page by page: what the closed-today tile counts. */
  catalog: ClosedState
  /** The search on screen, page by page as the server answers it: another search starts from nothing. */
  search: (ClosedState & { needle: string }) | null
}
/** A closed read under way: only the latest of its list answers, less every row a board showed open meanwhile. */
type ClosedRead = { mode: 'first' | 'more'; open: Set<string> }
const NO_CLOSED: ClosedState = {
  loaded: false,
  loading: false,
  items: [],
  readAt: {},
  paged: 0,
  total: 0,
  hasMore: false,
  truncated: false,
  error: null
}
const emptyClosed = (): ClosedStore => ({ catalog: NO_CLOSED, search: null })
/** Closed items come a page at a time, only when asked for; the panel keeps at most this many. */
const CLOSED_PAGE = 100
const MAX_CLOSED = 1000
const SEARCH_DEBOUNCE_MS = 200
const closedKey = (row: Pick<ClosedItemSummary, 'hostId' | 'bot' | 'number'>) =>
  JSON.stringify([row.hostId, row.bot, row.number])

/** Whether a board may leave out a row of this host and bot that is still there: cut to fit, or not read whole. */
const unsureOf = (board: Board, item: Pick<BotItem, 'hostId' | 'bot'>) =>
  !!board.truncated ||
  !board.selectedHosts.includes(item.hostId) ||
  board.hosts.find((host) => host.id === item.hostId)?.reachable !== true ||
  board.failures.some((f) => f.hostId === item.hostId && (f.wholeHost || f.bot === item.bot))

/**
 * Whether the closed rows read so far hold every one closed today: rows come latest activity first, and an item
 * closes no later than its last activity, so one from before today means today's are all read. The tile and
 * the list it opens both say so with this.
 */
const todayComplete = (
  list: Pick<ClosedCursor, 'truncated' | 'hasMore'>,
  rows: readonly ClosedItemSummary[],
  startOfToday: number
) => !list.truncated && (!list.hasMore || rows.some((row) => (row.lastActivityAt ?? 0) < startOfToday))

/** Whether a board cut to fit left out the question id of a row that asks one: then no question is known there. */
const questionCut = (board: Pick<Board, 'truncated'>, row: BotItem) =>
  !!board.truncated && row.status === 'needs_you' && row.questionId === null

/** Rows already loaded and newly read, once each, the latest activity first; `newer` keeps a known row instead. */
export function mergeClosed(
  known: readonly ClosedItemSummary[],
  read: readonly ClosedItemSummary[],
  newer: (key: string) => boolean = () => true
): ClosedItemSummary[] {
  const rows = new Map(known.map((row) => [closedKey(row), row]))
  for (const row of read) if (!rows.has(closedKey(row)) || newer(closedKey(row))) rows.set(closedKey(row), row)
  return [...rows.values()].sort(
    (a, b) =>
      (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) ||
      a.hostId.localeCompare(b.hostId) ||
      a.bot.localeCompare(b.bot) ||
      b.number - a.number
  )
}

/** What a search reads of a closed item: what the worker's own closed query matches. */
const closedText = (row: ClosedItemSummary) =>
  [row.number, row.title, row.closeNote, row.bot, row.hostName].filter(Boolean).join('\n').toLocaleLowerCase()
const closedMatches = (row: ClosedItemSummary, needle: string) => searchMatches(needle, row.number, closedText(row))
/** An item number a `#n` search names, marked as the text it found would be. */
const MarkedNumber = ({ number, needle }: { number: number; needle: string }) =>
  html`<span class="number tabular">${numberQuery(needle) === number ? html`<mark>${number}</mark>` : number}</span>`

/** The counts at the top: each pressed shows only its status; the closed tile reads closed items on demand. */
function KpiTiles({
  tiles,
  active,
  onPick
}: {
  tiles: KpiTile[]
  active: KpiTile['key'] | null
  onPick: (key: KpiTile['key']) => void
}) {
  const strings = t().panel
  return html`<div class="kpis" role="group" aria-label=${strings.kpiLabel}>
    ${tiles.map(
      (tile) =>
        html`<button
          class=${`kpi ${tile.key}`}
          data-kpi=${tile.key}
          aria-pressed=${active === tile.key}
          title=${tile.count === null ? strings.kpiUnknown : active === tile.key ? strings.kpiClear(tile.label) : strings.kpiFilter(tile.label)}
          onClick=${() => onPick(tile.key)}
        >
          <span class="kpi-count tabular"
            >${tile.count === null ? '—' : `${tile.count}${tile.partial ? '+' : ''}`}</span
          >
          <span class="kpi-label">${tile.label}</span>
        </button>`
    )}
  </div>`
}

/**
 * Closed items, read only when the person asks: a press loads a page, another the next. A closed
 * item can be commented on or reopened from here, through its bot's action webhook.
 */
function ClosedSection({
  state,
  rows,
  open,
  today,
  partial,
  needle,
  picked,
  acts,
  board,
  hookOf,
  onToggle,
  onLoad,
  onPick,
  onAction
}: {
  hookOf: (row: ClosedItemSummary) => { configured: boolean; setup: HookSetup | null }
  state: ClosedState
  rows: ClosedItemSummary[]
  open: boolean
  today: boolean
  /** Whether the count is short of certain: more to read, or rows not counted. */
  partial: boolean
  needle: string
  picked: string | null
  acts: Record<string, ActionPhase>
  board: Board
  onToggle: () => void
  onLoad: (mode: 'first' | 'more') => void
  onPick: (key: string) => void
  onAction: (row: ClosedItemSummary, action: PanelAction, text: string, confirmed: boolean) => void
}) {
  const strings = t().panel
  const now = Date.now()
  const label = today ? strings.closedToday : strings.closedSection
  // closed today counts what has a closing time today, as the tile does
  const unsure = today ? rows.filter((row) => typeof row.closedAt !== 'number').length : 0
  return html`<section class="group closed-group">
    <button class="group-head" aria-expanded=${open} onClick=${onToggle}>
      <span class="chevron"><${Icon} name="chevron" size=${12} /></span>
      <${Icon} name="check" size=${13} />
      <span class="group-label">${label}</span>
      <span class="group-count tabular">${state.loaded ? `${rows.length - unsure}${partial ? '+' : ''}` : ''}</span>
    </button>
    ${
      open
        ? html`<div class="closed-body">
            ${state.error ? html`<p class="note error" role="alert">${strings.closedFailed(state.error)}</p>` : null}
            ${
              state.loaded
                ? rows.length
                  ? html`<ul class="rows closed-rows" aria-label=${label}>
                      ${rows.map((row) => {
                        const key = itemKey(row.hostId, row.number)
                        const id = closedKey(row)
                        const unfolded = picked === id
                        return html`<li key=${id} class=${unfolded ? 'expanded' : ''}>
                          <button
                            class="item closed-item"
                            data-closed=${id}
                            aria-expanded=${unfolded}
                            onClick=${() => onPick(id)}
                          >
                            <span class=${`closed-dot ${row.status}`} aria-hidden="true"></span>
                            <span class="text">
                              <span class="title clamp1"
                                ><${MarkedNumber} number=${row.number} needle=${needle} /><${Marked}
                                  text=${row.title}
                                  needle=${needle}
                              /></span>
                              <span class="ask clamp1"
                                ><span class="by"><${Marked} text=${row.bot} needle=${needle} /></span
                                >${row.closeNote ? ' · ' : ''}<${Marked} text=${row.closeNote ?? ''} needle=${needle}
                              /></span>
                            </span>
                            <span class="side">
                              ${
                                today && typeof row.closedAt !== 'number'
                                  ? html`<span class="chip muted closed-unsure" title=${strings.closedAtUnknownTip}
                                      >${strings.closedAtUnknown}</span
                                    >`
                                  : null
                              }
                              <span class="age tabular"
                                >${row.lastActivityAt ? whenLabel(row.lastActivityAt, now) : ''}</span
                              >
                              <span class=${`chip ${row.status === 'done' ? 'success' : 'muted'}`}
                                >${strings.closedStatus[row.status]}</span
                              >
                            </span>
                          </button>
                          ${
                            unfolded
                              ? html`<div class="detail">
                                  <${ActionBar}
                                    closed=${true}
                                    enabled=${hookOf(row).configured}
                                    state=${acts[key]}
                                    pending=${pendingOf(board, { hostId: row.hostId, bot: row.bot, number: row.number })}
                                    setup=${hookOf(row).setup}
                                    onAction=${(action: PanelAction, text: string, confirmed: boolean) =>
                                      onAction(row, action, text, confirmed)}
                                  />
                                </div>`
                              : null
                          }
                        </li>`
                      })}
                    </ul>`
                  : state.loading
                    ? null
                    : html`<p class="note muted closed-note">${strings.closedEmpty}</p>`
                : state.loading
                  ? null
                  : html`<button class="more" data-load-closed onClick=${() => onLoad('first')}>
                      ${strings.closedLoad}
                    </button>`
            }
            ${state.loading ? html`<p class="note muted closed-note" role="status">${strings.closedLoading}</p>` : null}
            ${
              state.loaded && state.hasMore && !state.loading
                ? html`<button class="more" onClick=${() => onLoad('more')}>${strings.closedMore}</button>`
                : null
            }
            ${state.truncated ? html`<p class="note muted closed-note" role="status">${strings.closedPartial}</p>` : null}
          </div>`
        : null
    }
  </section>`
}

const toggle = (list: GroupKey[], status: GroupKey) =>
  list.includes(status) ? list.filter((s) => s !== status) : [...list, status]

export function App() {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [bot, setBot] = useState<string | null>(null)
  const [open, setOpen] = useState<GroupKey[]>(DEFAULT_OPEN)
  const [uncapped, setUncapped] = useState<GroupKey[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, DetailState>>({})
  const [openNote, setOpenNote] = useState<{ key: string; text: string; error: boolean } | null>(null)
  // how the panel folds by default (the settings), and what the person unfolded since, kept across refreshes
  const [olderOpen, setOlderOpen] = useState<GroupKey[]>([])
  const [statusFilter, setStatusFilter] = useState<ItemStatus | null>(null)
  const [typed, setTyped] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (typed === query) return
    const timer = setTimeout(() => setQuery(typed), typed ? SEARCH_DEBOUNCE_MS : 0)
    return () => clearTimeout(timer)
  }, [typed])
  const searchInput = useRef<HTMLInputElement | null>(null)
  const [closedOpen, setClosedOpen] = useState(!DEFAULT_FOLDS.closed)
  const [closedToday, setClosedToday] = useState(false)
  const [closedPicked, setClosedPicked] = useState<string | null>(null)
  const folds = useRef<FoldSettings>(DEFAULT_FOLDS)
  const [olderDays, setOlderDays] = useState(DEFAULT_FOLDS.olderDays)
  useEffect(() => {
    const settings = (globalThis as { orca?: { settings?: typeof orca.settings } }).orca?.settings
    if (!settings?.get) return
    let alive = true
    const read = async () => {
      const [closedValue, older, groups] = await Promise.all(
        ['foldClosed', 'foldOlderDays', 'foldGroups'].map((key) => settings.get(key).catch(() => undefined))
      )
      const next = readFoldSettings({ closed: closedValue, olderDays: older, groups })
      if (!alive || JSON.stringify(next) === JSON.stringify(folds.current)) return
      // a changed setting sets the folds anew; a refresh of the items never does
      folds.current = next
      setOpen(openGroups(next))
      setClosedOpen(!next.closed)
      setOlderOpen([])
      setOlderDays(next.olderDays)
    }
    void read().catch(() => undefined)
    const subscription = settings.onDidChange?.(() => void read().catch(() => undefined))
    return () => {
      alive = false
      subscription?.dispose()
    }
  }, [])

  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  /** A worker that restarts (an update, a reload) drops the first read: retried a few times, quickly. */
  async function refresh(attempt = 0, force = false): Promise<void> {
    setLoading(true)
    let retrying = false
    // the hosts asked for when the read left: one changed since, or a change still under way, brings its own board
    const hostsAt = hostRequest.current
    try {
      const next = await orca.plugin.request('board.load', force ? { refresh: true } : undefined, { timeoutMs: 45_000 })
      if (hostsAt !== hostRequest.current || wanted.current !== null) return
      const key = latest.current.expanded
      const current = next.items.find((item) => item.key === key)
      detailReads.current.clear()
      setDetails((all) => validDetails(key && current && all[key] ? { [key]: all[key] } : {}, next))
      acceptBoard(next)
      if (current) void loadDetail(current, true)
      if (force) {
        // what the person asked to read again includes the closed rows already on screen
        const reread = closedStore.current.catalog.loaded
        dropClosed()
        if (reread) void loadClosed('first')
      }

      setError(null)
    } catch (failure) {
      if (attempt < FIRST_READ_RETRIES) {
        retrying = true
        retry.current = setTimeout(() => void refresh(attempt + 1, force), RETRY_AFTER_MS)
        return
      }
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      // between attempts the read is still under way, so the refresh button stays busy
      if (!retrying) setLoading(false)
    }
  }

  // unread: a card whose current question was never opened, answered or set aside here
  const [seen, setSeen] = useState<Record<string, string> | null>(null)

  const isFresh = (item: BotItem) => isUnread(item, seen, Date.now())
  function markSeen(item: BotItem): void {
    setSeen((all) => {
      if (!all || all[item.key] === seenValue(item)) return all
      const next = { ...all, [item.key]: seenValue(item) }
      void orca.host.call('storage.set', { key: SEEN_KEY, value: next }).catch(() => undefined)
      return next
    })
  }
  useEffect(() => {
    orca.host
      .call('storage.get', { key: SEEN_KEY })
      .then(({ value }) => {
        setSeen(readSeen(value))
      })
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    if (!board || !seen) return
    const next = seedSeen(board, seen)
    if (next !== seen) {
      setSeen(next)
      void orca.host.call('storage.set', { key: SEEN_KEY, value: next }).catch(() => undefined)
    }
  }, [board, seen])

  // a reply from the row leaves after a few seconds, so a slip of the finger can still be taken back
  const [quick, setQuick] = useState<Record<string, Delivery>>({})
  const [drafts, setDrafts] = useState<Record<string, { item: BotItem; draft: Draft }>>({})
  const timers = useRef<Record<string, { item: BotItem; timer: ReturnType<typeof setTimeout> }>>({})
  const [announce, setAnnounce] = useState<string | null>(null)
  function say(text: string): void {
    setAnnounce(text)
    setTimeout(() => setAnnounce((current) => (current === text ? null : current)), 6_000)
  }
  function recordDelivery(item: BotItem, state: QuickState) {
    const key = replyKey(item)
    const current = latest.current.board?.items.find((row) => replyKey(row) === key && row.status === 'needs_you')
    if (state === 'sent')
      setDrafts((all) => {
        if (!(key in all)) return all
        const next = { ...all }
        delete next[key]
        return next
      })
    // recorded even while the row is off screen (its host left, its bot unread): it may come back
    setQuick((all) => ({ ...all, [key]: state === 'sent' ? { sentVersion: (current ?? item).version } : state }))
  }
  /**
   * What became of this row's one-gesture answer. A row whose question id a cut board left out cannot be told
   * from its earlier question: an outcome nobody could confirm for this item still holds for it.
   */
  function deliveryOf(item: BotItem): QuickState | undefined {
    const own = quick[replyKey(item)]
    if (own || !board || !questionCut(board, item)) return displayDelivery(own)
    const prefix = JSON.stringify([item.hostId, item.bot, item.number]).slice(0, -1) + ','
    const unsure = Object.entries(quick).find(
      ([key, state]) => key.startsWith(prefix) && typeof state === 'object' && 'unknown' in state && !!state.unknown
    )
    return displayDelivery(unsure?.[1])
  }
  function quickAnswer(item: BotItem): void {
    const key = replyKey(item)
    const delivery = deliveryOf(item)
    if (
      (item.hostId !== 'local' && !item.webhookConfigured) ||
      item.status !== 'needs_you' ||
      !item.quickReply ||
      item.answeredAt !== null ||
      timers.current[key] ||
      typeof delivery === 'string' ||
      // an answer that may have arrived is never sent again in one gesture: the detail asks first
      (typeof delivery === 'object' && delivery.unknown)
    )
      return
    markSeen(item)
    setQuick((all) => ({ ...all, [key]: 'pending' }))
    timers.current[key] = { item, timer: setTimeout(() => void deliver(item, key), UNDO_MS) }
  }
  function undoQuick(item: BotItem): void {
    const key = replyKey(item)
    clearTimeout(timers.current[key]?.timer)
    delete timers.current[key]
    setQuick((all) => {
      const next = { ...all }
      delete next[key]
      return next
    })
    document.querySelector<HTMLButtonElement>(`button.item[data-number="${CSS.escape(item.key)}"]`)?.focus()
  }
  async function deliver(item: BotItem, key: string): Promise<void> {
    delete timers.current[key]
    setQuick((all) => ({ ...all, [key]: 'sending' }))
    try {
      const answer = await requestPanelAction('item.answer', {
        number: item.number,
        hostId: item.hostId,
        answers: [
          { question: item.quickReply!.question, reply: item.quickReply!.label, selectedOption: item.quickReply!.label }
        ],
        expectedVersion: item.version,
        expectedQuestionEventId: item.questionId ?? ''
      })
      if (answer.sent) {
        recordDelivery(item, 'sent')
        say(t().panel.quickSent(item.quickReply!.label, item.bot, item.number))
      } else {
        const message =
          answer.outcome === 'unknown' ? t().webhook.uncertain : (answer.error ?? answer.reason ?? t().panel.notSent)
        recordDelivery(item, { error: message, unknown: answer.outcome === 'unknown' })
        say(message)
        if (answer.stale) {
          setDetails((all) => {
            const next = { ...all }
            delete next[item.key]
            return next
          })
        }
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      recordDelivery(item, { error: message, unknown: true })
      say(message)
    }
  }

  // comment, done, cancel, reopen: one at a time per item, and never again on their own after an unknown outcome
  const [acts, setActs] = useState<Record<string, ActionPhase>>({})
  const actsNow = useRef<Record<string, ActionPhase>>({})
  function setAct(key: string, phase: ActionPhase | null) {
    if (phase) actsNow.current[key] = phase
    else delete actsNow.current[key]
    setActs({ ...actsNow.current })
  }
  async function runAction(
    target: { key: string; hostId: string; bot: string; number: number; version?: BotItem['version'] },
    action: PanelAction,
    text: string,
    confirmed: boolean
  ): Promise<void> {
    const current = actsNow.current[target.key]
    if (current?.phase === 'sending' || (current?.phase === 'unknown' && !confirmed)) return
    setAct(target.key, { action, phase: 'sending' })
    const label = t().panel.act[action]
    try {
      const result = await requestPanelAction('item.action', {
        hostId: target.hostId,
        bot: target.bot,
        number: target.number,
        action,
        expectedVersion: target.version ?? null,
        ...(text && { [ACTION_FIELD[action]]: text })
      })
      if (result.sent) {
        setAct(target.key, { action, phase: 'sent' })
        say(t().panel.act.sent(label))
      } else if (result.outcome === 'unknown') setAct(target.key, { action, phase: 'unknown' })
      else setAct(target.key, { action, phase: 'failed', error: result.error ?? t().panel.notSent })
      if (result.stale) {
        setDetails((all) => {
          const next = { ...all }
          delete next[target.key]
          return next
        })
        void refresh(FIRST_READ_RETRIES)
      }
    } catch {
      // the request may have reached the worker: what happened to it is not known here
      setAct(target.key, { action, phase: 'unknown' })
    }
  }

  // the whole closed list and the search on screen, kept in one place and changed at once: a response always
  // meets what is there when it lands, never what was there when it left
  const closedStore = useRef<ClosedStore>(emptyClosed())
  const [, setClosedTick] = useState(0)
  const commitClosed = () => setClosedTick((tick) => tick + 1)
  // a selection read anew starts a generation; within it, only the latest read of a list may answer
  const closedGen = useRef(0)
  const catalogRead = useRef<ClosedRead | null>(null)
  const searchRead = useRef<(ClosedRead & { needle: string }) | null>(null)
  // the board last received, ahead of the render that shows it
  const boardNow = useRef<Board | null>(null)
  const selectionKey = (of: Pick<Board, 'selectedHosts'>) => JSON.stringify([...of.selectedHosts].sort())
  const openNow = () => new Set(boardNow.current?.items.map((row) => row.key) ?? [])
  /**
   * What a page adds: the rows of the hosts it was read on, less those a board showed open while it was under
   * way, and how far the list moved. A row that reopened since the server listed it no longer stands before
   * the next page, even once a board cut to fit leaves it out.
   */
  function pageRows(page: ClosedPage, hosts: string[], open: Set<string>) {
    const rows = page.items.filter((row) => hosts.includes(row.hostId) && !open.has(itemKey(row.hostId, row.number)))
    const reopened = page.items.filter((row) => open.has(itemKey(row.hostId, row.number))).length
    return { rows, counted: page.items.length - reopened }
  }
  // every page that lands takes the next mark: what tells which of two lists read a row last
  const landed = useRef(0)
  function nextState(base: ClosedState, page: ClosedPage, rows: ClosedItemSummary[], counted: number): ClosedState {
    const merged = mergeClosed(base.items, rows)
    const items = merged.slice(0, MAX_CLOSED)
    const at = ++landed.current
    const fresh = new Set(rows.map(closedKey))
    return {
      ...base,
      items,
      readAt: Object.fromEntries(
        items.map((row) => [closedKey(row), fresh.has(closedKey(row)) ? at : (base.readAt[closedKey(row)] ?? 0)])
      ),
      loaded: true,
      loading: false,
      paged: base.paged + counted,
      total: page.total,
      hasMore: page.hasMore,
      truncated: base.truncated || page.truncated || merged.length > MAX_CLOSED,
      error: null
    }
  }
  /** Forgets every closed row read so far, and whatever is still on its way: another selection reads anew. */
  function dropClosed(): void {
    closedGen.current++
    catalogRead.current = null
    searchRead.current = null
    closedStore.current = emptyClosed()
    setClosedPicked(null)
    commitClosed()
  }
  /** Forgets the search a person typed away from, and its answer still on the way. */
  function dropSearch(needle: string): void {
    const store = closedStore.current
    if (!store.search || store.search.needle === needle) return
    store.search = null
    searchRead.current = null
    commitClosed()
  }
  /**
   * Rows the board shows open again leave every closed list, and the offsets they stood before. A next page
   * under way was asked for past them: its answer is dropped and the page asked for again from where it now is.
   */
  function forgetReopened(next: Board): void {
    const open = new Set(next.items.map((row) => row.key))
    forgetClosed((key) => open.has(key))
  }
  /** Rows no longer closed leave every closed list, and the offsets they stood before. */
  function forgetClosed(isGone: (key: string) => boolean): void {
    const store = closedStore.current
    const isOpen = (row: Pick<ClosedItemSummary, 'hostId' | 'number'>) => isGone(itemKey(row.hostId, row.number))
    const again: (() => void)[] = []
    const shrink = <T extends ClosedState>(list: T, read: ClosedRead | null, reread: () => void): T | null => {
      const items = list.items.filter((row) => !isOpen(row))
      const gone = list.items.length - items.length
      if (!gone) return null
      const moved = {
        ...list,
        items,
        paged: Math.max(0, list.paged - gone),
        total: Math.max(0, list.total - gone)
      }
      if (read?.mode !== 'more') return moved
      again.push(reread)
      return { ...moved, loading: false }
    }
    const catalog = shrink(store.catalog, catalogRead.current, () => void loadClosed('more'))
    if (catalog) {
      if (catalogRead.current?.mode === 'more') catalogRead.current = null
      store.catalog = catalog
    }
    const search = store.search
    const searched = search && shrink(search, searchRead.current, () => void loadSearch(search.needle, 'more'))
    if (searched) {
      if (searchRead.current?.mode === 'more') searchRead.current = null
      store.search = searched
    }
    if (catalog || searched) commitClosed()
    for (const read of again) read()
  }
  /** Every board the panel receives passes here first, so a later response meets the board it will land on. */
  function acceptBoard(next: Board): void {
    const before = boardNow.current
    boardNow.current = next
    // a row shown open while a closed read is under way stays out of its answer, whatever later boards leave out
    for (const read of [catalogRead.current, searchRead.current])
      for (const row of read ? next.items : []) read!.open.add(row.key)
    // two boards in one turn draw once: the selection is compared at each, not at the render
    if (before && selectionKey(before) !== selectionKey(next)) dropClosed()
    else {
      forgetReopened(next)
      // an open row a whole board no longer holds was closed: the lists read before it lack that row
      const closedSince = before?.items.some(
        (row) => !unsureOf(next, row) && !next.items.some((now) => now.key === row.key)
      )
      const { catalog, search } = closedStore.current
      if (closedSince && (catalog.loaded || catalogRead.current)) void loadClosed('first')
      if (closedSince && search && (search.loaded || searchRead.current)) void loadSearch(search.needle, 'first')
    }
    setBoard(next)
  }
  /** Reads the closed items only when asked: the first page or the next one. */
  async function loadClosed(mode: 'first' | 'more'): Promise<void> {
    const gen = closedGen.current
    const read: ClosedRead = { mode, open: openNow() }
    catalogRead.current = read
    const hosts = [...(boardNow.current?.selectedHosts ?? [])]
    const store = closedStore.current
    const offset = mode === 'more' ? store.catalog.paged : 0
    store.catalog = { ...store.catalog, loading: true, error: null }
    commitClosed()
    const current = () => gen === closedGen.current && catalogRead.current === read
    try {
      const page = await orca.plugin.request('items.closed', { offset, limit: CLOSED_PAGE }, { timeoutMs: 45_000 })
      if (!current()) return
      catalogRead.current = null
      const now = closedStore.current
      const { rows, counted } = pageRows(page, hosts, read.open)
      now.catalog = nextState(mode === 'more' ? now.catalog : NO_CLOSED, page, rows, counted)
      commitClosed()
    } catch (failure) {
      if (!current()) return
      catalogRead.current = null
      const now = closedStore.current
      now.catalog = {
        ...now.catalog,
        loading: false,
        error: failure instanceof Error ? failure.message : String(failure)
      }
      commitClosed()
    }
  }
  /**
   * Reads the closed items matching the search on screen, a page at a time. Its answer is the list the search
   * shows; a search typed over another drops it, and an answer still on its way for it.
   */
  async function loadSearch(needle: string, mode: 'first' | 'more'): Promise<void> {
    // past the byte budget the input says why; nothing is asked nor kept for it
    if (!needle || queryBytes(needle) > CLOSED_QUERY_BYTES) return
    const store = closedStore.current
    const base = store.search?.needle === needle ? store.search : { ...NO_CLOSED, needle }
    const gen = closedGen.current
    const read = { mode, open: openNow(), needle }
    searchRead.current = read
    const hosts = [...(boardNow.current?.selectedHosts ?? [])]
    const offset = mode === 'more' ? base.paged : 0
    store.search = { ...base, loading: true, error: null }
    commitClosed()
    const current = () => gen === closedGen.current && searchRead.current === read
    try {
      const page = await orca.plugin.request(
        'items.closed',
        { query: needle, offset, limit: CLOSED_PAGE },
        { timeoutMs: 45_000 }
      )
      if (!current()) return
      searchRead.current = null
      const now = closedStore.current
      const kept = mode === 'more' && now.search?.needle === needle ? now.search : { ...NO_CLOSED, needle }
      const { rows, counted } = pageRows(page, hosts, read.open)
      now.search = { ...nextState(kept, page, rows, counted), needle }
      // a whole answer from the start lists every match: a listed row that matches and is not in it closed no more
      if (mode === 'first' && !page.hasMore && !page.truncated) {
        const found = new Set(page.items.map((row) => itemKey(row.hostId, row.number)))
        const stale = new Set(
          now.catalog.items
            .filter((row) => hosts.includes(row.hostId) && closedMatches(row, needle))
            .map((row) => itemKey(row.hostId, row.number))
            .filter((key) => !found.has(key))
        )
        if (stale.size) forgetClosed((key) => stale.has(key))
      }
      commitClosed()
    } catch (failure) {
      if (!current()) return
      searchRead.current = null
      const now = closedStore.current
      if (now.search?.needle === needle)
        now.search = {
          ...now.search,
          loading: false,
          error: failure instanceof Error ? failure.message : String(failure)
        }
      commitClosed()
    }
  }

  const detailReads = useRef(new Map<string, { question: string | null; version?: BotItem['version'] }>())
  async function loadDetail(item: BotItem, background = false): Promise<void> {
    const reads = detailReads.current
    const pending = reads.get(item.key)
    if (pending && pending.question === item.questionId && pending.version === item.version) return
    const token = { question: item.questionId, version: item.version }
    reads.set(item.key, token)
    setDetails((all) => {
      const shown = all[item.key]
      if (background && shown?.status === 'ready') return all
      // a preview stays on screen while item.show reads the rest; a retry clears its last failure
      if (background && shown?.status === 'preview')
        return shown.failed ? { ...all, [item.key]: { status: 'preview', detail: shown.detail } } : all
      return { ...all, [item.key]: { status: 'loading' } }
    })
    try {
      const detail = await orca.plugin.request('item.show', { number: item.number, hostId: item.hostId })
      if (reads.get(item.key) === token) setDetails((all) => ({ ...all, [item.key]: { status: 'ready', detail } }))
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : String(failure)
      if (reads.get(item.key) === token)
        setDetails((all) => {
          const shown = all[item.key]
          if (background && shown?.status === 'ready') return all
          if (shown?.status === 'preview')
            return { ...all, [item.key]: { status: 'preview', detail: shown.detail, failed: reason } }
          return { ...all, [item.key]: { status: 'failed', reason } }
        })
    } finally {
      if (reads.get(item.key) === token) reads.delete(item.key)
    }
  }

  async function toggleItem(item: BotItem): Promise<void> {
    if (expanded === item.key) return setExpanded(null)
    markSeen(item)
    setExpanded(item.key)
    setOpenNote(null)
    const cached = details[item.key]
    if (cached?.status === 'ready' && isDetailFresh(cached.detail, item)) {
      if (cached.detail.version !== item.version) void loadDetail(item, true)
      return
    }
    await showWithPreview(item)
  }

  /**
   * The row's preview at once when it vouches for the item, then always item.show for the rest:
   * asked for only once the preview is drawn, so reading it never comes before showing it.
   */
  async function showWithPreview(item: BotItem): Promise<void> {
    const current = latest.current.board
    const preview = current && previewDetail(current, item)
    if (!preview) return loadDetail(item)
    setDetails((all) => ({ ...all, [item.key]: { status: 'preview', detail: preview } }))
    afterShown.current.push({ item, after: renders.current })
  }
  // Preact runs a render's pending effects before the next render: only a later render's effect
  // finds the preview committed, so each read waits for an effect of a render after it was asked for
  const afterShown = useRef<{ item: BotItem; after: number }[]>([])
  const renders = useRef(0)
  const thisRender = ++renders.current
  useEffect(() => {
    const due = afterShown.current.filter((queued) => queued.after < thisRender)
    if (!due.length) return
    afterShown.current = afterShown.current.filter((queued) => queued.after >= thisRender)
    for (const { item } of due) void loadDetail(item, true)
  })

  // a remote server can take seconds to answer: one request per item, and its button says it is under way
  const [opening, setOpening] = useState<string[]>([])
  const openingNow = useRef(new Set<string>())
  async function openChat(item: BotItem, copy?: string): Promise<void> {
    if ((!item.chatId && !item.bot) || openingNow.current.has(item.key)) return
    openingNow.current.add(item.key)
    setOpening([...openingNow.current])
    // several chats can open at once: one that succeeds says nothing about another row's failure
    const clearOwnNote = () => setOpenNote((note) => (note?.key === replyKey(item) ? null : note))
    clearOwnNote()
    const copied = copy === undefined ? undefined : await copyText(copy)
    const prefix = copied === undefined ? '' : copied ? t().panel.copied : t().panel.copyFailed
    try {
      const answer = await orca.plugin.request('chat.open', { hostId: item.hostId, chatId: item.chatId, bot: item.bot })
      if (!answer.opened)
        setOpenNote({
          key: replyKey(item),
          text: [prefix, answer.reason ?? t().panel.chatNotOpened].filter(Boolean).join(' '),
          error: true
        })
      else if (answer.reason || prefix)
        setOpenNote({
          key: replyKey(item),
          text: [prefix, answer.reason ?? (copied ? t().panel.pasteAnswer : t().panel.chatOpened)]
            .filter(Boolean)
            .join(' '),
          error: copied === false
        })
      else clearOwnNote()
    } catch (failure) {
      setOpenNote({
        key: replyKey(item),
        text: [prefix, failure instanceof Error ? failure.message : String(failure)].filter(Boolean).join(' '),
        error: true
      })
    } finally {
      openingNow.current.delete(item.key)
      setOpening([...openingNow.current])
    }
  }

  // the chips show the selection asked for at once; only the latest request may put a board on screen
  const [wantedHosts, setWantedHosts] = useState<string[] | null>(null)
  const [hostError, setHostError] = useState<string | null>(null)
  const wanted = useRef<string[] | null>(null)
  const hostRequest = useRef(0)
  async function pickHost(id: string): Promise<void> {
    if (!board) return
    const next = toggleHost(board, wanted.current ?? board.selectedHosts, id)
    if (!next) return say(t().panel.hostLast)
    const request = ++hostRequest.current
    const want = (hosts: string[] | null) => {
      wanted.current = hosts
      setWantedHosts(hosts)
    }
    want(next)
    setHostError(null)
    try {
      const answer = await orca.plugin.request('hosts.select', { hostIds: next }, { timeoutMs: 45_000 })
      if (request !== hostRequest.current) return
      want(null)
      acceptBoard(answer)
      setError(null)
    } catch (failure) {
      if (request !== hostRequest.current) return
      want(null)
      setHostError(failure instanceof Error ? failure.message : String(failure))
      // the worker may have kept this selection or an earlier one: show what it really reads
      void refresh(FIRST_READ_RETRIES)
    }
  }

  // the webhook card: folded unless asked for, and kept open across refreshes until it saves or is closed
  const [hookOpen, setHookOpen] = useState(false)
  const [hookTarget, setHookTarget] = useState<string | null>(null)
  const [hookGone, setHookGone] = useState(false)
  const [hookUnconfirmed, setHookUnconfirmed] = useState<string | null>(null)
  const hooks = useMemo(() => (board ? hookEntries(board) : []), [board])
  const hookNow = useRef({ open: hookOpen, target: hookTarget })
  hookNow.current = { open: hookOpen, target: hookTarget }
  // each opening and closing of the card starts a session: a save begun in an earlier one never folds a later one
  const hookSession = useRef(0)
  // one save per bot at a time, held here rather than in the card: closing and opening it again sends nothing twice
  const [hookSaving, setHookSaving] = useState<Record<string, HookPhase>>({})
  const hookSavingNow = useRef<Record<string, HookPhase>>({})
  function lockHook(key: string, phase: HookPhase | null): void {
    if (phase) hookSavingNow.current[key] = phase
    else delete hookSavingNow.current[key]
    setHookSaving({ ...hookSavingNow.current })
  }
  function openHook(target?: { hostId: string; bot: string }): void {
    hookSession.current++
    setHookTarget(defaultHook(hooks, target ? hookKey(target) : hookTarget))
    setHookGone(false)
    setHookUnconfirmed(null)
    setHookOpen(true)
    setTimeout(() => document.querySelector('.hook-card')?.scrollIntoView?.({ block: 'nearest' }), 0)
  }
  function closeHook(): void {
    hookSession.current++
    setHookOpen(false)
    setHookGone(false)
    setHookUnconfirmed(null)
  }
  function pickHook(key: string): void {
    setHookTarget(key)
    setHookGone(false)
    setHookUnconfirmed(null)
  }
  async function saveHook(entry: HookEntry, url: string): Promise<HookSaveResult> {
    if (hookSavingNow.current[entry.key]) return 'busy'
    const removed = url === ''
    const strings = t().panel.hook
    lockHook(entry.key, removed ? 'removing' : 'saving')
    setHookUnconfirmed(null)
    const session = hookSession.current
    // the hosts on screen when the save left: a board answered for them must not bring back a host since unselected
    const hostsAt = hostRequest.current
    const selectionAt = boardNow.current ? selectionKey(boardNow.current) : null
    try {
      const next = await orca.plugin.request(
        'webhook.save',
        { hostId: entry.hostId, bot: entry.bot, url },
        { timeoutMs: 45_000 }
      )
      const moved =
        hostsAt !== hostRequest.current || (boardNow.current ? selectionKey(boardNow.current) : null) !== selectionAt
      if (!moved) {
        acceptBoard(next)
        setError(null)
      } else if (wanted.current === null) void refresh(FIRST_READ_RETRIES)
      // success is said only once the returned board shows it: the bot's entry readable and connected, or gone.
      // Otherwise the card stays on the bot and says what could not be confirmed
      const after = next.webhooks?.find((one) => one.hostId === entry.hostId && one.bot === entry.bot)
      if (!removed && !next.webhookIndexError && after?.secretError) return 'saved'
      const confirmed =
        !next.webhookIndexError && (removed ? !after?.configured : after?.configured === true && !after.secretError)
      if (!confirmed) {
        if (session === hookSession.current)
          setHookUnconfirmed(removed ? strings.unconfirmedRemove : strings.unconfirmed)
        return 'saved'
      }
      say(removed ? strings.removed(entry.label) : strings.saved(entry.label))
      if (session === hookSession.current && hookNow.current.target === entry.key) closeHook()
      return 'saved'
    } catch (failure) {
      return { error: (removed ? strings.removeFailed : strings.saveFailed)(reasonOf(failure)) }
    } finally {
      lockHook(entry.key, null)
    }
  }
  // the bot being set up left the board (its host unselected, its bot gone): nothing typed for it stays
  useEffect(() => {
    // a board whose webhook settings could not be read lists no bot at all: none of them left, so none is forgotten
    if (!hookTarget || board?.webhookIndexError || hooks.some((entry) => entry.key === hookTarget)) return
    setHookTarget(null)
    setHookGone(hookNow.current.open)
  }, [hooks, hookTarget])
  /**
   * An item's bot as the latest board's webhooks tell it, ahead of what the row was read with: a closed row read
   * before a save or a removal acts, or offers the card, as the bot stands now.
   */
  function hookOf(target: { hostId: string; bot: string; webhookConfigured?: boolean }): {
    configured: boolean
    setup: HookSetup | null
  } {
    const entry = hooks.find((one) => one.hostId === target.hostId && one.bot === target.bot)
    const configured = entry ? entry.configured : !!target.webhookConfigured
    if (!entry || (configured && !entry.secretError)) return { configured, setup: null }
    return { configured, setup: { failing: configured && entry.secretError, onSetup: () => openHook(entry) } }
  }

  async function snooze(item: BotItem, until: number | null): Promise<void> {
    if (until !== null) markSeen(item)
    try {
      acceptBoard(await orca.plugin.request('item.snooze', { number: item.number, hostId: item.hostId, until }))
      // set aside, it leaves its group: fold it rather than follow it to Snoozed
      if (until !== null) setExpanded(null)
    } catch (failure) {
      setOpenNote({
        key: replyKey(item),
        text: failure instanceof Error ? failure.message : String(failure),
        error: true
      })
    }
  }

  // when the board updates, keep the expanded item's group open and drop stale cached details
  useEffect(() => {
    if (!board) return
    const active = new Map(board.items.filter((row) => row.status === 'needs_you').map((row) => [replyKey(row), row]))
    // A missing row is authoritative only if its host and bot were actually read, and the board was sent whole:
    // one cut to fit leaves rows out that are still there, and a row it kept may have lost its question id: that
    // row cannot say its question changed
    const unknown = (item: Pick<BotItem, 'key' | 'hostId' | 'bot'>) => {
      const row = board.items.find((candidate) => candidate.key === item.key)
      return row ? questionCut(board, row) : unsureOf(board, item)
    }
    /** The row a reply key names, as far as the board can tell: [host, bot, number, question]. */
    const named = (key: string) => {
      const [hostId, bot, number] = JSON.parse(key) as [string, string, number, string | null]
      return { key: itemKey(hostId, number), hostId, bot }
    }
    for (const [key, pending] of Object.entries(timers.current)) {
      // an answer still waiting to leave goes only while its row can be shown with it, Undo included: a row
      // that lost its question id no longer can, so the answer is called off rather than sent unseen
      if (active.has(key) || (!board.items.some((row) => row.key === pending.item.key) && unknown(pending.item)))
        continue
      clearTimeout(pending.timer)
      delete timers.current[key]
      say(t().panel.quickCanceled)
    }
    setDrafts((all) =>
      Object.fromEntries(Object.entries(all).filter(([key, { item }]) => active.has(key) || unknown(item)))
    )
    setQuick((all) =>
      Object.fromEntries(
        Object.entries(all).filter(([key, state]) => {
          const row = active.get(key)
          // an outcome nobody could confirm outlives the row while the board cannot say it is gone:
          // its question shown again is never offered in one gesture
          if (!row)
            return (
              !!timers.current[key] ||
              (typeof state === 'object' && 'unknown' in state && !!state.unknown && unknown(named(key)))
            )
          return !(typeof state === 'object' && 'sentVersion' in state && state.sentVersion !== row.version)
        })
      )
    )
    setDetails((all) => validDetails(all, board))
    if (expanded === null) return
    const item = board.items.find((candidate) => candidate.key === expanded)
    if (!item) return
    const cached = validDetails(details, board)[item.key]
    const shown = cached?.status === 'ready' || cached?.status === 'preview' ? cached.detail : null
    if (!shown || !isDetailFresh(shown, item) || (cached?.status === 'preview' && shown.version !== item.version))
      void showWithPreview(item)
    else if (shown.version !== item.version) void loadDetail(item, true)
    if (isSnoozed(item, Date.now())) return
    setOpen((list) => (list.includes(item.status) ? list : [...list, item.status]))
  }, [board])

  // the worker reads the bots on its own and says when what they show changed
  useEffect(() => {
    const subscription = orca.plugin.on('board.changed', (next) => {
      setDetails((all) => validDetails(all, next))
      acceptBoard(next)
    })
    return () => subscription.dispose()
  }, [])

  // an item another surface asked to show: unfolded once the board holds it
  const [focus, setFocus] = useState<FocusRequest | null>(null)
  const [foldsOpen, setFoldsOpen] = useState<{ key: string; open: FocusRequest['open']; seq: number } | null>(null)
  useEffect(() => {
    const subscription = orca.plugin.on('item.focus', (request) => setFocus(request))
    return () => subscription.dispose()
  }, [])
  useEffect(() => {
    if (focus === null || !board) return
    const item = board.items.find(
      (candidate) => candidate.number === focus.number && candidate.hostId === (focus.hostId ?? 'local')
    )
    // an item no longer open is dropped rather than unfolded on a later refresh
    if (!item) return setFocus(null)
    setFoldsOpen({ key: item.key, open: focus.open ?? [], seq: Date.now() })
    setFocus(null)
    setBot(null)
    const key: GroupKey = isSnoozed(item, Date.now()) ? 'snoozed' : item.status
    // whatever would hide it gives way: a search, another tile, the closed-only view, its group's older fold
    setTyped('')
    setQuery('')
    setStatusFilter((status) => (status && status !== item.status ? null : status))
    setClosedToday(false)
    if (isOlder(item, olderDays, Date.now())) setOlderOpen((list) => (list.includes(key) ? list : [...list, key]))
    setOpen((list) => (list.includes(key) ? list : [...list, key]))
    setUncapped((list) => (list.includes(key) ? list : [...list, key]))
    // unfold: false only selects the card, as J and K do, so its triage bar shows
    if (focus.unfold === false) {
      setSelected(item.key)
      setTimeout(
        () => document.querySelector<HTMLButtonElement>(`button.item[data-number="${CSS.escape(item.key)}"]`)?.focus(),
        100
      )
      return
    }
    if (expanded !== item.key) void toggleItem(item)
    setTimeout(() => document.getElementById(`item-${item.key}`)?.scrollIntoView({ block: 'start' }), 100)
  }, [focus, board])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(FIRST_READ_RETRIES)
    }, REFRESH_EVERY_MS)
    return () => {
      clearInterval(timer)
      clearTimeout(retry.current)
    }
  }, [])

  // a detail item.show already read is searched too, whether or not its row carried a preview, but only while
  // it is the row's own: a later version may say otherwise, and a folded row is not read again until opened
  const read = useMemo(() => {
    const rows = new Map(board?.items.map((row) => [row.key, row]) ?? [])
    return Object.fromEntries(
      Object.entries(details).flatMap(([key, entry]) => {
        const row = rows.get(key)
        return entry.status === 'ready' &&
          row &&
          isDetailFresh(entry.detail, row) &&
          entry.detail.version === row.version &&
          entry.detail.hostId === row.hostId
          ? [[key, detailText(entry.detail)]]
          : []
      })
    )
  }, [details, board])
  const view = useMemo(
    () =>
      board ? buildView(board, { bot, open, uncapped, status: statusFilter, query, olderDays, olderOpen, read }) : null,
    [board, bot, open, uncapped, statusFilter, query, olderDays, olderOpen, read]
  )
  const needle = view?.needle ?? ''
  useEffect(() => dropSearch(needle), [needle])

  // the keyboard walks the rows on screen, top to bottom; a row's own keys act on the selected card
  const [keysShown, setKeysShown] = useState(false)
  // the card J and K reached: Enter sends only there, never on a card focused by a click or Tab
  const [selected, setSelected] = useState<string | null>(null)
  const latest = useRef({ view, board, expanded, selected })
  latest.current = { view, board, expanded, selected }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (event.metaKey || event.ctrlKey || event.altKey || target.closest('input, textarea, select, [role="menu"]'))
        return
      const rows = [...document.querySelectorAll<HTMLButtonElement>('button.item[data-number]')]
      // Enter on a row's own button presses that button: it never sends the reply instead
      const onRow = target.closest('button.item') !== null
      const own = target.closest('li')?.querySelector<HTMLButtonElement>('button.item[data-number]')
      const at = own ? rows.indexOf(own) : -1
      const { board: current, expanded: open, selected: picked } = latest.current
      const item = at >= 0 ? current?.items.find((one) => one.key === rows[at]!.dataset.number) : undefined
      const move = (step: number) => {
        const next = rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + step))]
        if (!next) return
        next.focus()
        next.scrollIntoView({ block: 'nearest' })
        setSelected(next.dataset.number ?? null)
      }
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      // arrows scroll the panel as usual until a card has the focus; J and K start from the top
      if (key === 'j' || (key === 'ArrowDown' && at >= 0)) move(1)
      else if (key === 'k' || (key === 'ArrowUp' && at >= 0)) move(-1)
      else if (key === '?') setKeysShown((shown) => !shown)
      else if (key === '/') searchInput.current?.focus()
      else if (key === 'Escape' && keysShown) setKeysShown(false)
      else if (!item) return
      else if (
        key === 'Enter' &&
        onRow &&
        (item.hostId === 'local' || item.webhookConfigured) &&
        !event.repeat &&
        picked === item.key &&
        open !== item.key &&
        item.quickReply
      )
        quickAnswer(item)
      else if (key === 'ArrowRight' && open !== item.key) void toggleItem(item)
      else if ((key === 'ArrowLeft' || key === 'Escape') && open === item.key) void toggleItem(item)
      else if (key === 'r' && item.status === 'needs_you') void snooze(item, snoozeChoices(Date.now())[0]!.until)
      else if (key === 'c' && (item.chatId || item.bot)) void openChat(item)
      else return
      event.preventDefault()
    }
    // a click elsewhere ends the keyboard selection, so Enter goes back to unfolding
    const onPointer = () => setSelected(null)
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  })

  const strings = t().panel
  const refreshButton = html`<button
    class="icon-button"
    aria-label=${strings.refresh}
    title=${strings.refresh}
    aria-disabled=${loading}
    aria-busy=${loading}
    onClick=${() => !loading && void refresh(FIRST_READ_RETRIES, true)}
  >
    <${Icon} name="refresh" spin=${loading} />
  </button>`

  if (!board || !view) {
    return html`<main>
      <div class="header">
        <div style="flex:1">
          <p class="headline">${strings.title}</p>
          <p class="since">${error ? strings.readFailed : strings.reading}</p>
        </div>
        ${refreshButton}
      </div>
      ${
        error
          ? html`<div class="notice danger" role="alert"><strong>${strings.cannotRead}</strong>${error}</div>`
          : html`<div class="skeleton"></div>
              <div class="skeleton"></div>
              <div class="skeleton"></div>`
      }
    </main>`
  }

  const discoveryError = board.selectedHosts.some((id) => id !== 'local') ? board.discoveryError : undefined
  const hostNames = view.hostNames
  const failureLabel = (failure: Board['failures'][number]) => {
    const host = hostNames?.[failure.hostId]
    if (failure.wholeHost) return t().hostLabel(host ?? failure.bot)
    return host ? strings.onHost(host, failure.bot) : failure.bot
  }
  const fresh = board.items.filter(isFresh)
  const startOfToday = new Date(new Date().toDateString()).getTime()
  // only rows of the hosts on screen, and not one the board shows open again
  const openKeys = new Set(board.items.map((row) => row.key))
  const { catalog: closed, search } = closedStore.current
  const shownClosed = (row: ClosedItemSummary) =>
    board.selectedHosts.includes(row.hostId) && !openKeys.has(itemKey(row.hostId, row.number))
  const catalogRows = closed.items.filter(shownClosed)
  const tiles = kpiTiles(
    board,
    closed.loaded
      ? {
          items: catalogRows,
          complete: todayComplete(closed, catalogRows, startOfToday)
        }
      : null,
    Date.now()
  )
  // a search shows the rows its own answer lists, with those of the whole list read so far that it matches
  const searchHere = view.needle && search?.needle === view.needle ? search : null
  const matching = (
    searchHere
      ? mergeClosed(
          catalogRows,
          searchHere.items.filter(shownClosed),
          (key) => (searchHere.readAt[key] ?? 0) > (closed.readAt[key] ?? 0)
        )
      : catalogRows
  ).filter((row) => !view.needle || closedMatches(row, view.needle))
  // closed today as the tile counts it: a recorded closing time today, then the rows whose closing time is not
  // known but that were last touched today, marked as such
  const closedRows = closedToday
    ? [
        ...matching.filter((row) => closedTodayOf(row, startOfToday) === true),
        ...matching.filter((row) => closedTodayOf(row, startOfToday) === 'unsure')
      ]
    : matching
  const closedState: ClosedState = searchHere
    ? {
        ...searchHere,
        items: [],
        loaded: searchHere.loaded || closed.loaded || closedRows.length > 0,
        loading: searchHere.loading || closed.loading,
        error: searchHere.error ?? closed.error
      }
    : view.needle
      ? { ...closed, loaded: closed.loaded || closedRows.length > 0, hasMore: closed.loaded && closed.hasMore }
      : closed
  // short of certain as the tile says it: not every row of today read yet, or one whose closing time is unknown.
  // How far a list was read is told by that list's own rows: the search's when one is on screen, else the whole
  // list's, neither filtered on screen nor mixed with the other's
  const todayPartial =
    !todayComplete(closedState, searchHere ? searchHere.items.filter(shownClosed) : catalogRows, startOfToday) ||
    closedRows.some((row) => closedTodayOf(row, startOfToday) === 'unsure')
  const searchBusy = !!searchHere?.loading
  // the byte budget is the input's own state: nothing was asked, nothing is kept for it
  const searchError =
    view.needle && queryBytes(view.needle) > CLOSED_QUERY_BYTES
      ? t().panel.searchTooLong(CLOSED_QUERY_BYTES)
      : (searchHere?.error ?? null)
  const found = (view.matches ?? 0) + (view.needle ? closedRows.length : 0)
  function pickTile(key: KpiTile['key']): void {
    if (key === 'closedToday') {
      const on = !closedToday
      setClosedToday(on)
      setStatusFilter(null)
      if (on && !closed.loaded && !closed.loading) void loadClosed('first')
      return
    }
    setClosedToday(false)
    setStatusFilter(statusFilter === key ? null : key)
  }
  const hookCount = hookSummary(hooks)
  const hookLabel = strings.hook.toggle(hookCount.connected, hookCount.total, hookCount.failing)
  const hookButton = html`<button
    class="icon-button hook-toggle"
    aria-label=${hookLabel}
    title=${hookLabel}
    aria-expanded=${hookOpen}
    onClick=${() => (hookOpen ? closeHook() : openHook())}
  >
    <${Icon} name="webhook" />
    ${
      hookCount.failing
        ? html`<span class="hook-flag danger" aria-hidden="true">!</span>`
        : hookCount.connected
          ? html`<span class="hook-flag" aria-hidden="true">${hookCount.connected}</span>`
          : null
    }
  </button>`
  return html`<main>
    <div class="header">
      <div style="flex:1;min-width:0">
        <p class="headline">
          ${view.headline ?? (view.bot ? strings.nothingFor(botLabel(view.bots.find((chip) => chip.key === view.bot)!)) : strings.nothing)}
        </p>
        <p class="since">
          ${fresh.length ? html`<strong class="fresh-count">${strings.unread(fresh.length)}</strong>${view.since ? ' · ' : ''}` : null}${view.since ? (fresh.length ? view.since.charAt(0).toLowerCase() + view.since.slice(1) : view.since) : fresh.length ? null : strings.carryOn}
        </p>
      </div>
      ${hookButton}
      <button
        class="icon-button"
        aria-label=${strings.keysTitle}
        title=${`${strings.keysTitle} (?)`}
        aria-expanded=${keysShown}
        onClick=${() => setKeysShown(!keysShown)}
      >
        <${Icon} name="keyboard" />
      </button>
      ${refreshButton}
    </div>
    ${
      keysShown
        ? html`<dl class="keys" aria-label=${strings.keysTitle}>
            <dt><kbd>J</kbd> <kbd>K</kbd></dt>
            <dd>${strings.keys.move}</dd>
            <dt><kbd>↵</kbd></dt>
            <dd>${strings.keys.send}</dd>
            <dt><kbd>→</kbd> <kbd>←</kbd></dt>
            <dd>${strings.keys.fold}</dd>
            <dt><kbd>R</kbd></dt>
            <dd>${strings.keys.snooze}</dd>
            <dt><kbd>C</kbd></dt>
            <dd>${strings.keys.chat}</dd>
            <dt><kbd>/</kbd></dt>
            <dd>${strings.keys.search}</dd>
            <dt><kbd>?</kbd></dt>
            <dd>${strings.keys.help}</dd>
          </dl>`
        : null
    }
    ${
      hookOpen
        ? html`<${WebhookCard}
            entries=${hooks}
            target=${hookTarget}
            gone=${hookGone}
            unconfirmed=${hookUnconfirmed}
            onTarget=${pickHook}
            onClose=${closeHook}
            saving=${hookSaving}
            onSave=${saveHook}
          />`
        : null
    }
    <p class="announce" role="status" aria-live="polite">${announce ?? ''}</p>
    <${HostStrip}
      hosts=${hostChips(board, wantedHosts ?? board.selectedHosts)}
      updating=${wantedHosts !== null}
      onToggle=${(id: string) => void pickHost(id)}
    />
    ${hostError ? html`<div class="notice danger" role="alert"><strong>${strings.hostsFailed}</strong>${hostError}</div>` : null}
    ${board.webhookIndexError ? html`<div class="notice" role="status">${t().webhook.read}</div>` : null}
    ${board.webhookLegacyError ? html`<div class="notice" role="status">${t().webhook.legacyRead}</div>` : null}
    ${board.truncated ? html`<div class="notice" role="status">${t().truncatedBoard}</div>` : null}
    <${KpiTiles} tiles=${tiles} active=${closedToday ? 'closedToday' : statusFilter} onPick=${pickTile} />
    <div class="search" role="search">
      <input
        ref=${searchInput}
        class="search-input"
        type="search"
        aria-label=${strings.search}
        placeholder=${strings.searchPlaceholder}
        value=${typed}
        onInput=${(event: Event) => setTyped((event.target as HTMLInputElement).value)}
        onKeyDown=${(event: KeyboardEvent) => {
          if (composing(event)) return
          if (event.key === 'Escape' && typed) {
            event.stopPropagation()
            setTyped('')
          }
        }}
      />
      ${
        typed
          ? html`<button
              class="icon-button small search-clear"
              aria-label=${strings.searchClear}
              title=${strings.searchClear}
              onClick=${() => {
                setTyped('')
                searchInput.current?.focus()
              }}
            >
              ×
            </button>`
          : null
      }
    </div>
    ${
      view.needle && found > 0
        ? html`<p class="search-summary muted" role="status" title=${strings.searchScope}>
            ${strings.searchCount(found)} ·
            <button class="link" disabled=${searchBusy} onClick=${() => void loadSearch(view.needle, 'first')}>
              ${strings.searchClosed}
            </button>
          </p>`
        : null
    }
    ${view.needle && searchError ? html`<p class="note error search-error" role="alert">${searchError}</p>` : null}
    <${BotStrip} bots=${view.bots} current=${view.bot} onPick=${setBot} />
    ${
      board.failures.length || discoveryError
        ? html`<div class="notice" role="status">
            <strong>${strings.partial}</strong
            >${discoveryError && !board.failures.some((failure) => failure.reason === discoveryError) ? html`<div>${discoveryError}</div>` : null}${board.failures.map((failure) => html`<div>${strings.failure(failureLabel(failure), failure.reason)}</div>`)}
          </div>`
        : null
    }
    ${error ? html`<div class="notice danger" role="alert"><strong>${strings.refreshFailed}</strong>${error}</div>` : null}
    ${
      view.needle && found === 0
        ? html`<div class="empty search-empty" role="status">
            <strong>${strings.searchNone(query.trim())}</strong>
            <span class="muted">${strings.searchScope}</span>
            <button class="link" disabled=${searchBusy} onClick=${() => void loadSearch(view.needle, 'first')}>
              ${searchBusy ? strings.closedLoading : strings.searchClosed}
            </button>
          </div>`
        : view.empty && view.empty !== 'search'
          ? closedToday
            ? null
            : html`<div class="empty">
                <strong>${view.empty === 'filtered' ? strings.noneFiltered : strings.nothing}</strong>
                <span class="muted">${view.empty === 'filtered' ? strings.pickOther : strings.carryOn}</span>
              </div>`
          : closedToday
            ? null
            : view.groups.map(
                (group) =>
                  html`<${Group}
                    key=${group.status}
                    group=${group}
                    board=${board}
                    showBot=${view.bot === null}
                    actions=${{
                      opening: (item: BotItem) => opening.includes(item.key),
                      hostName: (item: BotItem) => (hostNames ? (hostNames[item.hostId] ?? item.hostName) : null),
                      expanded,
                      details,
                      openNote,
                      foldsOpen,
                      fresh: isFresh,
                      quick: deliveryOf,
                      onQuick: quickAnswer,
                      onUndo: undoQuick,
                      selected,
                      onToggle: toggleItem,
                      draft: (item: BotItem) => drafts[replyKey(item)]?.draft ?? emptyDraft,
                      onDraft: (item: BotItem, draft: Draft) =>
                        setDrafts((all) => ({ ...all, [replyKey(item)]: { item, draft } })),
                      onDelivery: recordDelivery,
                      onOpenChat: openChat,
                      onRefreshDetail: (item: BotItem) =>
                        void loadDetail(item, details[item.key]?.status === 'preview'),
                      onSnooze: snooze,
                      needle: view.needle,
                      note: (item: BotItem) => actionNote(acts[item.key], pendingOf(board, item)),
                      actionBar: (item: BotItem) =>
                        html`<${ActionBar}
                          key=${item.key}
                          closed=${false}
                          enabled=${hookOf(item).configured}
                          state=${acts[item.key]}
                          pending=${pendingOf(board, item)}
                          setup=${hookOf(item).setup}
                          onAction=${(action: PanelAction, text: string, confirmed: boolean) => void runAction(item, action, text, confirmed)}
                        />`
                    }}
                    onToggle=${() => setOpen((list) => toggle(list, group.status))}
                    onMore=${() => setUncapped((list) => toggle(list, group.status))}
                    onOlder=${() => setOlderOpen((list) => toggle(list, group.status))}
                  />`
              )
    }
    <${ClosedSection}
      state=${closedState}
      rows=${closedRows}
      open=${closedOpen || closedToday || (!!view.needle && closedRows.length > 0)}
      today=${closedToday}
      partial=${closedToday ? todayPartial : closedState.hasMore || closedState.truncated}
      needle=${view.needle}
      picked=${closedPicked}
      acts=${acts}
      board=${board}
      hookOf=${hookOf}
      onToggle=${() => {
        if (closedToday) setClosedToday(false)
        setClosedOpen(!(closedOpen || closedToday))
      }}
      onLoad=${(mode: 'first' | 'more') => void (searchHere ? loadSearch(view.needle, mode) : loadClosed(mode))}
      onPick=${(key: string) => setClosedPicked(closedPicked === key ? null : key)}
      onAction=${(row: ClosedItemSummary, action: PanelAction, text: string, confirmed: boolean) =>
        void runAction({ ...row, key: itemKey(row.hostId, row.number) }, action, text, confirmed)}
    />
  </main>`
}
