// The action webhook card: which bots can act from the panel, and the two steps that connect one. Step 1
// copies the command that creates the bot's automation; step 2 saves the URL it gives, encrypted by the
// worker. The URL typed lives only in the form's own state: never logged, never stored here, and gone
// once saved, once the card closes, or once another bot is picked.
import { html, useEffect, useRef, useState } from '../vendor/preact.mjs'
import { language, t } from '../i18n'
import type { Board, WebhookInfo, WebhookSetup } from '../protocol'
import { copyText } from './clipboard'

export type HookTarget = Pick<WebhookInfo, 'hostId' | 'bot'>
export type HookEntry = WebhookInfo & { key: string; hostName: string; label: string; named: boolean }
export type HookStatus = 'missing' | 'connected' | 'secretError'
type Shell = 'bash' | 'pwsh'

export const hookKey = (target: HookTarget) => JSON.stringify([target.hostId, target.bot])

export const hookStatus = (entry: WebhookInfo): HookStatus =>
  entry.secretError ? 'secretError' : entry.configured ? 'connected' : 'missing'

/**
 * The bots of the hosts on screen the card can set up, this computer's first. A bot on a remote host, or
 * one whose name another host also uses, says which host it is on: two of them are never told apart by
 * their name alone.
 */
export function hookEntries(board: Pick<Board, 'webhooks' | 'hosts' | 'selectedHosts'>): HookEntry[] {
  const names = new Map(board.hosts.map((host) => [host.id, host.name]))
  const shown = (board.webhooks ?? []).filter((hook) => board.selectedHosts.includes(hook.hostId))
  const uses = new Map<string, number>()
  for (const hook of shown) uses.set(hook.bot, (uses.get(hook.bot) ?? 0) + 1)
  const strings = t().panel
  return shown
    .map((hook) => {
      const hostName = names.get(hook.hostId) ?? hook.hostId
      const named = hook.isRemote || (uses.get(hook.bot) ?? 0) > 1
      return {
        ...hook,
        key: hookKey(hook),
        hostName,
        named,
        label: named ? strings.onHost(hook.bot, hostName) : hook.bot
      }
    })
    .sort(
      (a, b) =>
        Number(a.hostId !== 'local') - Number(b.hostId !== 'local') ||
        a.hostName.localeCompare(b.hostName, language()) ||
        a.bot.localeCompare(b.bot, language())
    )
}

export function hookSummary(entries: readonly HookEntry[]) {
  return {
    total: entries.length,
    connected: entries.filter((entry) => hookStatus(entry) === 'connected').length,
    failing: entries.filter((entry) => entry.secretError).length
  }
}

/** The bot the card opens on: the one asked for, else one that still needs setting up, else the first. */
export function defaultHook(entries: readonly HookEntry[], wanted: string | null): string | null {
  if (wanted && entries.some((entry) => entry.key === wanted)) return wanted
  return (entries.find((entry) => hookStatus(entry) !== 'connected') ?? entries[0])?.key ?? null
}

/** What failed, without any URL a message might carry. */
export const reasonOf = (failure: unknown) =>
  (failure instanceof Error ? failure.message : String(failure)).replace(/https?:\/\/\S+/gi, '…')

function StatusChip({ status }: { status: HookStatus }) {
  const strings = t().panel.hook.status
  const tone = status === 'connected' ? 'success' : status === 'secretError' ? 'danger' : 'muted'
  return html`<span class=${`chip ${tone} hook-chip`} data-status=${status}>${strings[status]}</span>`
}

/** What a save or removal came to: the form clears on `saved`, shows an error, or ignores a press on a busy bot. */
export type HookSaveResult = 'saved' | 'busy' | { error: string }
export type HookPhase = 'saving' | 'removing'

type SetupState =
  | { status: 'loading'; key: string }
  | { status: 'ready'; key: string; setup: WebhookSetup }
  | { status: 'failed'; key: string; error: string }

export function WebhookCard({
  entries,
  target,
  gone,
  unconfirmed = null,
  onTarget,
  onClose,
  saving,
  onSave
}: {
  entries: HookEntry[]
  target: string | null
  /** The bot being set up left the board: what was typed for it went with it. */
  gone: boolean
  /** A save or removal the worker took but whose returned board could not confirm it: said until the next step. */
  unconfirmed?: string | null
  onTarget: (key: string) => void
  onClose: () => void
  /** Saves under way per bot, kept by the panel: a card closed and opened again still sees them. */
  saving: Record<string, HookPhase>
  onSave: (entry: HookEntry, url: string) => Promise<HookSaveResult>
}) {
  const strings = t().panel.hook
  const entry = entries.find((one) => one.key === target) ?? null
  const [shell, setShell] = useState<Shell>(() => (/^win/i.test(window.navigator.platform ?? '') ? 'pwsh' : 'bash'))
  const [setup, setSetup] = useState<SetupState | null>(null)
  const [copyNote, setCopyNote] = useState<{ ok: boolean } | null>(null)
  // each bot picked, and the card closing, starts a generation: a command read for an earlier one is dropped
  const generation = useRef(0)
  async function loadSetup(of: HookEntry): Promise<void> {
    const mine = ++generation.current
    setSetup({ status: 'loading', key: of.key })
    try {
      const result = await orca.plugin.request(
        'webhook.setupCommand',
        { hostId: of.hostId, bot: of.bot },
        { timeoutMs: 15_000 }
      )
      if (mine === generation.current) setSetup({ status: 'ready', key: of.key, setup: result })
    } catch (failure) {
      if (mine === generation.current) setSetup({ status: 'failed', key: of.key, error: reasonOf(failure) })
    }
  }
  // a copy still under way for an earlier bot, shell or card says nothing about this one
  const copying = useRef(0)
  useEffect(() => {
    copying.current++
    setCopyNote(null)
    if (entry) void loadSetup(entry)
    else setSetup(null)
    return () => {
      generation.current++
      copying.current++
    }
  }, [entry?.key])

  const ready = setup?.status === 'ready' && setup.key === entry?.key ? setup.setup : null
  const pwsh = !!ready?.setupCommandPwsh
  const command = ready ? (shell === 'pwsh' && pwsh ? ready.setupCommandPwsh : ready.setupCommand) : ''
  async function copy(): Promise<void> {
    if (!command) return
    const mine = ++copying.current
    const ok = await copyText(command)
    if (mine === copying.current) setCopyNote({ ok })
  }
  const status = entry ? hookStatus(entry) : null
  const remote = !!entry && (entry.isRemote || !!ready?.isRemote)

  return html`<section
    class="hook-card"
    aria-label=${strings.title}
    onKeyDown=${(event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.stopPropagation()
      onClose()
    }}
  >
    <div class="hook-head">
      <p class="hook-title">${strings.title}</p>
      <button class="act hook-close" onClick=${onClose}>${strings.close}</button>
    </div>
    <p class="note muted">${strings.intro}</p>
    ${
      entries.length
        ? html`<ul class="hook-targets" aria-label=${strings.targets}>
            ${entries.map(
              (one) =>
                html`<li key=${one.key}>
                  <button
                    class="hook-target"
                    data-host=${one.hostId}
                    data-bot=${one.bot}
                    aria-pressed=${one.key === entry?.key}
                    aria-label=${`${one.label}, ${strings.status[hookStatus(one)]}`}
                    onClick=${() => one.key !== entry?.key && onTarget(one.key)}
                  >
                    <span class="hook-name truncate">${one.bot}</span>
                    ${one.named ? html`<span class="host-badge truncate">${one.hostName}</span>` : null}
                    <${StatusChip} status=${hookStatus(one)} />
                  </button>
                </li>`
            )}
          </ul>`
        : unconfirmed
          ? null
          : html`<p class="note muted hook-none">${strings.none}</p>`
    }
    ${gone ? html`<p class="note warn hook-gone" role="status">${strings.gone}</p>` : null}
    ${unconfirmed ? html`<p class="note error hook-unconfirmed" role="alert">${unconfirmed}</p>` : null}
    ${
      !entry
        ? entries.length && !gone
          ? html`<p class="note muted">${strings.pick}</p>`
          : null
        : html`<div class="hook-target-detail">
            <p class="hook-state">
              <strong class="truncate">${entry.label}</strong>
              <${StatusChip} status=${status!} />
            </p>
            ${
              status === 'connected' || status === 'secretError'
                ? html`<p class="note muted hook-preview">${strings.connectedTo(entry.preview ?? strings.hidden)}</p>`
                : null
            }
            ${status === 'secretError' ? html`<p class="note error hook-secret" role="alert">${strings.secretError}</p>` : null}
            ${remote ? html`<p class="note remote-note hook-remote">${strings.remote(entry.hostName)}</p>` : null}
            <div class="hook-step">
              <p class="hook-step-title">${strings.step1}</p>
              <p class="note muted">${strings.step1Hint}</p>
              ${
                setup?.status === 'failed' && setup.key === entry.key
                  ? html`<p class="note error hook-setup-error" role="alert">
                      ${strings.loadFailed(setup.error)}
                      <button class="link" onClick=${() => void loadSetup(entry)}>${strings.retry}</button>
                    </p>`
                  : !ready
                    ? html`<p class="note muted hook-loading" role="status">${strings.loading}</p>`
                    : html`${
                          pwsh
                            ? html`<div class="hook-shells" role="group" aria-label=${strings.shell}>
                                ${(['bash', 'pwsh'] as const).map(
                                  (one) =>
                                    html`<button
                                      class="act"
                                      data-shell=${one}
                                      aria-pressed=${shell === one}
                                      onClick=${() => {
                                        setShell(one)
                                        copying.current++
                                        setCopyNote(null)
                                      }}
                                    >
                                      ${strings[one]}
                                    </button>`
                                )}
                              </div>`
                            : null
                        }
                        <pre
                          class="hook-command"
                          tabindex="0"
                          aria-label=${strings.commandLabel}
                        ><code>${command}</code></pre>
                        ${ready.shellHint ? html`<p class="note muted hook-shell-hint">${ready.shellHint}</p>` : null}
                        <div class="hook-row">
                          <button class="act primary hook-copy" onClick=${() => void copy()}>${strings.copy}</button>
                          ${
                            copyNote
                              ? html`<p
                                  class=${`note ${copyNote.ok ? 'muted' : 'error'} hook-copy-note`}
                                  role=${copyNote.ok ? 'status' : 'alert'}
                                >
                                  ${copyNote.ok ? strings.copied : strings.copyFailed}
                                </p>`
                              : null
                          }
                        </div>`
              }
            </div>
            <${HookForm} key=${entry.key} entry=${entry} phase=${saving[entry.key] ?? null} onSave=${onSave} />
          </div>`
    }
  </section>`
}

/** Step 2: the URL, masked, saved or replaced; or the webhook removed after a second press. */
function HookForm({
  entry,
  phase,
  onSave
}: {
  entry: HookEntry
  phase: HookPhase | null
  onSave: (entry: HookEntry, url: string) => Promise<HookSaveResult>
}) {
  const strings = t().panel.hook
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const configured = entry.configured
  // the panel holds the one save per bot: a second press, Enter, or a card opened again while it runs sends nothing
  async function save(removing: boolean): Promise<void> {
    const value = removing ? '' : url.trim()
    if (!removing) {
      if (!value) return
      if (!/^https?:\/\/[^\s/?#]+/i.test(value)) return setError(strings.invalid)
    }
    setError(null)
    const result = await onSave(entry, value)
    if (result === 'busy') return
    if (result === 'saved') {
      setUrl('')
      setConfirming(false)
    } else setError(result.error)
  }
  const id = `hook-url-${encodeURIComponent(entry.key)}`
  return html`<div class="hook-step">
    <p class="hook-step-title">${configured ? strings.step2Replace : strings.step2}</p>
    <label class="note muted" for=${id}>${strings.urlLabel}</label>
    <input
      id=${id}
      class="own hook-url"
      type="password"
      autocomplete="off"
      spellcheck="false"
      autocapitalize="off"
      maxlength="2048"
      placeholder=${strings.urlPlaceholder}
      value=${url}
      disabled=${phase !== null}
      onInput=${(event: Event) => {
        setUrl((event.target as HTMLInputElement).value)
        setError(null)
      }}
      onKeyDown=${(event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229 || event.repeat) return
        if (event.key === 'Enter') void save(false)
      }}
    />
    <p class="note muted">${strings.urlNote}</p>
    <div class="hook-row">
      <button class="act primary hook-save" disabled=${!url.trim() || phase !== null} onClick=${() => void save(false)}>
        ${phase === 'saving' ? strings.saving : configured ? strings.replace : strings.save}
      </button>
      ${
        configured && !confirming
          ? html`<button
              class="act danger hook-remove"
              disabled=${phase !== null}
              onClick=${() => {
                setConfirming(true)
                setError(null)
              }}
            >
              ${strings.remove}
            </button>`
          : null
      }
    </div>
    ${
      configured && confirming
        ? html`<div class="hook-confirm" role="group" aria-label=${strings.remove}>
            <p class="note warn">${strings.removeWarn(entry.label)}</p>
            <div class="hook-row">
              <button
                class="act danger solid hook-remove-confirm"
                disabled=${phase !== null}
                onClick=${() => void save(true)}
              >
                ${phase === 'removing' ? strings.removing : strings.confirmRemove}
              </button>
              <button class="act hook-remove-cancel" disabled=${phase !== null} onClick=${() => setConfirming(false)}>
                ${strings.cancel}
              </button>
            </div>
          </div>`
        : null
    }
    ${error ? html`<p class="note error hook-error" role="alert">${error}</p>` : null}
  </div>`
}
