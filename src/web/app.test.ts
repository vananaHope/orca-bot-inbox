import { test, assert } from 'orca/testing'
import { JSDOM } from 'jsdom'
import { render, html, useEffect } from '../vendor/preact.mjs'
import { App, requestPanelAction } from './app'
import { item } from '../test-fixtures'
import { localeLanguage, detectLanguage, setLanguage, t } from '../i18n'
import { STYLES } from './style'
import { bridgeBoard, measureBridgePayload } from '../server/bridge'
import { closedCatalog, closedQuery } from '../server/closed'
import type { Board, BotItem, ClosedItemSummary, ClosedPage, ItemDetail } from '../protocol'

async function until(check: () => boolean) {
  const end = Date.now() + 3000
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(check())
}

function AfterEffects({ done }: { done: () => void }) {
  useEffect(done, [done])
  return null
}

/** Waits for pending RPC continuations, then for Preact to flush the effects queued by that render. */
async function settled(probe: HTMLElement): Promise<void> {
  await new Promise<void>((done) => setImmediate(done))
  await new Promise<void>((done) => render(html`<${AfterEffects} done=${done} />`, probe))
}

test('refresh invalidates folded details and replaces an expanded free question without blanking the screen', async () => {
  setLanguage('en')
  const dom = new JSDOM('<body><main id="root"></main></body>')
  const root = dom.window.document.querySelector<HTMLElement>('#root')!
  const board: Board = {
    truncated: true,
    webhookIndexError: true,
    webhookLegacyError: true,
    items: [item({ hostId: 'rho', number: 14, questionId: 'q' })],
    hosts: [{ id: 'rho', name: 'Rho', reachable: true, readBots: ['Cofounder'] }],
    selectedHosts: ['rho'],
    failures: [{ hostId: 'rho', bot: 'Other', reason: '500 item limit' }],
    loadedAt: 1,
    avatars: {},
    snoozedHere: []
  }
  let comment = 'Original comment',
    shown = 0,
    refreshes = 0
  let waiting: Promise<void> | undefined
  const api = {
    host: { call: async () => ({ value: null }) },
    plugin: {
      on: () => ({ dispose() {} }),
      request: async (name: string, input?: { refresh?: boolean }) => {
        if (name === 'board.load') {
          if (input?.refresh) refreshes++
          return { ...board }
        }
        assert.equal(name, 'item.show')
        shown++
        await waiting
        return {
          questionEventId: 'q',
          decisions: [],
          moreDecisions: 0,
          explanation: comment,
          history: [],
          description: null
        }
      }
    }
  }
  Object.assign(globalThis, { document: dom.window.document, window: dom.window, orca: api })
  const click = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click()
  try {
    render(html`<${App} />`, root)
    await until(() => !!root.querySelector('button.item'))
    assert.ok(root.textContent?.includes(t().truncatedBoard))
    assert.ok(root.textContent?.includes(t().webhook.read))
    assert.ok(root.textContent?.includes(t().webhook.legacyRead))
    click('button.item')
    await until(() => !!root.textContent?.includes('Original comment'))
    assert.equal(root.querySelectorAll('.fresh').length, 0)
    assert.ok(root.textContent?.includes(t().remoteReadOnly))
    click('button.item')
    await until(() => !root.querySelector('.detail'))
    comment = 'New comment on the same question'
    click('button.icon-button[aria-busy]')
    await until(
      () => refreshes === 1 && root.querySelector('button.icon-button[aria-busy]')?.getAttribute('aria-busy') !== 'true'
    )
    click('button.item')
    await until(() => !!root.textContent?.includes(comment))
    const calls = shown
    let release!: () => void
    waiting = new Promise((resolve) => (release = resolve))
    click('button.icon-button[aria-busy]')
    await until(() => shown > calls)
    assert.ok(root.textContent?.includes(comment))
    assert.equal(root.querySelector('.detail .skeleton'), null)
    comment = 'Background update'
    release()
    await until(() => !!root.textContent?.includes(comment))
    board.hosts[0].readBots!.push('New bot')
    board.items.push(item({ hostId: 'rho', bot: 'New bot', number: 15, questionId: 'q2', title: 'Second decision' }))
    click('button.icon-button[aria-busy]')
    await until(() => root.querySelectorAll('.fresh').length === 1)
    assert.match(root.querySelector('.fresh')!.closest('button.item')!.textContent!, /Second decision/)
  } finally {
    render(html`<span />`, root)
    dom.window.close()
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'document')
    Reflect.deleteProperty(globalThis, 'orca')
  }
})

test('late detail results cannot replace later reads and failed background reads preserve the focused draft', async () => {
  setLanguage('en')
  const dom = new JSDOM('<main></main>')
  const root = dom.window.document.querySelector('main')!
  const board: Board = {
    items: [item({ number: 14, questionId: 'q' })],
    hosts: [{ id: 'local', name: 'SRP', reachable: true, readBots: ['Cofounder'] }],
    selectedHosts: ['local'],
    failures: [],
    discoveryError: 'Discovery offline.',
    avatars: {},
    snoozedHere: [],
    loadedAt: Date.now()
  }
  const reads: { ok: (body: string) => void; fail: () => void }[] = []
  const api = {
    host: { call: async () => ({ value: null }) },
    plugin: {
      on: () => ({ dispose() {} }),
      request: async (name: string) => {
        if (name === 'board.load') return { ...board }
        assert.equal(name, 'item.show')
        return new Promise((resolve, reject) =>
          reads.push({
            ok: (explanation) =>
              resolve({
                questionEventId: 'q',
                explanation,
                decisions: [{ question: 'Decide', replies: [] }],
                history: [],
                moreDecisions: 0,
                description: null
              }),
            fail: () => reject(new Error('Detail offline'))
          })
        )
      }
    }
  }
  Object.assign(globalThis, { document: dom.window.document, window: dom.window, orca: api })
  const click = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click()
  const refresh = () => click('button.icon-button[aria-busy]')
  const probe = dom.window.document.createElement('div')
  const tick = () => settled(probe)
  try {
    render(html`<${App} />`, root)
    await until(() => !!root.querySelector('button.item'))
    assert.ok(!root.textContent?.includes('Discovery offline.'))
    board.selectedHosts.push('rho')
    board.failures = [
      { wholeHost: true, hostId: 'rho', bot: 'Rho', reason: 'unavailable' },
      { hostId: 'local', bot: 'Other', reason: 'truncated' }
    ]
    click('button.item')
    await until(() => reads.length === 1 && !!root.querySelector('button.item[aria-expanded="true"]'))
    await tick()
    refresh()
    await until(() => reads.length === 2)
    await tick()
    reads[1].ok('Current body')
    await until(() => !!root.querySelector('input.own'))
    assert.match(root.textContent!, /Server Rho: unavailable/)
    assert.match(root.textContent!, /Other: truncated/)
    assert.ok(!root.textContent!.includes('Server Other'))
    assert.match(root.textContent!, /Discovery offline\./)
    // The first, foreground read fails after its replacement succeeded.
    reads[0].fail()
    await tick()
    assert.match(root.textContent!, /Current body/)
    const input = root.querySelector<HTMLInputElement>('input.own')!
    input.focus()
    input.value = 'my draft'
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    refresh()
    await until(() => reads.length === 3)
    reads[2].fail()
    await tick()
    assert.equal(root.querySelector('input.own'), input)
    assert.equal(dom.window.document.activeElement, input)
    assert.equal(input.value, 'my draft')
    assert.match(root.textContent!, /Current body/)
    assert.ok(!root.textContent!.includes('Detail offline'))
    refresh()
    await until(() => reads.length === 4)
    refresh()
    await until(() => reads.length === 5)
    reads[3].ok('Superseded body')
    await tick()
    assert.match(root.textContent!, /Current body/)
    reads[4].ok('Latest body')
    await until(() => !!root.textContent?.includes('Latest body'))
    assert.equal(input.value, 'my draft')
    click('button.item')
    await until(() => !root.querySelector('.detail'))
    refresh()
    await tick()
    click('button.item')
    await until(() => reads.length === 6)
    reads[5].fail()
    await until(() => !!root.querySelector('.detail [role="alert"]'))
    assert.match(root.querySelector('.detail [role="alert"]')!.textContent!, /Detail offline/)
  } finally {
    render(html`<span />`, root)
    render(html`<span />`, probe)
    dom.window.close()
    for (const key of ['window', 'document', 'orca']) Reflect.deleteProperty(globalThis, key)
  }
})

type Panel = {
  root: HTMLElement
  window: JSDOM['window']
  sent: (name: string) => Record<string, unknown>[]
  click: (selector: string) => void
  press: (target: Element, key: string) => KeyboardEvent
  post: (board: Board) => void
  /** Sends the panel another event the worker raises, such as item.focus. */
  emit: (event: string, payload: unknown) => void
  /** Once every pending reply is drawn and its effects ran: what did not happen by then will not. */
  settle: () => Promise<void>
}

/** Draws the panel over a board, with the worker's replies given per request; any other request fails. */
async function withPanel(
  board: Board,
  replies: Record<string, (input: never) => unknown>,
  check: (panel: Panel) => Promise<void>,
  settings?: Record<string, unknown>
): Promise<void> {
  const dom = new JSDOM('<head></head><main></main>')
  const style = dom.window.document.createElement('style')
  style.textContent = STYLES
  dom.window.document.head.append(style)
  // jsdom lays nothing out, so it has no scrollIntoView
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined
  const root = dom.window.document.querySelector('main')!
  const probe = dom.window.document.createElement('div')
  const requests: { name: string; input: Record<string, unknown> }[] = []
  let post: (board: Board) => void = () => undefined
  const listeners: Record<string, (payload: never) => void> = {}
  const all: Record<string, (input: never) => unknown> = { 'board.load': () => ({ ...board }), ...replies }
  const api = {
    host: { call: async () => ({ value: null }) },
    ...(settings && {
      settings: { get: async (key: string) => settings[key], onDidChange: () => ({ dispose() {} }) }
    }),
    plugin: {
      on: (event: string, listener: (board: Board) => void) => {
        if (event === 'board.changed') post = listener
        listeners[event] = listener as (payload: never) => void
        return { dispose() {} }
      },
      request: async (name: string, input: Record<string, unknown> = {}) => {
        requests.push({ name, input })
        const reply = all[name]
        if (!reply) throw new Error(`unexpected ${name}`)
        return reply(input as never)
      }
    }
  }
  Object.assign(globalThis, { document: dom.window.document, window: dom.window, orca: api })
  try {
    render(html`<${App} />`, root)
    await until(() => !!root.querySelector('.group, .empty'))
    await check({
      root,
      window: dom.window,
      sent: (name) => requests.filter((request) => request.name === name).map((request) => request.input),
      click: (selector) => {
        const button = root.querySelector<HTMLButtonElement>(selector)
        assert.ok(button, selector)
        button.click()
      },
      press: (target, key) => {
        const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        target.dispatchEvent(event)
        return event
      },
      post: (next) => post(next),
      emit: (event, payload) => listeners[event]?.(payload as never),
      settle: () => settled(probe)
    })
  } finally {
    render(html`<span />`, root)
    render(html`<span />`, probe)
    dom.window.close()
    for (const key of ['window', 'document', 'orca']) Reflect.deleteProperty(globalThis, key)
    setLanguage('en')
  }
}

const REMOTE = 'env-home'
const localHost = { id: 'local', name: 'SRP', reachable: true, readBots: ['CEO'] }
const remoteHost = { id: REMOTE, name: 'MyHome', reachable: true, readBots: ['CEO'] }
const mine = (fields: Partial<BotItem> = {}) =>
  item({
    number: 1,
    bot: 'CEO',
    hostName: 'SRP',
    title: 'Local decision',
    questionId: 'q1',
    quickReply: { question: 'Ship?', label: 'Yes' },
    ...fields
  })
const theirs = (fields: Partial<BotItem> = {}) =>
  item({
    number: 1,
    bot: 'CEO',
    hostId: REMOTE,
    hostName: 'MyHome',
    title: 'Remote decision',
    questionId: 'q9',
    quickReply: { question: 'Merge?', label: 'Merge now' },
    ...fields
  })
const boardOf = (items: BotItem[], fields: Partial<Board> = {}): Board => ({
  items,
  hosts: [localHost, remoteHost],
  selectedHosts: ['local', REMOTE],
  failures: [],
  avatars: { CEO: 'data:image/svg+xml;base64,AA' },
  snoozedHere: [],
  loadedAt: 1,
  ...fields
})
const detailOf = (of: BotItem, fields: Partial<ItemDetail> = {}): ItemDetail => ({
  hostId: of.hostId,
  hostName: of.hostName,
  key: of.key,
  questionEventId: of.questionId ?? '',
  decisions: [
    {
      question: 'Go ahead?',
      replies: [
        { label: 'Yes', recommended: true },
        { label: 'No', recommended: false }
      ]
    }
  ],
  moreDecisions: 0,
  explanation: null,
  description: null,
  history: [],
  ...fields
})
const rowOf = (root: HTMLElement, key: string) =>
  root.querySelector<HTMLButtonElement>(`button.item[data-number="${key}"]`)!
const pressed = (root: HTMLElement) =>
  [...root.querySelectorAll('button.host')].map((chip) => chip.getAttribute('aria-pressed'))
const FOLLOWING = 4

test('a local-only panel shows no host chip and no host badge', async () => {
  setLanguage('en')
  const local = boardOf([mine()], { hosts: [localHost], selectedHosts: ['local'] })
  await withPanel(local, { 'item.show': () => detailOf(mine()) }, async ({ root, click }) => {
    assert.equal(root.querySelector('.hosts'), null)
    click('button.item')
    await until(() => !!root.querySelector('.ask-block'))
    assert.equal(root.querySelector('.host-badge, .bot-host, .read-only'), null)
  })
  // a paired server left unselected offers its chip, and still no badge
  await withPanel(boardOf([mine()], { selectedHosts: ['local'] }), {}, async ({ root }) => {
    assert.deepEqual(pressed(root), ['true', 'false'])
    assert.equal(root.querySelector('.host-badge'), null)
  })
})

test('a host chip selects and deselects through hosts.select, between the header and the bots', async () => {
  setLanguage('en')
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const both = boardOf([mine(), theirs()])
  await withPanel(
    boardOf([mine()], { selectedHosts: ['local'] }),
    {
      'hosts.select': async ({ hostIds }: { hostIds: string[] }) => {
        if (hostIds.length === 2) await held
        return { ...both, items: hostIds.includes(REMOTE) ? both.items : [mine()], selectedHosts: hostIds }
      }
    },
    async ({ root, click, sent }) => {
      const strip = root.querySelector('.hosts')!
      assert.ok(root.querySelector('.header')!.compareDocumentPosition(strip) & FOLLOWING)
      assert.ok(strip.compareDocumentPosition(root.querySelector('.bots')!) & FOLLOWING)
      assert.deepEqual(
        [...strip.querySelectorAll('button')].map((chip) => chip.textContent!.trim()),
        ['SRP', 'MyHome']
      )
      click(`button.host[data-host="${REMOTE}"]`)
      // pressed at once, busy until the worker answers
      await until(() => pressed(root).join() === 'true,true')
      assert.equal(root.querySelector('.hosts')!.getAttribute('aria-busy'), 'true')
      assert.match(root.querySelector('.hosts-note[role="status"]')!.textContent!, /Updating/)
      release()
      await until(() => !!rowOf(root, `${REMOTE}:1`) && !root.querySelector('.hosts-note'))
      click(`button.host[data-host="${REMOTE}"]`)
      await until(() => !rowOf(root, `${REMOTE}:1`))
      assert.deepEqual(
        sent('hosts.select').map((input) => input.hostIds),
        [['local', REMOTE], ['local']]
      )
      assert.deepEqual(pressed(root), ['true', 'false'])
    }
  )
})

test('presses in a row build on each other, and an older reply does not undo the newer one', async () => {
  setLanguage('en')
  const other = { id: 'env-lab', name: 'Lab' }
  const releases: (() => void)[] = []
  const start = boardOf([mine()], { hosts: [localHost, remoteHost, other], selectedHosts: ['local'] })
  await withPanel(
    start,
    {
      'hosts.select': async ({ hostIds }: { hostIds: string[] }) => {
        await new Promise<void>((resolve) => releases.push(resolve))
        return { ...start, selectedHosts: hostIds }
      }
    },
    async ({ root, click, sent, settle }) => {
      click(`button.host[data-host="${REMOTE}"]`)
      click('button.host[data-host="env-lab"]')
      await until(() => releases.length === 2)
      assert.deepEqual(
        sent('hosts.select').map((input) => input.hostIds),
        [
          ['local', REMOTE],
          ['local', REMOTE, 'env-lab']
        ]
      )
      releases[1]!()
      await until(() => pressed(root).join() === 'true,true,true' && !root.querySelector('.hosts-note'))
      releases[0]!()
      await settle()
      assert.deepEqual(pressed(root), ['true', 'true', 'true'])
    }
  )
})

test('a board pushed while a selection is under way keeps the chips on the selection asked for', async () => {
  setLanguage('en')
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const start = boardOf([mine()], { selectedHosts: ['local'] })
  await withPanel(
    start,
    {
      'hosts.select': async () => {
        await held
        return boardOf([mine(), theirs()])
      }
    },
    async ({ root, click, post }) => {
      click(`button.host[data-host="${REMOTE}"]`)
      await until(() => pressed(root).join() === 'true,true')
      post({ ...start, items: [mine({ title: 'Pushed meanwhile' })] })
      await until(() => root.textContent!.includes('Pushed meanwhile'))
      assert.deepEqual(pressed(root), ['true', 'true'])
      release()
      await until(() => !!rowOf(root, `${REMOTE}:1`))
      assert.equal(root.querySelector('.hosts')!.getAttribute('aria-busy'), 'false')
    }
  )
})

test('the last selected host stays selected, and a refused change says why and shows what is really read', async () => {
  setLanguage('en')
  await withPanel(
    boardOf([mine()], { selectedHosts: ['local'] }),
    {
      'hosts.select': () => {
        throw new Error('Select a registered Orca server.')
      }
    },
    async ({ root, click, sent }) => {
      const last = root.querySelector('button.host[data-host="local"]')!
      assert.equal(last.getAttribute('aria-disabled'), 'true')
      assert.match(last.getAttribute('title')!, /At least one host/)
      click('button.host[data-host="local"]')
      await until(() => root.querySelector('.announce')!.textContent!.includes(t().panel.hostLast))
      assert.deepEqual(sent('hosts.select'), [])
      assert.deepEqual(pressed(root), ['true', 'false'])

      const loads = sent('board.load').length
      click(`button.host[data-host="${REMOTE}"]`)
      await until(() => !!root.querySelector('.notice.danger[role="alert"]'))
      assert.match(root.querySelector('.notice.danger')!.textContent!, /Could not change.*registered Orca server/)
      await until(() => sent('board.load').length === loads + 1)
      assert.deepEqual(pressed(root), ['true', 'false'])
      assert.ok(rowOf(root, '1'), 'the rows stay')
    }
  )
})

test('an unreachable host is marked on its chip with why, and the banner says it once', async () => {
  setLanguage('en')
  const reason = 'Could not refresh the list of Orca servers (offline).'
  const offline = boardOf([mine()], {
    hosts: [localHost, { id: REMOTE, name: 'MyHome', reachable: false, error: reason }],
    discoveryError: reason,
    failures: [
      { hostId: REMOTE, bot: 'MyHome', wholeHost: true, reason },
      { hostId: 'local', bot: 'QA', reason: 'cut off at 500 items' }
    ]
  })
  await withPanel(offline, {}, async ({ root }) => {
    const chip = root.querySelector(`button.host[data-host="${REMOTE}"]`)!
    assert.ok(chip.classList.contains('failed'))
    assert.ok(chip.querySelector('.host-flag'))
    assert.ok(chip.getAttribute('title')!.includes(reason))
    assert.ok(chip.getAttribute('aria-label')!.includes(reason))
    assert.equal(chip.getAttribute('aria-pressed'), 'true')
    assert.ok(root.querySelector('button.host[data-host="local"]')!.classList.contains('partial'))
    const banner = root.querySelector('.notice')!.textContent!
    assert.equal(banner.split(reason).length - 1, 1)
    assert.match(banner, /Server MyHome: /)
    assert.match(banner, /SRP · QA: cut off/)
  })
})

test('with several hosts, rows, details and bots of one name say which host they live on', async () => {
  setLanguage('en')
  await withPanel(
    boardOf([mine(), theirs(), theirs({ number: 2, key: `${REMOTE}:2`, bot: 'QA' })]),
    { 'item.show': () => detailOf(theirs()) },
    async ({ root, click }) => {
      const badge = (key: string) => rowOf(root, key).querySelector('.host-badge')!.textContent!.trim()
      assert.deepEqual([badge('1'), badge(`${REMOTE}:1`)], ['SRP', 'MyHome'])
      const bots = [...root.querySelectorAll<HTMLElement>('.bot:not(.all)')]
      const bot = (label: string) => bots.find((chip) => chip.getAttribute('aria-label')!.startsWith(label))!
      const shownHost = (label: string) => bot(label).querySelector('.bot-host')?.textContent ?? null
      assert.deepEqual(['CEO · SRP', 'CEO · MyHome', 'QA · MyHome'].map(shownHost), ['SRP', 'MyHome', null])
      const remoteCeo = bot('CEO · MyHome')
      assert.match(remoteCeo.title, /^CEO · MyHome/)
      assert.equal(remoteCeo.querySelector('img'), null)
      assert.equal(remoteCeo.querySelector('.avatar.fallback.remote')!.textContent!.trim(), 'CE')
      assert.ok(bot('CEO · SRP').querySelector('img'))
      assert.equal(rowOf(root, `${REMOTE}:1`).querySelector('img'), null)
      assert.ok(rowOf(root, '1').querySelector('img'))

      remoteCeo.click()
      await until(() => root.querySelectorAll('button.item').length === 1)
      assert.equal(badge(`${REMOTE}:1`), 'MyHome')
      assert.match(root.querySelector('.headline')!.textContent!, /CEO · MyHome: 1 item needs you/)
      click('button.item')
      await until(() => !!root.querySelector('.ask-block'))
      assert.equal(root.querySelector('.detail .who .host-badge')!.textContent!.trim(), 'MyHome')
    }
  )
})

const REMOTE_QUESTIONS: [string, Partial<ItemDetail>][] = [
  ['with proposed replies', {}],
  ['with a free question', { decisions: [{ question: 'What name?', replies: [] }] }],
  ['with no question card', { decisions: [], explanation: 'Tell me what to do' }]
]
for (const [kind, fields] of REMOTE_QUESTIONS)
  test(`a remote item ${kind} is read-only and puts Open chat first`, async () => {
    setLanguage('en')
    await withPanel(
      boardOf([theirs()]),
      { 'item.show': () => detailOf(theirs(), fields), 'chat.open': () => ({ opened: true }) },
      async ({ root, click, sent }) => {
        const bar = root.querySelector('li .quickbar')!
        assert.ok(bar.querySelector('button')!.classList.contains('chat'))
        assert.equal(bar.querySelector('.send'), null)
        assert.equal(bar.querySelector('.chat')!.getAttribute('aria-label'), "Open CEO · MyHome's chat")
        click('button.item')
        await until(() => !!root.querySelector('.ask-block, .explanation'))
        const detail = root.querySelector('.detail')!
        assert.ok(detail.querySelector('button')!.classList.contains('open-chat'))
        assert.match(detail.querySelector('.open-chat')!.textContent!, /Open chat/)
        assert.equal(detail.querySelector('.remote-note')!.textContent, t().remoteReadOnly)
        assert.equal(detail.querySelector('.read-only')!.textContent, 'Read-only')
        assert.equal(detail.querySelector('.send-answer, .delivery-only'), null)
        if (fields.decisions?.length === 0) assert.equal(detail.querySelector('input.own'), null)
        assert.ok(!detail.textContent!.includes(t().panel.freeAnswer))
        const asked = detail.querySelector('.ask-block, .explanation')!
        assert.ok(detail.querySelector('.open-chat')!.compareDocumentPosition(asked) & FOLLOWING)
        click('.detail .open-chat')
        await until(() => sent('chat.open').length === 1)
        assert.deepEqual(sent('chat.open')[0], { hostId: REMOTE, chatId: null, bot: 'CEO' })
        assert.deepEqual(sent('item.answer'), [])
      }
    )
  })

test('a remote item that cannot be read still offers Open chat and says it is read-only', async () => {
  setLanguage('en')
  await withPanel(
    boardOf([theirs()]),
    {
      'item.show': () => {
        throw new Error('server offline')
      }
    },
    async ({ root, click }) => {
      click('button.item')
      await until(() => !!root.querySelector('.detail [role="alert"]'))
      assert.match(root.querySelector('.detail [role="alert"]')!.textContent!, /server offline/)
      assert.ok(root.querySelector('.detail .open-chat'))
      assert.equal(root.querySelector('.remote-note')!.textContent, t().remoteReadOnly)
      assert.equal(root.querySelector('.detail .host-badge')!.textContent!.trim(), 'MyHome')
    }
  )
})

for (const language of ['en', 'fr'] as const)
  test(`a local item puts Open chat before the reply, and says Send answer is only a chat message (${language})`, async () => {
    setLanguage(language)
    await withPanel(
      boardOf([mine()], { hosts: [localHost], selectedHosts: ['local'] }),
      {
        'item.show': () => detailOf(mine()),
        'chat.open': () => ({ opened: true }),
        'item.answer': () => ({ sent: true, question: 'q1', deliveryOnly: true })
      },
      async ({ root, click, sent }) => {
        const buttons = [...root.querySelectorAll('li .quickbar button')]
        assert.ok(buttons[0]!.classList.contains('chat'))
        assert.ok(buttons[1]!.classList.contains('send'))
        assert.match(buttons[1]!.getAttribute('data-tip')!, /chat message only|simple message/)
        click('li .quickbar .chat')
        await until(() => sent('chat.open').length === 1)
        assert.equal(sent('chat.open')[0]!.hostId, 'local')
        assert.equal(root.querySelector('.detail'), null, 'one press opens the chat, not the card')

        click('button.item')
        await until(() => !!root.querySelector('.detail .reply'))
        const detail = root.querySelector('.detail')!
        assert.ok(detail.querySelector('button')!.classList.contains('open-chat'))
        assert.equal(detail.querySelector('.delivery-only')!.textContent, t().panel.deliveryOnly)
        assert.equal(detail.querySelector('.read-only, .remote-note'), null)
        click('.detail .reply')
        await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
        click('.send-answer')
        await until(() => !!root.querySelector('.detail .sent'))
        assert.deepEqual(sent('item.answer')[0]!.answers, [
          { question: 'Go ahead?', reply: 'Yes', selectedOption: 'Yes' }
        ])
        assert.equal(root.querySelector('.delivery-only'), null)
      }
    )
  })

test('a chat opened from a folded row is asked for once at a time and says there why it failed', async () => {
  setLanguage('en')
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await withPanel(
    boardOf([theirs({ status: 'in_progress', quickReply: null })]),
    {
      'chat.open': async () => {
        await held
        return { opened: false, code: 'gone', reason: 'Could not identify a unique bot home on this server.' }
      }
    },
    async ({ root, click, sent }) => {
      // an item that asks nothing still has its chat one press away, and no triage
      assert.equal(root.querySelectorAll('li .quickbar button').length, 1)
      click('li .quickbar .chat')
      await until(() => root.querySelector('.quickbar .chat')!.getAttribute('aria-busy') === 'true')
      click('li .quickbar .chat')
      release()
      await until(() => !!root.querySelector('.row-note[role="alert"]'))
      assert.match(root.querySelector('.row-note')!.textContent!, /unique bot home/)
      assert.equal(sent('chat.open').length, 1)
      await until(() => root.querySelector('.quickbar .chat')!.getAttribute('aria-busy') === 'false')
    }
  )
})

test('a chat that opens late leaves the failure of another row, and clears only its own', async () => {
  setLanguage('en')
  const replies: Record<string, ((answer: unknown) => void)[]> = { local: [], [REMOTE]: [] }
  await withPanel(
    boardOf([mine(), theirs()]),
    {
      'chat.open': ({ hostId }: { hostId: string }) =>
        new Promise((resolve) => {
          replies[hostId]!.push(resolve)
        })
    },
    async ({ root, settle }) => {
      const row = (key: string) => rowOf(root, key).closest('li')!
      const open = (key: string) => row(key).querySelector<HTMLButtonElement>('.chat')!.click()
      const note = (key: string) => row(key).querySelector('.row-note')?.textContent?.trim() ?? null
      const remote = `${REMOTE}:1`
      open(remote)
      open('1')
      await until(() => replies.local!.length === 1 && replies[REMOTE]!.length === 1)
      replies[REMOTE]![0]!({ opened: false, code: 'gone', reason: 'No bot home.' })
      await until(() => note(remote) === 'No bot home.')
      replies.local![0]!({ opened: true })
      await until(() => row('1').querySelector('.chat')!.getAttribute('aria-busy') === 'false')
      await settle()
      assert.equal(note(remote), 'No bot home.')
      // asking for another chat keeps it too
      open('1')
      await settle()
      assert.equal(note(remote), 'No bot home.')
      replies.local![1]!({ opened: true })
      open(remote)
      await until(() => note(remote) === null)
      replies[REMOTE]![1]!({ opened: true, reason: 'Opened the workspace instead.' })
      await until(() => note(remote) === 'Opened the workspace instead.')
      open(remote)
      await until(() => replies[REMOTE]!.length === 3)
      replies[REMOTE]![2]!({ opened: true })
      await settle()
      assert.equal(note(remote), null)
    }
  )
})

test('the keyboard opens a remote chat with C, and Enter unfolds a remote item instead of sending', async () => {
  setLanguage('en')
  await withPanel(
    boardOf([theirs()]),
    { 'item.show': () => detailOf(theirs()), 'chat.open': () => ({ opened: true }), 'item.snooze': () => boardOf([]) },
    async ({ root, window, press, sent, settle }) => {
      press(window.document.body, 'j')
      await until(() => !!root.querySelector('li.selected'))
      const row = rowOf(root, `${REMOTE}:1`)
      assert.equal(window.document.activeElement, row)
      // left to the row button, whose press unfolds; jsdom does not turn the key into that press
      assert.equal(press(row, 'Enter').defaultPrevented, false)
      row.click()
      await until(() => !!root.querySelector('.ask-block'))
      assert.equal(press(row, 'Enter').defaultPrevented, false)
      assert.equal(root.querySelector('.quick-note, .undo'), null)
      press(row, 'c')
      await until(() => sent('chat.open').length === 1)
      assert.equal(sent('chat.open')[0]!.hostId, REMOTE)
      // the key handler is renewed by each render's effects
      await settle()
      press(row, 'ArrowLeft')
      await until(() => !root.querySelector('.detail'))
      await settle()
      press(row, 'ArrowRight')
      await until(() => !!root.querySelector('.detail'))
      await settle()
      press(row, '?')
      await until(() => !!root.querySelector('.keys'))
      press(row, 'r')
      await until(() => sent('item.snooze').length === 1)
      assert.equal(sent('item.snooze')[0]!.hostId, REMOTE)
      assert.deepEqual(sent('item.answer'), [])
    }
  )
})

test('Enter on a selected local row sends its reply, but never from the row buttons or a host chip', async () => {
  setLanguage('en')
  await withPanel(boardOf([mine()]), {}, async ({ root, window, press, sent, settle }) => {
    press(window.document.body, 'j')
    await until(() => !!root.querySelector('li.selected'))
    assert.equal(press(root.querySelector('li .quickbar .chat')!, 'Enter').defaultPrevented, false)
    const host = root.querySelector('button.host')!
    for (const key of ['Enter', 'c', 'r']) assert.equal(press(host, key).defaultPrevented, false)
    await settle()
    assert.equal(root.querySelector('.undo'), null)
    assert.equal(press(rowOf(root, '1'), 'Enter').defaultPrevented, true)
    await until(() => !!root.querySelector('.undo'))
    // taken back before it leaves; jsdom has no CSS.escape
    Object.assign(globalThis, { CSS: { escape: (text: string) => text } })
    try {
      root.querySelector<HTMLButtonElement>('.undo')!.click()
      await until(() => !root.querySelector('.undo'))
    } finally {
      Reflect.deleteProperty(globalThis, 'CSS')
    }
    assert.deepEqual(sent('chat.open'), [])
    assert.deepEqual(sent('item.answer'), [])
  })
})

test('long host names wrap or end in an ellipsis instead of widening a narrow sidebar', async () => {
  setLanguage('fr')
  const name = 'un-serveur-au-nom-vraiment-tres-long-pour-une-barre-laterale-etroite'
  const title = 'un-titre-sans-aucune-espace-'.repeat(8)
  await withPanel(
    boardOf([mine(), theirs({ hostName: name, title })], { hosts: [localHost, { ...remoteHost, name }] }),
    { 'item.show': () => detailOf(theirs()) },
    async ({ root, window }) => {
      const css = (selector: string) => window.getComputedStyle(root.querySelector(selector)!)
      rowOf(root, `${REMOTE}:1`).click()
      await until(() => !!root.querySelector('.ask-block'))
      for (const selector of ['.hosts', '.bots', '.actions', '.who']) assert.equal(css(selector).flexWrap, 'wrap')
      const cut = ['.host .truncate', '.bot-host', '.item .host-badge', '.who .host-badge', '.open-chat .truncate']
      for (const selector of cut) assert.equal(css(selector).textOverflow, 'ellipsis', selector)
      root.querySelector<HTMLButtonElement>('.reply')!.click()
      await until(() => !!root.querySelector('.copy-chat'))
      assert.equal(css('.copy-chat').maxWidth, '100%')
      assert.equal(css('.copy-chat').overflowWrap, 'anywhere')
      assert.equal(css('.remote-note').overflowWrap, 'anywhere')
      assert.equal(css('li.expanded .item .title').overflowWrap, 'anywhere')
      assert.match(root.querySelector('.open-chat')!.textContent!, /Ouvrir le chat/)
      assert.equal(root.querySelector('.remote-note')!.textContent, t().remoteReadOnly)
      assert.equal(root.querySelector('.read-only')!.textContent, 'Lecture seule')
    }
  )
})

for (const local of [true, false]) {
  for (const mode of ['choice', 'typed', 'fallback', 'denied']) {
    test(`copy and open ${local ? 'local' : 'remote'} chat with ${mode}`, async () => {
      const of = local ? mine() : theirs()
      const other = local ? theirs() : mine()
      setLanguage('ko')
      await withPanel(
        boardOf([of, other]),
        {
          'item.show': ({ hostId }: { hostId: string }) => detailOf(hostId === of.hostId ? of : other),
          'chat.open': () => ({ opened: true })
        },
        async ({ root, window, click, sent }) => {
          let copied = ''
          Object.defineProperty(window.navigator, 'language', { value: 'ko-KR', configurable: true })
          assert.equal(detectLanguage(), 'ko')
          Object.defineProperty(window.navigator, 'language', { value: 'ko' })
          assert.equal(detectLanguage(), 'ko')
          Object.defineProperty(window.navigator, 'clipboard', {
            value: {
              writeText: async (text: string) => {
                if (mode === 'denied' || mode === 'fallback') throw new Error('denied')
                copied = text
              }
            }
          })
          window.document.execCommand = () => {
            copied = window.document.querySelector('textarea')!.value
            return mode === 'fallback'
          }
          click(`button.item[data-number="${of.key}"]`)
          await until(() => !!root.querySelector('.reply'))
          assert.equal(root.querySelector('.copy-chat'), null)
          if (mode === 'choice') click('.reply')
          else {
            const input = root.querySelector<HTMLInputElement>('input.own')!
            input.value = '확인했습니다'
            input.dispatchEvent(new window.Event('input', { bubbles: true }))
          }
          await until(() => root.querySelector('.copy-chat')?.textContent === '복사하고 채팅 열기')
          click('.copy-chat')
          await until(() => !!root.querySelector('.detail .note[role="status"]'))
          assert.equal(copied, mode === 'choice' ? 'Yes' : '확인했습니다')
          assert.equal(sent('chat.open')[0]?.hostId, of.hostId)
          assert.equal(
            root.querySelector('.detail .note[role="status"]')?.textContent,
            mode === 'denied'
              ? '답변을 복사하지 못했습니다. 채팅을 열었습니다.'
              : '답변을 복사했습니다. 채팅을 열었습니다. 답변을 붙여넣어 보내세요.'
          )
          click(`button.item[data-number="${other.key}"]`)
          await until(() => !!root.querySelector(`#item-${other.key.replace(':', '\\:')} .detail`))
          assert.equal(root.querySelector('.detail .note[role="status"]'), null)
          assert.equal(sent('item.answer').length, 0)
        }
      )
    })
  }
}
test('a failed send unlocks the draft and a successful retry marks the row until its version changes', async () => {
  const of = mine({ version: 1 })
  let finish!: (value: { sent: boolean; error?: string; outcome?: 'unknown' }) => void
  await withPanel(
    boardOf([of]),
    {
      'item.show': () => detailOf(of, { version: of.version }),
      'item.answer': () =>
        new Promise((resolve) => {
          finish = resolve
        })
    },
    async ({ root, click, sent, window, post, settle, press }) => {
      click('button.item')
      await until(() => !!root.querySelector('input.own'))
      const input = root.querySelector<HTMLInputElement>('input.own')!
      input.value = 'Later'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
      click('.send-answer')
      await until(() => root.querySelector('.send-answer')?.textContent?.trim() === 'Sending…')
      click('.send-answer')
      assert.equal(sent('item.answer').length, 1)
      assert.equal(sent('item.answer')[0]!.expectedVersion, 1)
      post(boardOf([{ ...of, version: 2 }]))
      await settle()
      assert.equal(root.querySelector('.send-answer')?.textContent?.trim(), 'Sending…')
      click('button.item')
      await until(() => !root.querySelector('.detail'))
      finish({ sent: false, error: 'timeout', outcome: 'unknown' })
      await until(() => !!root.querySelector('.row-note.error'))
      // an answer that may have arrived is not offered again in one gesture from the row
      assert.equal(root.querySelector('.quickbar .send'), null)
      press(window.document.body, 'j')
      await until(() => !!root.querySelector('li.selected'))
      press(rowOf(root, '1'), 'Enter')
      await settle()
      assert.equal(root.querySelector('.undo'), null)
      click('button.item')
      await until(() => root.querySelector('.detail [role="alert"]')?.textContent === t().webhook.uncertain)
      assert.equal(root.querySelector<HTMLInputElement>('input.own')!.value, 'Later')
      assert.equal(sent('item.answer').length, 1)
      assert.equal(root.querySelector('.send-answer')?.textContent?.trim(), t().panel.act.resend)
      click('.send-answer')
      await until(() => sent('item.answer').length === 2)
      finish({ sent: true })
      await until(() => !!root.querySelector('button.item .delivery-state') && !!root.querySelector('.detail .sent'))
      of.version = 3
      post(boardOf([{ ...of }]))
      await until(() => !!root.querySelector('input.own'))
      assert.equal(root.querySelector('.delivery-state'), null)
      assert.equal(root.querySelector<HTMLInputElement>('input.own')!.value, '')
    }
  )
})
test('all locales expose exactly the same translation keys', () => {
  function keys(value: object): string[] {
    return Object.entries(value)
      .flatMap(([k, v]) => (typeof v === 'object' ? keys(v).map((child) => k + '.' + child) : [k]))
      .sort()
  }
  setLanguage('en')
  const expected = keys(t())
  try {
    for (const locale of ['fr', 'ko'] as const) {
      setLanguage(locale)
      assert.deepEqual(keys(t()), expected)
    }
  } finally {
    setLanguage('en')
  }
})

test('language detection uses the primary language subtag', () => {
  for (const locale of ['ko', 'KO-kr', 'ko_KR']) assert.equal(localeLanguage(locale), 'ko')
  for (const locale of ['fr', 'fr-CA', 'FR_CA']) assert.equal(localeLanguage(locale), 'fr')
  for (const locale of ['kok', 'kok-IN', 'frr', 'en-US']) assert.equal(localeLanguage(locale), 'en')
})

test('a newer detail can be answered immediately, and later version updates preserve selection, draft and focus', async () => {
  const of = mine({ version: 1 })
  let finish!: () => void,
    shows = 0
  await withPanel(
    boardOf([of]),
    {
      'item.show': async () => {
        if (++shows > 1)
          await new Promise<void>((resolve) => {
            finish = resolve
          })
        return detailOf(of, { version: shows === 1 ? 2 : 3 })
      },
      'item.answer': () => ({ sent: false, error: 'declined' })
    },
    async ({ root, click, post, window, sent, settle }) => {
      click('button.item')
      await until(() => !!root.querySelector('.reply'))
      click('.reply')
      await until(() => !!root.querySelector('.copy-chat'))
      click('.send-answer')
      await until(() => !!root.querySelector('.detail [role="alert"]'))
      assert.equal(sent('item.answer')[0]!.expectedVersion, 2)
      const input = root.querySelector<HTMLInputElement>('.own')!
      input.focus()
      input.value = 'my draft'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      post(boardOf([{ ...of, version: 3 }]))
      await until(() => shows === 2)
      assert.equal(window.document.activeElement, input)
      assert.equal(input.value, 'my draft')
      assert.equal(root.querySelector<HTMLButtonElement>('.send-answer')!.disabled, false)
      finish()
      await settle()
      assert.equal(window.document.activeElement, input)
      input.value = ''
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => root.querySelector('.reply')?.getAttribute('aria-pressed') === 'true')
      click('.send-answer')
      await until(() => sent('item.answer').length === 2)
      assert.equal(sent('item.answer')[1]!.expectedVersion, 3)
    }
  )
})

test('a remote draft survives unavailable and deselected hosts, then expires after confirmed removal', async () => {
  const of = theirs()
  await withPanel(boardOf([of]), { 'item.show': () => detailOf(of) }, async ({ root, click, window, post, settle }) => {
    click('button.item')
    await until(() => !!root.querySelector('.own'))
    for (const [index, board] of [
      boardOf([], { hosts: [localHost, { ...remoteHost, reachable: false }] }),
      boardOf([], { selectedHosts: ['local'] }),
      boardOf([], { failures: [{ hostId: REMOTE, bot: of.bot, reason: 'offline' }] }),
      boardOf([])
    ].entries()) {
      const input = root.querySelector<HTMLInputElement>('.own')!
      input.value = 'keep this'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await settle()
      post(board)
      await settle()
      post(boardOf([of]))
      await until(() => !!root.querySelector('.own'))
      assert.equal(root.querySelector<HTMLInputElement>('.own')!.value, index === 3 ? '' : 'keep this')
    }
  })
})

test('an error can be retried from the row with Enter, survives a version bump, and a replaced question cancels with feedback', async () => {
  const of = mine({ version: 1 })
  await withPanel(
    boardOf([of]),
    {
      'item.show': () => detailOf(of, { version: 1 }),
      'item.answer': () => ({ sent: false, error: 'try again' })
    },
    async ({ root, click, window, press, post, sent, settle }) => {
      click('button.item')
      await until(() => !!root.querySelector('.reply'))
      click('.reply')
      await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
      click('.send-answer')
      await until(() => !!root.querySelector('.detail .error'))
      click('button.item')
      await until(() => !!root.querySelector('.quickbar .send'))
      press(window.document.body, 'j')
      await until(() => !!root.querySelector('li.selected'))
      press(rowOf(root, '1'), 'Enter')
      await until(() => !!root.querySelector('.undo'))
      post(boardOf([{ ...of, version: 2 }]))
      await settle()
      assert.ok(root.querySelector('.undo'))
      await new Promise((resolve) => setTimeout(resolve, 4050))
      assert.equal(sent('item.answer').length, 2)
      assert.equal(sent('item.answer')[1]!.expectedVersion, 1)
      assert.equal(root.querySelector('.announce')?.textContent, 'try again')
      click('.quickbar .send')
      await until(() => !!root.querySelector('.undo'))
      post(boardOf([{ ...of, questionId: 'next' }]))
      await until(() => root.querySelector('.announce')?.textContent === t().panel.quickCanceled)
      assert.equal(root.querySelector('.undo'), null)
      post(boardOf([of]))
      await settle()
      assert.equal(root.querySelector('.row-note.error, .undo'), null)
      click('button.item')
      await until(() => !!root.querySelector('.reply'))
      assert.equal(root.querySelector('.reply')!.getAttribute('aria-pressed'), 'false')
    }
  )
})

test('plain chat skips clipboard and copy/open outcomes survive a version bump during chat.open', async () => {
  const of = mine({ version: 1 })
  let finish!: (result: { opened: boolean; reason?: string }) => void
  let writes = 0
  await withPanel(
    boardOf([of]),
    {
      'item.show': () => detailOf(of, { version: 1 }),
      'chat.open': () =>
        new Promise((resolve) => {
          finish = resolve
        })
    },
    async ({ root, click, window, sent, post, settle }) => {
      Object.defineProperty(window.navigator, 'clipboard', {
        value: {
          writeText: async () => {
            writes++
            throw new Error('denied')
          }
        }
      })
      window.document.execCommand = () => {
        writes++
        return false
      }
      click('button.item')
      await until(() => !!root.querySelector('.reply'))
      click('.detail .open-chat')
      await until(() => sent('chat.open').length === 1)
      finish({ opened: true })
      await settle()
      assert.equal(writes, 0)
      click('.reply')
      await until(() => !!root.querySelector('.copy-chat'))
      click('.copy-chat')
      await until(() => sent('chat.open').length === 2)
      post(boardOf([{ ...of, version: 2 }]))
      await settle()
      finish({ opened: false, reason: 'chat offline' })
      await until(
        () => root.querySelector('.detail .note.error')?.textContent === t().panel.copyFailed + ' chat offline'
      )
      assert.equal(writes, 2)
    }
  )
})

test('a status change cancels a pending reply and forgets the previous draft', async () => {
  const of = mine()
  await withPanel(boardOf([of]), { 'item.show': () => detailOf(of) }, async ({ root, click, post, settle, sent }) => {
    click('button.item')
    await until(() => !!root.querySelector('.reply'))
    click('.reply')
    await until(() => !!root.querySelector('.copy-chat'))
    click('button.item')
    await until(() => !!root.querySelector('.quickbar .send'))
    click('.quickbar .send')
    await until(() => !!root.querySelector('.undo'))
    post(boardOf([{ ...of, status: 'in_progress' }]))
    await until(() => root.querySelector('.announce')?.textContent === t().panel.quickCanceled)
    post(boardOf([of]))
    await settle()
    assert.equal(root.querySelector('.undo'), null)
    click('button.item')
    await until(() => !!root.querySelector('.reply'))
    assert.equal(root.querySelector('.reply')!.getAttribute('aria-pressed'), 'false')
    assert.equal(sent('item.answer').length, 0)
  })
})

test('a configured remote bot accepts a panel answer and retains its remote host identity', async () => {
  setLanguage('en')
  const row = theirs({ webhookConfigured: true })
  await withPanel(
    boardOf([row]),
    { 'item.show': () => detailOf(row), 'item.answer': () => ({ sent: true }) },
    async ({ root, click, sent }) => {
      assert.match(root.querySelector('.quickbar .send')!.getAttribute('data-tip')!, /Merge now/)
      assert.ok(!root.querySelector('.host-badge')!.getAttribute('title')!.includes('read-only'))
      click('button.item')
      await until(() => !!root.querySelector('.detail .reply'))
      assert.equal(root.querySelector('.read-only, .remote-note'), null)
      assert.equal(root.querySelector('.detail .delivery-only')!.textContent, t().panel.webhookDelivery)
      click('.detail .reply')
      await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
      click('.send-answer')
      await until(() => sent('item.answer').length === 1)
      assert.equal(sent('item.answer')[0]?.hostId, REMOTE)
    }
  )
})

test('both action requests allow 60 seconds for preflight and delivery', async () => {
  const timeouts: number[] = []
  Object.assign(globalThis, {
    orca: {
      plugin: {
        request: async (_name: string, _input: unknown, options: { timeoutMs: number }) => {
          timeouts.push(options.timeoutMs)
          return { sent: true }
        }
      }
    }
  })
  try {
    await requestPanelAction('item.action', { bot: 'CEO', number: 1, action: 'done' })
    await requestPanelAction('item.answer', { number: 1, answers: [] })
    assert.deepEqual(timeouts, [60000, 60000])
  } finally {
    Reflect.deleteProperty(globalThis, 'orca')
  }
})

const previewOf = (of: BotItem, fields: Partial<NonNullable<BotItem['preview']>> = {}) => ({
  version: of.version!,
  questionEventId: of.questionId ?? '',
  description: 'Preview body',
  decisions: [
    {
      question: 'Go ahead?',
      replies: [
        { label: 'Yes', recommended: true },
        { label: 'No', recommended: false }
      ]
    }
  ],
  moreDecisions: 0,
  explanation: null,
  ...fields
})

test('a row preview draws the detail before item.show, which always follows, and sending waits for it', async () => {
  const of = mine({ version: 3 })
  of.preview = previewOf(of)
  let finish!: (detail: ItemDetail) => void
  await withPanel(
    boardOf([of]),
    {
      'item.show': () => new Promise((resolve) => (finish = resolve)),
      'item.answer': () => ({ sent: true })
    },
    async ({ root, click, sent, settle }) => {
      click('button.item')
      await settle()
      // shown from the row: no item.show answered yet
      assert.ok(root.textContent!.includes('Preview body'))
      assert.equal(root.querySelectorAll('.replies.cards .reply').length, 2)
      assert.ok(root.querySelector('.replies.cards li.recommended .tag'))
      assert.equal(sent('item.show').length, 1)
      assert.ok(root.textContent!.includes(t().panel.loadingHistory))
      click('.reply')
      await settle()
      const button = root.querySelector<HTMLButtonElement>('.send-answer')!
      assert.equal(button.disabled, true)
      assert.equal(button.textContent!.trim(), t().panel.checkingDetail)
      button.click()
      await settle()
      assert.equal(sent('item.answer').length, 0)
      finish(detailOf(of, { version: 3, description: 'Authoritative body', history: [] }))
      await until(() => root.textContent!.includes('Authoritative body'))
      assert.ok(root.textContent!.includes(t().panel.historyNone))
      // the reply picked on the preview survives item.show
      assert.equal(root.querySelector('.reply.chosen')?.textContent?.includes('Yes'), true)
      await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
      click('.send-answer')
      await until(() => sent('item.answer').length === 1)
      assert.equal(sent('item.answer')[0]!.expectedVersion, 3)
      assert.equal(sent('item.answer')[0]!.expectedQuestionEventId, 'q1')
    }
  )
})

test('a preview for another version or question is not shown: the detail waits for item.show', async () => {
  for (const stale of [{ version: 2 }, { questionEventId: 'q0' }]) {
    const of = mine({ version: 3 })
    of.preview = previewOf(of, stale)
    let finish!: (detail: ItemDetail) => void
    await withPanel(
      boardOf([of]),
      { 'item.show': () => new Promise((resolve) => (finish = resolve)) },
      async ({ root, click, settle }) => {
        click('button.item')
        await settle()
        assert.ok(!root.textContent!.includes('Preview body'))
        assert.ok(root.querySelector('.detail .skeleton'))
        assert.ok(root.textContent!.includes(t().panel.loadingItem))
        finish(detailOf(of, { version: 3, description: 'Read body' }))
        await until(() => root.textContent!.includes('Read body'))
      }
    )
  }
})

test('a failed item.show keeps the preview, says the history could not be read, and retries on request', async () => {
  const of = mine({ version: 3 })
  of.preview = previewOf(of, { description: 'Short', explanation: null })
  let calls = 0
  await withPanel(
    boardOf([of]),
    {
      'item.show': async () => {
        if (++calls === 1) throw new Error('show offline')
        return detailOf(of, {
          version: 3,
          description: 'Short',
          explanation: 'A comment that explains',
          history: [
            { at: 3, who: 'bot', text: 'Moved to Waiting', kind: 'status' },
            { at: 2, who: 'bot', text: 'Moved to In progress', kind: 'status' },
            { at: 1, who: 'bot', text: 'Item created', kind: 'made' }
          ]
        })
      }
    },
    async ({ root, click, window }) => {
      click('button.item')
      await until(() => root.textContent!.includes(t().panel.historyFailed('show offline')))
      assert.ok(root.textContent!.includes('Short'))
      // the description, short and unexplained, shows open: item.show adding an explanation keeps it so
      assert.equal(root.querySelector('.fold-head')?.getAttribute('aria-expanded'), 'true')
      const input = root.querySelector<HTMLInputElement>('input.own')!
      input.value = 'draft'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      click('.history-state .link')
      await until(() => root.textContent!.includes('A comment that explains'))
      assert.equal(calls, 2)
      assert.equal(root.querySelector('.fold-head')?.getAttribute('aria-expanded'), 'true')
      assert.equal(root.querySelector<HTMLInputElement>('input.own')!.value, 'draft')
      const history = [...root.querySelectorAll('.fold-head')].find((head) => head.textContent!.includes('History'))!
      ;(history as HTMLButtonElement).click()
      await until(() => !!root.querySelector('.run-head'))
      assert.ok(root.querySelector('.run-head')!.textContent!.includes(t().panel.runStatus(2, 'Moved to Waiting')))
      click('.run-head')
      await until(() => !!root.querySelector('.events.nested'))
      assert.equal(root.querySelectorAll('.events.nested li').length, 2)
    }
  )
})

test('actions go through item.action, the row says what is under way, and an unknown outcome is never resent on its own', async () => {
  const of = mine({ version: 3, webhookConfigured: true })
  const outcomes: { sent: boolean; outcome?: 'unknown'; error?: string }[] = [
    { sent: false, outcome: 'unknown', error: 'x' },
    { sent: true }
  ]
  await withPanel(
    boardOf([of]),
    {
      'item.show': () => detailOf(of, { version: 3 }),
      'item.action': () => outcomes.shift()
    },
    async ({ root, click, sent, window, post, settle }) => {
      click('button.item')
      await until(() => !!root.querySelector('.action-bar'))
      click('.act[data-action="done"]')
      await settle()
      click('.act[data-submit="done"]')
      await until(() => sent('item.action').length === 1)
      assert.deepEqual(sent('item.action')[0], {
        hostId: 'local',
        bot: 'CEO',
        number: 1,
        action: 'done',
        expectedVersion: 3
      })
      await until(() => root.textContent!.includes(t().panel.act.unknown))
      assert.ok(root.querySelector('button.item .pending-chip')?.textContent?.includes(t().panel.act.unknown))
      await settle()
      assert.equal(sent('item.action').length, 1)
      click('.act[data-action="cancel"]')
      await settle()
      const reason = root.querySelector<HTMLInputElement>('.action-form input')!
      assert.equal(root.querySelector<HTMLButtonElement>('.act[data-submit="cancel"]')!.disabled, true)
      reason.value = 'not needed'
      reason.dispatchEvent(new window.Event('input', { bubbles: true }))
      await settle()
      assert.equal(root.querySelector('.act[data-submit="cancel"]')!.textContent!.trim(), t().panel.act.resend)
      click('.act[data-submit="cancel"]')
      await until(() => sent('item.action').length === 2)
      assert.equal(sent('item.action')[1]!.reason, 'not needed')
      post(
        boardOf([of], {
          pendingActions: [
            {
              hostId: 'local',
              bot: 'CEO',
              itemNumber: 1,
              actionId: 'act_1',
              action: 'cancel',
              summary: '',
              sentAt: 1,
              baseVersion: 3,
              baseLastEventId: null,
              timedOut: false
            }
          ]
        })
      )
      await until(() => !!root.querySelector('button.item .pending-chip'))
      assert.equal(root.querySelector('button.item .pending-chip')!.textContent, t().panel.act.confirming)
    }
  )
})

test('without the bot’s action webhook the action bar is disabled and says why', async () => {
  const of = mine({ version: 3 })
  await withPanel(boardOf([of]), { 'item.show': () => detailOf(of, { version: 3 }) }, async ({ root, click }) => {
    click('button.item')
    await until(() => !!root.querySelector('.action-bar'))
    assert.ok([...root.querySelectorAll<HTMLButtonElement>('.action-bar .act')].every((button) => button.disabled))
    assert.ok(root.textContent!.includes(t().panel.act.needsWebhook))
  })
})

test('KPI tiles filter by status and load closed items only when the closed tile is pressed', async () => {
  const rows = [mine({ number: 1 }), mine({ number: 2, status: 'waiting', questionId: null, quickReply: null })]
  const now = Date.now()
  await withPanel(
    boardOf(rows, {
      counts: { needsYou: 1, inProgress: 0, waiting: 1, planned: 0, done: 0, canceled: 0, open: 2 }
    }),
    {
      'items.closed': () => ({
        items: [
          {
            hostId: 'local',
            hostName: 'SRP',
            bot: 'CEO',
            number: 9,
            title: 'Closed today',
            status: 'done',
            lastActivityAt: now,
            closedAt: now
          },
          {
            hostId: 'local',
            hostName: 'SRP',
            bot: 'CEO',
            number: 8,
            title: 'Closed before',
            status: 'canceled',
            lastActivityAt: now - 3 * 86_400_000,
            closedAt: now - 3 * 86_400_000
          }
        ],
        total: 2,
        hasMore: false,
        truncated: false
      })
    },
    async ({ root, click, sent }) => {
      assert.deepEqual(
        [...root.querySelectorAll('.kpi .kpi-count')].map((count) => count.textContent),
        ['1', '0', '1', '0', '—']
      )
      assert.equal(sent('items.closed').length, 0)
      click('.kpi[data-kpi="waiting"]')
      await until(() => root.querySelectorAll('button.item[data-number]').length === 1)
      assert.equal(root.querySelector('button.item[data-number]')!.getAttribute('data-number'), '2')
      click('.kpi[data-kpi="waiting"]')
      // back to every status, the waiting group folded again as before the filter
      await until(() => root.querySelectorAll('.group:not(.closed-group) .group-head').length === 2)
      assert.equal(root.querySelectorAll('button.item[data-number]').length, 1)
      click('.kpi[data-kpi="closedToday"]')
      await until(() => !!root.querySelector('.closed-rows'))
      assert.equal(sent('items.closed').length, 1)
      assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '1')
      assert.equal(root.querySelectorAll('.closed-rows > li').length, 1)
      assert.ok(root.querySelector('.closed-rows')!.textContent!.includes('Closed today'))
    }
  )
})

test('search filters as typed after a pause, marks matches, says when nothing matches, and searches closed items on request', async () => {
  const rows = [mine({ number: 1, title: 'Release train' }), mine({ number: 2, title: 'Budget', questionId: 'q2' })]
  await withPanel(
    boardOf(rows),
    {
      'items.closed': (input: { query?: string }) => ({
        items: input.query
          ? [
              {
                hostId: 'local',
                hostName: 'SRP',
                bot: 'CEO',
                number: 7,
                title: 'Old release',
                status: 'done',
                lastActivityAt: 1
              }
            ]
          : [],
        total: 1,
        hasMore: false,
        truncated: false
      })
    },
    async ({ root, window, sent, press }) => {
      press(window.document.body, '/')
      const input = root.querySelector<HTMLInputElement>('.search-input')!
      assert.equal(window.document.activeElement, input)
      input.value = 'RELEASE'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => root.querySelectorAll('button.item[data-number]').length === 1)
      assert.equal(root.querySelector('button.item[data-number] mark')!.textContent, 'Release')
      input.value = 'nothing-like-this'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => !!root.querySelector('.search-empty'))
      assert.ok(root.textContent!.includes(t().panel.searchNone('nothing-like-this')))
      input.value = 'release'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => !!root.querySelector('.search-summary .link'))
      assert.equal(sent('items.closed').length, 0)
      ;(root.querySelector('.search-summary .link') as HTMLButtonElement).click()
      await until(() => !!root.querySelector('.closed-rows'))
      assert.deepEqual(sent('items.closed'), [{ query: 'release', offset: 0, limit: 100 }])
      assert.equal(root.querySelector('.closed-rows mark')!.textContent, 'release')
    }
  )
})

test('fold settings set the groups that start open, and a group the person opens stays open across refreshes', async () => {
  const rows = [
    mine({ number: 1 }),
    mine({ number: 2, status: 'in_progress', questionId: null, quickReply: null }),
    mine({
      number: 3,
      status: 'in_progress',
      questionId: null,
      quickReply: null,
      createdAt: Date.now() - 40 * 86_400_000
    })
  ]
  await withPanel(
    boardOf(rows),
    {},
    async ({ root, post, settle }) => {
      await until(() => !root.querySelector('.rows'))
      const head = (label: string) =>
        [...root.querySelectorAll<HTMLButtonElement>('.group-head')].find((h) => h.textContent!.includes(label))!
      head(t().status.in_progress).click()
      await until(() => !!root.querySelector('.more.older'))
      assert.equal(root.querySelector('.more.older')!.textContent!.trim(), t().panel.olderFold(1))
      assert.equal(root.querySelectorAll('button.item[data-number]').length, 1)
      post(boardOf(rows.map((row) => ({ ...row, version: 2 }))))
      await settle()
      assert.equal(head(t().status.in_progress).getAttribute('aria-expanded'), 'true')
      assert.equal(head(t().status.needs_you).getAttribute('aria-expanded'), 'false')
      assert.equal(root.querySelector('.closed-group .group-head')!.getAttribute('aria-expanded'), 'false')
    },
    { foldGroups: 'none', foldOlderDays: 30, foldClosed: true }
  )
})

test('the running-workers chip updates in place when the count changes', async () => {
  const of = mine({ workers: [{ id: 'w1', title: 'codex: build', state: 'running' }] })
  await withPanel(boardOf([of]), {}, async ({ root, post, settle }) => {
    const chip = root.querySelector('.worker-chip')!
    assert.ok(chip.textContent!.includes(t().panel.workersRunning(1)))
    post(
      boardOf([
        {
          ...of,
          workers: [
            { id: 'w1', title: 'codex: build', state: 'running' },
            { id: 'w2', title: 'claude: review', state: 'working' }
          ]
        }
      ])
    )
    await settle()
    assert.equal(root.querySelector('.worker-chip'), chip)
    assert.ok(chip.textContent!.includes(t().panel.workersRunning(2)))
  })
})

// as Orca reads it: closed at its last activity unless the row says otherwise
const closedRow = (fields: Partial<ClosedItemSummary> = {}): ClosedItemSummary => {
  const at = fields.lastActivityAt ?? Date.now()
  return {
    hostId: 'local',
    hostName: 'SRP',
    bot: 'CEO',
    number: 9,
    title: 'Closed here',
    status: 'done',
    lastActivityAt: at,
    closedAt: at,
    ...fields
  }
}
const closedPage = (items: ClosedItemSummary[], fields: Partial<ClosedPage> = {}): ClosedPage => ({
  items,
  total: items.length,
  hasMore: false,
  truncated: false,
  ...fields
})
const typeSearch = (root: HTMLElement, window: JSDOM['window'], value: string) => {
  const input = root.querySelector<HTMLInputElement>('.search-input')!
  input.value = value
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const key = (window: JSDOM['window'], target: Element, init: KeyboardEventInit & { keyCode?: number }) => {
  target.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

test('closed rows of a host taken off the selection leave the panel, and a page read for the old selection is dropped', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  let calls = 0
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': async () => {
        if (++calls === 2) await held
        return closedPage([
          closedRow({ title: 'Local closed' }),
          closedRow({ hostId: REMOTE, hostName: 'MyHome', title: 'Remote closed' })
        ])
      }
    },
    async ({ root, click, post, settle, sent }) => {
      click('.kpi[data-kpi="closedToday"]')
      await until(() => root.textContent!.includes('Remote closed'))
      assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '2')
      post(boardOf([mine()], { selectedHosts: ['local'] }))
      // forgotten as the board arrives: the first render of the new selection shows none of it
      await new Promise<void>((done) => setImmediate(done))
      assert.ok(!root.textContent!.includes('Remote closed'))
      // what was read for the earlier selection is read anew, never shown for this one
      assert.ok(!root.textContent!.includes('Local closed'))
      assert.ok(root.querySelector('[data-load-closed]'))
      assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '—')
      click('[data-load-closed]')
      await until(() => sent('items.closed').length === 2)
      post(boardOf([mine()]))
      await settle()
      release()
      await settle()
      await settle()
      assert.ok(!root.textContent!.includes('Remote closed'))
      assert.ok(!root.textContent!.includes('Local closed'))
    }
  )
})

test('an open preview gives way once its bot fails to read, and its body is no longer searched', async () => {
  const of = mine({ version: 3 })
  of.preview = previewOf(of)
  await withPanel(
    boardOf([of]),
    { 'item.show': () => new Promise(() => undefined) },
    async ({ root, click, post, window }) => {
      click('button.item')
      await until(() => root.textContent!.includes('Preview body'))
      typeSearch(root, window, 'preview body')
      await until(() => !!root.querySelector('.search-summary'))
      typeSearch(root, window, '')
      await until(() => !root.querySelector('.search-summary'))
      // the same version and question, but the list of its bot could not be read this time
      post(boardOf([of], { failures: [{ hostId: 'local', bot: 'CEO', reason: 'list failed' }] }))
      await until(() => !root.textContent!.includes('Preview body'))
      assert.ok(root.querySelector('.detail .skeleton'))
      typeSearch(root, window, 'preview body')
      await until(() => !!root.querySelector('.search-empty'))
    }
  )
})

test('a closed search keeps its own pages: more asks the same search further, and an empty one leaves the list unread', async () => {
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': (input: { query?: string; offset?: number }) =>
        input.query === 'release'
          ? closedPage([closedRow({ number: 20 + (input.offset ?? 0), title: `Old release ${input.offset ?? 0}` })], {
              total: 2,
              hasMore: !input.offset
            })
          : input.query
            ? closedPage([])
            : closedPage([closedRow({ title: 'Closed today' })])
    },
    async ({ root, window, sent, click }) => {
      typeSearch(root, window, 'Release')
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await until(() => root.textContent!.includes('Old release 0'))
      const more = () =>
        [...root.querySelectorAll<HTMLButtonElement>('.closed-body .more')].find(
          (button) => button.textContent!.trim() === t().panel.closedMore
        )
      await until(() => !!more())
      more()!.click()
      await until(() => root.textContent!.includes('Old release 1'))
      assert.deepEqual(sent('items.closed'), [
        { query: 'release', offset: 0, limit: 100 },
        { query: 'release', offset: 1, limit: 100 }
      ])
      typeSearch(root, window, 'zzz')
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await until(() => sent('items.closed').length === 3)
      typeSearch(root, window, '')
      await until(() => !root.querySelector('.search-empty'))
      // the empty search said nothing of the whole list: the tile reads it
      click('.kpi[data-kpi="closedToday"]')
      await until(() => sent('items.closed').length === 4)
      assert.deepEqual(sent('items.closed')[3], { offset: 0, limit: 100 })
      await until(() => root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent === '1')
    }
  )
})

test('an unknown outcome outlives its row leaving with its host, and only its own button sends it again', async () => {
  const of = mine({ version: 1 })
  const other = mine({ number: 2, version: 1, questionId: 'q2', title: 'Second decision' })
  let finish!: (value: { sent: boolean; outcome?: 'unknown'; error?: string }) => void
  const local = boardOf([of, other])
  const away = boardOf([theirs()], { selectedHosts: [REMOTE] })
  await withPanel(
    local,
    {
      'item.show': (input: { number: number }) => detailOf(input.number === 1 ? of : other, { version: 1 }),
      'item.answer': () => new Promise((resolve) => (finish = resolve))
    },
    async ({ root, click, sent, window, post, settle }) => {
      const answer = async (row: BotItem) => {
        click(`button.item[data-number="${row.key}"]`)
        await until(() => !!root.querySelector('input.own'))
        const input = root.querySelector<HTMLInputElement>('input.own')!
        input.value = 'Later'
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
        await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
        click('.send-answer')
      }
      // recorded while the row is on screen, then its host leaves and comes back
      await answer(of)
      await until(() => sent('item.answer').length === 1)
      finish({ sent: false, outcome: 'unknown', error: 'x' })
      await until(() => !!root.querySelector('.detail [role="alert"]'))
      click(`button.item[data-number="${of.key}"]`)
      await until(() => !root.querySelector('.detail'))
      post(away)
      await until(() => !rowOf(root, of.key))
      post(local)
      await until(() => !!rowOf(root, of.key))
      await settle()
      assert.ok(root.querySelector(`#item-${of.key} .quickbar`))
      assert.equal(root.querySelector(`#item-${of.key} .quickbar .send`), null)
      // an answer under way when its host leaves: its unknown outcome is kept for when it comes back
      await answer(other)
      await until(() => sent('item.answer').length === 2)
      click(`button.item[data-number="${other.key}"]`)
      await until(() => !root.querySelector('.detail'))
      post(away)
      await until(() => !rowOf(root, other.key))
      finish({ sent: false, outcome: 'unknown', error: 'x' })
      await settle()
      post(local)
      await until(() => !!rowOf(root, other.key))
      await settle()
      assert.ok(root.querySelector(`#item-${other.key} .quickbar`))
      assert.equal(root.querySelector(`#item-${other.key} .quickbar .send`), null)
      // Enter in the answer field never sends again: the button that says so does
      click(`button.item[data-number="${other.key}"]`)
      await until(() => root.querySelector('.send-answer')?.textContent?.trim() === t().panel.act.resend)
      const input = root.querySelector<HTMLInputElement>('input.own')!
      assert.equal(input.value, 'Later')
      key(window, input, { key: 'Enter' })
      await settle()
      assert.equal(sent('item.answer').length, 2)
      click('.send-answer')
      await until(() => sent('item.answer').length === 3)
    }
  )
})

test('an Enter that confirms Korean input never sends a comment, an answer, or clears the search', async () => {
  const of = mine({ version: 3, webhookConfigured: true })
  await withPanel(
    boardOf([of]),
    {
      'item.show': () => detailOf(of, { version: 3 }),
      'item.action': () => ({ sent: false, outcome: 'unknown', error: 'x' }),
      'item.answer': () => ({ sent: true })
    },
    async ({ root, click, sent, window, settle }) => {
      click('button.item')
      await until(() => !!root.querySelector('.action-bar') && !!root.querySelector('input.own'))
      const answer = root.querySelector<HTMLInputElement>('.ask-block input.own')!
      answer.value = '나중에'
      answer.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
      key(window, answer, { key: 'Enter', isComposing: true })
      key(window, answer, { key: 'Enter', keyCode: 229 })
      key(window, answer, { key: 'Enter', repeat: true })
      await settle()
      assert.equal(sent('item.answer').length, 0)
      key(window, answer, { key: 'Enter' })
      await until(() => sent('item.answer').length === 1)
      const typeComment = async (text: string) => {
        click('.act[data-action="comment"]')
        await until(() => !!root.querySelector('.action-form input'))
        const comment = root.querySelector<HTMLInputElement>('.action-form input')!
        comment.value = text
        comment.dispatchEvent(new window.Event('input', { bubbles: true }))
        await settle()
        return comment
      }
      const comment = await typeComment('확인했습니다')
      key(window, comment, { key: 'Enter', isComposing: true })
      key(window, comment, { key: 'Enter', keyCode: 229 })
      key(window, comment, { key: 'Enter', repeat: true })
      await settle()
      assert.equal(sent('item.action').length, 0)
      key(window, comment, { key: 'Enter' })
      await until(() => sent('item.action').length === 1)
      assert.equal(sent('item.action')[0]!.text, '확인했습니다')
      // after an outcome nobody confirmed, Enter no longer sends: only the button that says so
      await until(() => root.textContent!.includes(t().panel.act.unknown))
      const again = await typeComment('다시')
      key(window, again, { key: 'Enter' })
      await settle()
      assert.equal(sent('item.action').length, 1)
      click('.act[data-submit="comment"]')
      await until(() => sent('item.action').length === 2)
      typeSearch(root, window, '검색')
      const search = root.querySelector<HTMLInputElement>('.search-input')!
      key(window, search, { key: 'Escape', isComposing: true })
      await settle()
      assert.equal(search.value, '검색')
    }
  )
})

test('a row preview is on screen before item.show is asked for', async () => {
  const of = mine({ version: 3 })
  of.preview = previewOf(of)
  const drawnFirst: boolean[] = []
  let root!: HTMLElement
  await withPanel(
    boardOf([of]),
    {
      'item.show': () => {
        drawnFirst.push(root.textContent!.includes('Preview body'))
        return detailOf(of, { version: 3, description: 'Read body' })
      }
    },
    async (panel) => {
      root = panel.root
      panel.click('button.item')
      await until(() => root.textContent!.includes('Read body'))
      assert.deepEqual(drawnFirst, [true])
    }
  )
})

test('an item another surface asks to show comes out from behind a search, another tile, or its older fold', async () => {
  const rows = [
    mine({ number: 1, title: 'Local decision' }),
    mine({ number: 2, title: 'Budget', questionId: 'q2', status: 'waiting', quickReply: null }),
    mine({ number: 3, title: 'Ancient', questionId: 'q3', createdAt: Date.now() - 40 * 86_400_000 })
  ]
  await withPanel(
    boardOf(rows),
    { 'item.show': (input: { number: number }) => detailOf(rows[input.number - 1]!) },
    async ({ root, window, emit, click }) => {
      await until(() => !!root.querySelector('.more.older'))
      assert.equal(rowOf(root, '3'), null)
      typeSearch(root, window, 'budget')
      await until(() => !rowOf(root, '1'))
      emit('item.focus', { number: 1 })
      await until(() => !!root.querySelector('#item-1 .detail'))
      assert.equal(root.querySelector<HTMLInputElement>('.search-input')!.value, '')
      click('.kpi[data-kpi="waiting"]')
      await until(() => !rowOf(root, '1'))
      emit('item.focus', { number: 1 })
      await until(() => !!rowOf(root, '1'))
      emit('item.focus', { number: 3 })
      await until(() => !!root.querySelector('#item-3 .detail'))
    },
    { foldOlderDays: 30 }
  )
})

test('the workers chip counts every running worker, even those a board cut to fit no longer lists', async () => {
  const of = mine({
    workers: Array.from({ length: 8 }, (_, at) => ({ id: `w${at}`, title: null, state: 'done' })),
    runningWorkerCount: 12
  })
  await withPanel(boardOf([of]), {}, async ({ root }) => {
    assert.ok(root.querySelector('.worker-chip')!.textContent!.includes(t().panel.workersRunning(12)))
  })
})

test('a closed search past the byte budget is not sent, and says why', async () => {
  await withPanel(
    boardOf([mine()]),
    { 'items.closed': () => closedPage([]) },
    async ({ root, window, click, settle, sent }) => {
      typeSearch(root, window, '가'.repeat(200))
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await settle()
      assert.equal(sent('items.closed').length, 0)
      assert.equal(root.querySelector('.search-error')!.textContent, t().panel.searchTooLong(512))
    }
  )
})

test('a body item.show already read is searched, for a row that carried none', async () => {
  const of = mine({ version: 3 })
  await withPanel(
    boardOf([of, mine({ number: 2, questionId: 'q2', title: 'Budget' })]),
    { 'item.show': () => detailOf(of, { version: 3, description: 'The quarterly roadmap' }) },
    async ({ root, click, window }) => {
      typeSearch(root, window, 'roadmap')
      await until(() => !!root.querySelector('.search-empty'))
      typeSearch(root, window, '')
      await until(() => !root.querySelector('.search-empty'))
      click('button.item')
      await until(() => root.textContent!.includes('The quarterly roadmap'))
      typeSearch(root, window, 'roadmap')
      await until(() => root.querySelectorAll('button.item[data-number]').length === 1)
      assert.equal(rowOf(root, '1').getAttribute('data-number'), '1')
    }
  )
})

test('only the search on screen keeps its closed rows: another search, or the same again, asks the server anew', async () => {
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': (input: { query?: string }) =>
        closedPage(input.query === 'release' ? [closedRow({ number: 30, title: 'Release roadmap' })] : [])
    },
    async ({ root, window, click, sent, settle }) => {
      typeSearch(root, window, 'release')
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await until(() => !!root.querySelector('.closed-rows'))
      // another search does not look through the rows the earlier one read
      typeSearch(root, window, 'roadmap')
      await until(() => !!root.querySelector('.search-empty'))
      assert.equal(root.querySelector('.closed-rows'), null)
      // past the byte budget the input says why at once, and nothing is asked or kept for it
      typeSearch(root, window, '가'.repeat(200))
      await until(() => root.querySelector('.search-error')?.textContent === t().panel.searchTooLong(512))
      click('.search-empty .link')
      await settle()
      assert.equal(sent('items.closed').length, 1)
      // back to the first search: its rows and cursor went with it, the server is asked again from the start
      typeSearch(root, window, 'release')
      await until(() => !!root.querySelector('.search-empty .link') && !root.querySelector('.search-error'))
      assert.equal(root.querySelector('.closed-rows'), null)
      assert.equal(sent('items.closed').length, 1)
      click('.search-empty .link')
      await until(() => !!root.querySelector('.closed-rows'))
      assert.deepEqual(sent('items.closed'), [
        { query: 'release', offset: 0, limit: 100 },
        { query: 'release', offset: 0, limit: 100 }
      ])
    }
  )
})

test('a late answer to an earlier search never overwrites the search on screen', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': async (input: { query?: string }) => {
        if (input.query === 'alpha') {
          await held
          return closedPage([closedRow({ number: 5, title: 'alpha task', version: 1 })])
        }
        return closedPage([closedRow({ number: 5, title: 'beta task', version: 2 })])
      }
    },
    async ({ root, window, click, sent, settle }) => {
      typeSearch(root, window, 'alpha')
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await until(() => sent('items.closed').length === 1)
      typeSearch(root, window, 'beta')
      await until(() => !!root.querySelector<HTMLButtonElement>('.search-empty .link:not([disabled])'))
      click('.search-empty .link')
      await until(() => !!root.querySelector('.closed-rows'))
      release()
      await settle()
      await settle()
      assert.equal(root.querySelector('.search-empty'), null)
      assert.equal(root.querySelectorAll('.closed-rows > li').length, 1)
      assert.ok(root.querySelector('.closed-rows')!.textContent!.includes('beta task'))
    }
  )
})

test('a search after ten others of a hundred rows each still shows its one old match', async () => {
  const now = Date.now()
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': (input: { query?: string }) => {
        const at = /^term(\d+)$/.exec(input.query ?? '')
        if (at)
          return closedPage(
            Array.from({ length: 100 }, (_, row) =>
              closedRow({
                number: 1000 + Number(at[1]) * 100 + row,
                title: `term${at[1]} row`,
                lastActivityAt: now - row
              })
            )
          )
        return closedPage(
          input.query === 'needle' ? [closedRow({ number: 7, title: 'needle only', lastActivityAt: 1 })] : []
        )
      }
    },
    async ({ root, window, click }) => {
      for (let at = 0; at < 10; at++) {
        typeSearch(root, window, `term${at}`)
        await until(() => !!root.querySelector('.search-empty .link'))
        click('.search-empty .link')
        await until(() => root.querySelectorAll('.closed-rows > li').length === 100)
      }
      typeSearch(root, window, 'needle')
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await until(() => !!root.querySelector('.closed-rows'))
      assert.equal(root.querySelectorAll('.closed-rows > li').length, 1)
      assert.ok(root.querySelector('.closed-rows')!.textContent!.includes('needle only'))
    }
  )
})

test('a closed-today page held while its row reopens, then a cut board leaves it out, does not show it closed', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const reopened = mine({ number: 5, title: 'Reopened task', questionId: 'q5' })
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': async () => {
        // listed by the server before the item reopened
        await held
        return closedPage([closedRow({ number: 5, title: 'Reopened task' })])
      }
    },
    async ({ root, click, post, sent, settle }) => {
      click('.kpi[data-kpi="closedToday"]')
      await until(() => sent('items.closed').length === 1)
      post(boardOf([mine(), reopened]))
      await settle()
      post(boardOf([mine()], { truncated: true }))
      await settle()
      release()
      await until(() => !root.querySelector('.closed-body [role="status"]'))
      await settle()
      assert.ok(!root.querySelector('.closed-group')!.textContent!.includes('Reopened task'))
      assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '0')
      assert.equal(sent('items.closed').length, 1)
    }
  )
})

test('a board cut to fit that drops a long question id keeps an unknown outcome from being sent again in one gesture', async () => {
  const of = mine({ version: 1, questionId: 'q'.repeat(1025) })
  const other = mine({ number: 2, version: 1, questionId: 'q2', title: 'Second decision' })
  const local = boardOf([of, other])
  const cut = bridgeBoard(local, measureBridgePayload(local).bytes - 500)
  assert.equal(cut.truncated, true)
  assert.equal(cut.items.find((row) => row.number === 1)?.questionId, null)
  assert.equal(cut.items.length, 2)
  await withPanel(
    local,
    {
      'item.show': (input: { number: number }) => detailOf(input.number === 1 ? of : other, { version: 1 }),
      'item.answer': () => ({ sent: false, outcome: 'unknown', error: 'x' })
    },
    async ({ root, click, window, post, settle }) => {
      click(`button.item[data-number="${of.key}"]`)
      await until(() => !!root.querySelector('input.own'))
      const input = root.querySelector<HTMLInputElement>('input.own')!
      input.value = 'Later'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
      click('.send-answer')
      await until(() => !!root.querySelector('.detail [role="alert"]'))
      click(`button.item[data-number="${of.key}"]`)
      await until(() => !root.querySelector('.detail'))
      // the row is still there, its question id left out to fit: no evidence its question changed
      post(cut)
      await settle()
      assert.ok(root.querySelector(`#item-${of.key} .quickbar`))
      assert.equal(root.querySelector(`#item-${of.key} .quickbar .send`), null)
      post(local)
      await settle()
      assert.equal(root.querySelector(`#item-${of.key} .quickbar .send`), null)
      // a whole board that lacks the row still says it is gone
      post(boardOf([other]))
      await until(() => !rowOf(root, of.key))
      await settle()
      post(local)
      await until(() => !!root.querySelector(`#item-${of.key} .quickbar .send`))
    }
  )
})

test('a one-gesture answer waiting to leave is called off once a cut board drops its question id, never sent unseen', async () => {
  const of = mine({ version: 1, questionId: 'q'.repeat(1025) })
  const other = mine({ number: 2, version: 1, questionId: 'q2', title: 'Second decision' })
  const local = boardOf([of, other])
  const cut = bridgeBoard(local, measureBridgePayload(local).bytes - 500)
  assert.equal(cut.items.find((row) => row.number === 1)?.questionId, null)
  await withPanel(local, { 'item.answer': () => ({ sent: true }) }, async ({ root, click, post, settle, sent }) => {
    click(`#item-${of.key} .quickbar .send`)
    await until(() => !!root.querySelector(`#item-${of.key} .quickbar .undo`))
    post(cut)
    await settle()
    // no Undo left to press: the answer goes no further, and the panel says so
    assert.equal(root.querySelector(`#item-${of.key} .quickbar .undo`), null)
    assert.equal(root.querySelector('.announce')!.textContent, t().panel.quickCanceled)
    await new Promise((resolve) => setTimeout(resolve, 4_300))
    await settle()
    assert.equal(sent('item.answer').length, 0)
  })
})

test('of a search and the whole list, the later read of a closed row is the one shown', async () => {
  let searched = closedRow({ number: 5, title: 'alpha old', version: 1 })
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': (input: { query?: string }) =>
        closedPage([input.query ? searched : closedRow({ number: 5, title: 'alpha new', version: 2 })])
    },
    async ({ root, window, click, sent }) => {
      const shown = () => root.querySelector('.closed-rows')?.textContent ?? ''
      typeSearch(root, window, 'alpha')
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await until(() => shown().includes('alpha old'))
      // the tile reads the whole list after the search: its row stands, not the search's earlier one
      click('.kpi[data-kpi="closedToday"]')
      await until(() => sent('items.closed').length === 2 && !root.querySelector('.closed-body [role="status"]'))
      await until(() => shown().includes('alpha new'))
      assert.ok(!shown().includes('alpha old'))
      // and the search read after it stands in turn
      searched = closedRow({ number: 5, title: 'alpha newest', version: 3 })
      click('.search-summary .link')
      await until(() => shown().includes('alpha newest'))
      assert.equal(root.querySelectorAll('.closed-rows > li').length, 1)
    }
  )
})

test('the closed-today tile and the list it opens say alike whether the count is whole', async () => {
  const now = Date.now()
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': () =>
        closedPage(
          [
            closedRow({ number: 9, title: 'Closed today', lastActivityAt: now, closedAt: now }),
            closedRow({ number: 8, title: 'Closed before', lastActivityAt: now - 2 * 86_400_000 })
          ],
          { total: 5, hasMore: true }
        )
    },
    async ({ root, click }) => {
      click('.kpi[data-kpi="closedToday"]')
      await until(() => !!root.querySelector('.closed-rows'))
      // a row from before today was read: today's are all there, though the list goes on
      assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '1')
      assert.equal(root.querySelector('.closed-group .group-count')!.textContent, '1')
    }
  )
})

test('under a search, the closed-today list says it is whole by how far that search itself was read', async () => {
  const now = Date.now()
  const yesterday = now - 2 * 86_400_000
  let searched = closedPage([])
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': (input: { query?: string }) =>
        input.query
          ? searched
          : closedPage([
              closedRow({ number: 9, title: 'release today', lastActivityAt: now, closedAt: now }),
              closedRow({ number: 8, title: 'release old', lastActivityAt: yesterday, closedAt: yesterday })
            ])
    },
    async ({ root, window, click, sent, settle }) => {
      const header = () => root.querySelector('.closed-group .group-count')!.textContent
      const search = async (typed: string, link: string, asked: number) => {
        typeSearch(root, window, typed)
        await new Promise((resolve) => setTimeout(resolve, 250))
        await until(() => !!root.querySelector(link))
        click(link)
        await until(() => sent('items.closed').length === asked && !root.querySelector('.link[disabled]'))
        await settle()
      }
      click('.kpi[data-kpi="closedToday"]')
      await until(() => !!root.querySelector('.closed-rows'))
      assert.equal(header(), '1')
      // the search read only today's first page: a row of yesterday the whole list read does not make it whole
      searched = closedPage([closedRow({ number: 9, title: 'release today', lastActivityAt: now, closedAt: now })], {
        total: 5,
        hasMore: true
      })
      await search('release', '.search-summary .link', 2)
      assert.equal(header(), '1+')
      // the search read up to yesterday, through a row it found that the screen does not mark: it is whole
      searched = closedPage(
        [
          closedRow({ number: 9, title: 'release notes today', lastActivityAt: now, closedAt: now }),
          closedRow({ number: 7, title: 'Release', closeNote: 'notes shipped', lastActivityAt: yesterday })
        ],
        { total: 5, hasMore: true }
      )
      await search('release notes', '.search-empty .link', 3)
      await until(() => root.textContent!.includes('release notes today'))
      assert.equal(header(), '1')
    }
  )
})

for (const language of ['ko', 'en', 'fr'] as const)
  test(`closed today lists what closed today, then what has no closing time, marked as such (${language})`, async () => {
    setLanguage(language)
    const now = Date.now()
    await withPanel(
      boardOf([mine()]),
      {
        'items.closed': () =>
          closedPage([
            closedRow({ number: 9, title: 'Closed today', lastActivityAt: now, closedAt: now }),
            closedRow({ number: 8, title: 'No closing time', lastActivityAt: now + 1000, closedAt: undefined }),
            closedRow({ number: 7, title: 'Closed before', lastActivityAt: now, closedAt: now - 3 * 86_400_000 }),
            closedRow({ number: 6, title: 'Old unknown', lastActivityAt: now - 3 * 86_400_000, closedAt: undefined })
          ])
      },
      async ({ root, click }) => {
        click('.kpi[data-kpi="closedToday"]')
        await until(() => !!root.querySelector('.closed-rows'))
        assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '1+')
        assert.equal(root.querySelector('.closed-group .group-count')!.textContent, '1+')
        const rows = [...root.querySelectorAll('.closed-rows > li')]
        assert.deepEqual(
          rows.map((row) => row.querySelector('.number')!.textContent),
          ['9', '8']
        )
        assert.equal(rows[0]!.querySelector('.closed-unsure'), null)
        assert.equal(rows[1]!.querySelector('.closed-unsure')!.textContent, t().panel.closedAtUnknown)
      }
    )
  })

for (const language of ['ko', 'en', 'fr'] as const)
  test(`a #number search finds that item among open and closed items alike (${language})`, async () => {
    setLanguage(language)
    const closedOf = (number: number, title: string) => ({
      ...mine({ number, title, hostId: REMOTE, hostName: 'MyHome', questionId: null, quickReply: null }),
      status: 'done' as const,
      lastActivityAt: 10 + number,
      closedAt: 10 + number
    })
    const catalog = closedCatalog(
      async (host) => ({
        items: host.id === REMOTE ? [closedOf(1, 'Shipped'), closedOf(28, 'Archived'), closedOf(12, 'Retired')] : [],
        cut: false
      }),
      async () => ['CEO']
    )
    const hosts = [
      { id: 'local', name: 'SRP' },
      { id: REMOTE, name: 'MyHome' }
    ]
    await withPanel(
      boardOf([
        mine({ title: 'Local decision' }),
        mine({ number: 28, title: 'Budget', questionId: 'q28' }),
        mine({ number: 10, title: 'Roadmap', questionId: 'q10' })
      ]),
      {
        'items.closed': (input: unknown) =>
          catalog.page(closedQuery(input), hosts, Promise.resolve(new Set()), false, new AbortController().signal)
      },
      async ({ root, window, click, sent }) => {
        const open = () =>
          [...root.querySelectorAll('button.item[data-number]')].map((row) => row.getAttribute('data-number'))
        const closed = () =>
          [...root.querySelectorAll('.closed-rows .number')].map((number) => Number(number.textContent))
        const search = async (typed: string, numbers: number[], asked: number) => {
          typeSearch(root, window, typed)
          // the search applies after its pause: the button then searches what was typed
          await new Promise((resolve) => setTimeout(resolve, 250))
          await until(
            () => JSON.stringify(open().sort()) === JSON.stringify(numbers.map((n) => mine({ number: n }).key).sort())
          )
          assert.equal(root.querySelector('.search-error'), null)
          click(numbers.length ? '.search-summary .link' : '.search-empty .link')
          await until(() => sent('items.closed').length === asked && !root.querySelector('.link[disabled]'))
        }
        await search('#1', [1], 1)
        await until(() => closed().length === 1)
        assert.deepEqual(closed(), [1])
        assert.equal(root.querySelector('button.item[data-number] .number mark')!.textContent, '1')
        assert.equal(root.querySelector('.closed-rows .number mark')!.textContent, '1')
        await search('  # 28 ', [28], 2)
        await until(() => closed().length === 1)
        assert.deepEqual(closed(), [28])
        assert.equal(sent('items.closed')[1]!.query, '# 28')
        await search('#28', [28], 3)
        await until(() => closed().length === 1)
        assert.deepEqual(closed(), [28])
        // nothing numbered, nothing found, and nothing breaks
        for (const [typed, asked] of [
          ['#', 4],
          ['#abc', 5]
        ] as const) {
          await search(typed, [], asked)
          assert.ok(root.querySelector('.search-empty')!.textContent!.includes(t().panel.searchNone(typed)))
          assert.equal(root.querySelector('.closed-rows'), null)
          assert.equal(root.querySelector('[role="alert"]'), null)
        }
        // a bare number still searches the text, as before
        await search('1', [1, 10], 6)
        await until(() => closed().length === 2)
        assert.deepEqual(
          closed().sort((a, b) => a - b),
          [1, 12]
        )
      }
    )
  })

for (const via of ['search', 'list'] as const)
  test(`a closed row reopened while the next page of the ${via} is under way leaves no row unread`, async () => {
    // the server's list, one row a page: the row the board shows open again leaves it
    let list = [9, 10, 11]
    let gate: Promise<void> | null = null
    let early = false
    const pageAt = (offset: number) =>
      closedPage(
        list.slice(offset, offset + 1).map((number) => closedRow({ number, title: `Old release ${number}` })),
        { total: list.length, hasMore: offset + 1 < list.length }
      )
    const reopened = mine({ number: 9, title: 'Reopened', questionId: 'q9' })
    await withPanel(
      boardOf([mine()]),
      {
        'items.closed': async (input: { offset?: number }) => {
          // read before the row reopened, or after: both must land right
          const before = early ? pageAt(input.offset ?? 0) : null
          if (gate) await gate
          return before ?? pageAt(input.offset ?? 0)
        }
      },
      async ({ root, window, click, sent, post, settle }) => {
        const more = () =>
          [...root.querySelectorAll<HTMLButtonElement>('.closed-body .more')].find(
            (button) => button.textContent!.trim() === t().panel.closedMore
          )
        const offsets = () => sent('items.closed').map((input) => input.offset)
        if (via === 'search') {
          typeSearch(root, window, 'old release')
          await until(() => !!root.querySelector('.search-empty .link'))
          click('.search-empty .link')
        } else {
          click('.closed-group .group-head')
          await until(() => !!root.querySelector('[data-load-closed]'))
          click('[data-load-closed]')
        }
        await until(() => root.textContent!.includes('Old release 9') && !!more())
        let release!: () => void
        gate = new Promise((resolve) => (release = resolve))
        more()!.click()
        await until(() => sent('items.closed').length === 2)
        list = [10, 11]
        post(boardOf([mine(), reopened]))
        await settle()
        gate = null
        release()
        await until(() => root.textContent!.includes('Old release 10') && !!more())
        more()!.click()
        await until(() => root.textContent!.includes('Old release 11'))
        assert.ok(!root.querySelector('.closed-rows')!.textContent!.includes('Old release 9'))
        assert.deepEqual(offsets(), [0, 1, 0, 1])
        // a first page the server listed before the row reopened, landing after the board says so
        if (via === 'list') {
          list = [9, 10, 11]
          post(boardOf([mine()]))
          await settle()
          early = true
          gate = new Promise((resolve) => (release = resolve))
          click('.icon-button[aria-busy]')
          await until(() => offsets().length === 5)
          list = [10, 11]
          post(boardOf([mine(), reopened]))
          await settle()
          early = false
          gate = null
          release()
          await until(() => !!more() && !root.querySelector('.closed-body [role="status"]'))
          more()!.click()
          await until(() => root.textContent!.includes('Old release 10'))
          assert.equal(offsets()[5], 0)
        }
      }
    )
  })

test('a board cut to fit the bridge never clears an unknown outcome: only a whole board that lacks the row does', async () => {
  const of = mine({ version: 1 })
  const other = mine({ number: 2, version: 1, questionId: 'q2', title: 'Second decision' })
  const local = boardOf([of, other])
  await withPanel(
    local,
    {
      'item.show': (input: { number: number }) => detailOf(input.number === 1 ? of : other, { version: 1 }),
      'item.answer': () => ({ sent: false, outcome: 'unknown', error: 'x' })
    },
    async ({ root, click, window, post, settle }) => {
      click(`button.item[data-number="${of.key}"]`)
      await until(() => !!root.querySelector('input.own'))
      const input = root.querySelector<HTMLInputElement>('input.own')!
      input.value = 'Later'
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await until(() => !root.querySelector<HTMLButtonElement>('.send-answer')!.disabled)
      click('.send-answer')
      await until(() => !!root.querySelector('.detail [role="alert"]'))
      click(`button.item[data-number="${of.key}"]`)
      await until(() => !root.querySelector('.detail'))
      // the same selection and hosts, every host read, but the board was cut and this row left out
      post(boardOf([other], { truncated: true }))
      await until(() => !rowOf(root, of.key))
      await settle()
      post(local)
      await until(() => !!rowOf(root, of.key))
      await settle()
      assert.ok(root.querySelector(`#item-${of.key} .quickbar`))
      assert.equal(root.querySelector(`#item-${of.key} .quickbar .send`), null)
      // a whole board without the row says it is gone
      post(boardOf([other]))
      await until(() => !rowOf(root, of.key))
      await settle()
      post(local)
      await until(() => !!root.querySelector(`#item-${of.key} .quickbar .send`))
    }
  )
})

test('two boards in one turn that leave and pick a host again still drop a page read before them', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': async () => {
        await held
        return closedPage([closedRow({ hostId: REMOTE, hostName: 'MyHome', title: 'Remote closed' })])
      }
    },
    async ({ root, click, post, settle, sent }) => {
      click('.kpi[data-kpi="closedToday"]')
      await until(() => sent('items.closed').length === 1)
      post(boardOf([mine()], { selectedHosts: ['local'] }))
      post(boardOf([mine()]))
      await settle()
      release()
      await settle()
      await settle()
      assert.ok(!root.textContent!.includes('Remote closed'))
      assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '—')
    }
  )
})

test('a body read for an earlier version is not searched once the row moved on', async () => {
  const of = mine({ version: 3 })
  await withPanel(
    boardOf([of]),
    { 'item.show': () => detailOf(of, { version: 3, description: 'The obsolete roadmap' }) },
    async ({ root, click, window, post, settle }) => {
      click('button.item')
      await until(() => root.textContent!.includes('The obsolete roadmap'))
      click('button.item')
      await until(() => !root.querySelector('.detail'))
      typeSearch(root, window, 'obsolete')
      await until(() => !!root.querySelector('.search-summary'))
      typeSearch(root, window, '')
      await until(() => !root.querySelector('.search-summary'))
      // the same question, a later version, folded: not read again until opened
      post(boardOf([{ ...of, version: 4 }]))
      await settle()
      typeSearch(root, window, 'obsolete')
      await until(() => !!root.querySelector('.search-empty'))
    }
  )
})

test('a late answer to an earlier search leaves the byte-budget error of the current one on screen', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await withPanel(
    boardOf([mine()]),
    {
      'items.closed': async () => {
        await held
        return closedPage([])
      }
    },
    async ({ root, window, click, settle, sent }) => {
      typeSearch(root, window, 'abc')
      await until(() => !!root.querySelector('.search-empty .link'))
      click('.search-empty .link')
      await until(() => sent('items.closed').length === 1)
      typeSearch(root, window, '가'.repeat(200))
      await until(() => !!root.querySelector<HTMLButtonElement>('.search-empty .link:not([disabled])'))
      click('.search-empty .link')
      await until(() => !!root.querySelector('.search-error'))
      release()
      await settle()
      await settle()
      assert.equal(root.querySelector('.search-error')?.textContent, t().panel.searchTooLong(512))
      assert.equal(sent('items.closed').length, 1)
    }
  )
})

test('a closed page that carries a host outside the selection shows only the selected hosts', async () => {
  await withPanel(
    boardOf([mine()], { selectedHosts: ['local'] }),
    {
      'items.closed': () =>
        closedPage([
          closedRow({ title: 'Local closed' }),
          closedRow({ hostId: REMOTE, hostName: 'MyHome', title: 'Remote closed' })
        ])
    },
    async ({ root, click, window }) => {
      click('.kpi[data-kpi="closedToday"]')
      await until(() => root.textContent!.includes('Local closed'))
      assert.ok(!root.textContent!.includes('Remote closed'))
      assert.equal(root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent, '1')
      typeSearch(root, window, 'closed')
      await until(() => !!root.querySelector('.search-summary'))
      assert.ok(!root.textContent!.includes('Remote closed'))
    }
  )
})

test('a closed search asked again and answered whole drops the rows it no longer finds, but not on a partial answer', async () => {
  const reopened = closedRow({ number: 30, title: 'Release roadmap' })
  let searched = closedPage([reopened])
  await withPanel(
    boardOf([mine()]),
    { 'items.closed': (input: { query?: string }) => (input.query ? searched : closedPage([reopened])) },
    async ({ root, window, click, sent, settle }) => {
      const count = () => root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent
      const asked = async (times: number) => {
        await until(() => sent('items.closed').length === times)
        await settle()
        await until(() => !root.querySelector('.search-summary .link[disabled]'))
      }
      click('.kpi[data-kpi="closedToday"]')
      await until(() => count() === '1')
      click('.kpi[data-kpi="closedToday"]')
      typeSearch(root, window, 'release')
      await until(() => !!root.querySelector('.search-summary .link'))
      click('.search-summary .link')
      await asked(2)
      // reopened on a board cut to fit, so the board never says so: the server no longer lists it
      searched = closedPage([], { truncated: true })
      click('.search-summary .link')
      await asked(3)
      assert.ok(root.querySelector('.closed-rows')!.textContent!.includes('Release roadmap'))
      searched = closedPage([])
      click('.search-summary .link')
      await until(() => !!root.querySelector('.search-empty'))
      assert.equal(sent('items.closed').length, 4)
      assert.ok(!root.textContent!.includes('Release roadmap'))
      assert.equal(count(), '0')
    }
  )
})

test('an open row a whole board drops reads the loaded closed list again, but a cut or failed board does not', async () => {
  const two = mine({ number: 2, title: 'Second decision', questionId: 'q2' })
  let closedList: ClosedItemSummary[] = []
  await withPanel(
    boardOf([mine(), two]),
    { 'items.closed': () => closedPage(closedList) },
    async ({ root, click, post, settle, sent }) => {
      const count = () => root.querySelector('.kpi[data-kpi="closedToday"] .kpi-count')!.textContent
      click('.kpi[data-kpi="closedToday"]')
      await until(() => sent('items.closed').length === 1 && count() === '0')
      click('.kpi[data-kpi="closedToday"]')
      closedList = [closedRow({ number: 2, title: 'Second decision done' })]
      post(boardOf([mine()], { truncated: true }))
      await settle()
      post(boardOf([mine(), two]))
      await settle()
      post(boardOf([mine()], { failures: [{ hostId: 'local', bot: 'CEO', reason: 'timed out' }] }))
      await settle()
      post(boardOf([mine(), two]))
      await settle()
      assert.equal(sent('items.closed').length, 1)
      assert.equal(count(), '0')
      // done or canceled: a whole board no longer holds it, and the closed list is read again
      post(boardOf([mine()]))
      await until(() => count() === '1')
      assert.equal(sent('items.closed').length, 2)
      click('.kpi[data-kpi="closedToday"]')
      await until(() => !!root.querySelector('.closed-rows'))
      assert.ok(root.querySelector('.closed-rows')!.textContent!.includes('Second decision done'))
    }
  )
})

// the action webhook card, through the panel as the person uses it and the worker's RPC as it answers
type Hook = NonNullable<Board['webhooks']>[number]
const hookOf = (fields: Partial<Hook> & Pick<Hook, 'hostId' | 'bot'>): Hook => ({
  configured: false,
  preview: null,
  secretError: false,
  isRemote: fields.hostId !== 'local',
  ...fields
})
const setupOf = (bot: string, isRemote = false) => ({
  isRemote,
  setupCommand: `orca automations create --bot='${bot}' --runs-in chat`,
  setupCommandPwsh: `orca automations create --bot='${bot}' --pwsh`,
  supportedShells: ['bash', 'zsh', 'PowerShell 7 (pwsh)'],
  shellHint: t().shellHint
})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (failure: Error) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}
const typeInto = (window: JSDOM['window'], input: HTMLInputElement, value: string) => {
  input.value = value
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const hookTarget = (root: HTMLElement, hostId: string, bot: string) =>
  root.querySelector<HTMLButtonElement>(`.hook-target[data-host="${hostId}"][data-bot="${bot}"]`)!
const hookUrl = (root: HTMLElement) => root.querySelector<HTMLInputElement>('.hook-card input.hook-url')

test('the header toggle opens the webhook card lazily, shows each bot’s state apart, and stays open across boards', async () => {
  setLanguage('en')
  const webhooks = [
    hookOf({ hostId: REMOTE, bot: 'CEO', configured: true, preview: 'https://hooks.example/…' }),
    hookOf({ hostId: 'local', bot: 'Ops', configured: true, preview: 'https://ops.example/…', secretError: true }),
    hookOf({ hostId: 'local', bot: 'CEO' })
  ]
  const board = boardOf([mine(), theirs({ webhookConfigured: true })], {
    hosts: [{ ...localHost, readBots: ['CEO', 'Ops'] }, remoteHost],
    webhooks
  })
  await withPanel(
    board,
    { 'webhook.setupCommand': ({ hostId, bot }: Hook) => setupOf(bot, hostId !== 'local') },
    async ({ root, click, post, settle, sent }) => {
      const toggle = root.querySelector<HTMLButtonElement>('.hook-toggle')!
      assert.equal(root.querySelector('.hook-card'), null)
      assert.equal(toggle.getAttribute('aria-expanded'), 'false')
      assert.equal(toggle.title, 'Action webhooks: 1 of 3 connected, 1 unreadable')
      assert.equal(toggle.querySelector('.hook-flag.danger')!.textContent, '!')
      await settle()
      assert.deepEqual(sent('webhook.setupCommand'), [])

      click('.hook-toggle')
      await until(() => !!root.querySelector('.hook-card pre.hook-command'))
      assert.equal(toggle.getAttribute('aria-expanded'), 'true')
      // this computer's bots first; the one that still needs setting up is picked
      assert.deepEqual(
        [...root.querySelectorAll<HTMLElement>('.hook-target')].map((button) => button.getAttribute('aria-label')),
        ['CEO · SRP, Not set up', 'Ops, Unreadable', 'CEO · MyHome, Connected']
      )
      assert.equal(hookTarget(root, 'local', 'CEO').getAttribute('aria-pressed'), 'true')
      // two bots named CEO each say their host; Ops, alone of its name on this computer, does not
      assert.equal(hookTarget(root, 'local', 'CEO').querySelector('.host-badge')!.textContent, 'SRP')
      assert.equal(hookTarget(root, REMOTE, 'CEO').querySelector('.host-badge')!.textContent, 'MyHome')
      assert.equal(hookTarget(root, 'local', 'Ops').querySelector('.host-badge'), null)
      assert.deepEqual(sent('webhook.setupCommand'), [{ hostId: 'local', bot: 'CEO' }])
      assert.equal(root.querySelector('.hook-remote'), null)
      assert.equal(root.querySelector('.hook-preview'), null)
      assert.equal(root.querySelector('.hook-step-title')!.textContent, t().panel.hook.step1)

      click(`.hook-target[data-host="${REMOTE}"][data-bot="CEO"]`)
      await until(() => !!root.querySelector('.hook-remote'))
      assert.equal(root.querySelector('.hook-preview')!.textContent, 'Sends to https://hooks.example/…')
      assert.equal(root.querySelector('.hook-remote')!.textContent, t().panel.hook.remote('MyHome'))
      assert.equal(root.querySelector('.hook-save')!.textContent!.trim(), 'Replace')
      assert.ok(root.textContent!.includes(t().panel.hook.step2Replace))

      click('.hook-target[data-host="local"][data-bot="Ops"]')
      await until(() => !!root.querySelector('.hook-secret'))
      assert.equal(root.querySelector('.hook-secret')!.textContent, t().panel.hook.secretError)
      assert.equal(root.querySelector('.hook-state .hook-chip')!.getAttribute('data-status'), 'secretError')
      await until(() => !!root.querySelector('pre.hook-command'))

      // a board that comes on its own neither folds the card nor moves it to another bot
      post({ ...board, loadedAt: 2 })
      await settle()
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(hookTarget(root, 'local', 'Ops').getAttribute('aria-pressed'), 'true')
      assert.equal(sent('webhook.setupCommand').length, 3)

      click('.hook-toggle')
      await until(() => !root.querySelector('.hook-card'))
      await settle()
      assert.equal(sent('webhook.setupCommand').length, 3)
    }
  )
})

test('an item without a webhook opens the card on its own bot; saving clears the URL, folds the card and enables its actions', async () => {
  setLanguage('en')
  const of = theirs({ version: 3 })
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' }), hookOf({ hostId: REMOTE, bot: 'CEO' })]
  const saving = deferred<Board>()
  const secret = 'https://hooks.example/private-bearer-path'
  await withPanel(
    boardOf([of], { webhooks }),
    {
      'item.show': () => detailOf(of, { version: 3 }),
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot, true),
      'webhook.save': () => saving.promise
    },
    async ({ root, window, click, sent, settle }) => {
      click('button.item')
      await until(() => !!root.querySelector('.action-bar'))
      assert.ok([...root.querySelectorAll<HTMLButtonElement>('.action-bar .act')].every((button) => button.disabled))
      assert.equal(root.querySelector('.hook-open')!.textContent, t().panel.hook.setUp)
      click('.hook-open')
      await until(() => !!root.querySelector('.hook-card pre.hook-command'))
      // the card opens on the item's own bot, not on the first bot it lists
      assert.equal(hookTarget(root, REMOTE, 'CEO').getAttribute('aria-pressed'), 'true')
      assert.equal(hookTarget(root, 'local', 'CEO').getAttribute('aria-pressed'), 'false')
      assert.deepEqual(sent('webhook.setupCommand'), [{ hostId: REMOTE, bot: 'CEO' }])
      assert.equal(root.querySelector('.hook-remote')!.textContent, t().panel.hook.remote('MyHome'))

      const input = hookUrl(root)!
      assert.equal(input.type, 'password')
      assert.equal(input.getAttribute('autocomplete'), 'off')
      assert.equal(input.getAttribute('spellcheck'), 'false')
      const save = root.querySelector<HTMLButtonElement>('.hook-save')!
      assert.equal(save.disabled, true)
      typeInto(window, input, `  ${secret} `)
      await until(() => !save.disabled)
      // a double press and Enter, all before the button shows it is busy: one request leaves
      save.click()
      save.click()
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await until(() => root.querySelector('.hook-save')?.textContent?.trim() === t().panel.hook.saving)
      assert.equal(root.querySelector<HTMLButtonElement>('.hook-save')!.disabled, true)
      root.querySelector<HTMLButtonElement>('.hook-save')!.click()
      await settle()
      assert.deepEqual(sent('webhook.save'), [{ hostId: REMOTE, bot: 'CEO', url: secret }])

      saving.resolve(
        boardOf([{ ...of, webhookConfigured: true }], {
          webhooks: [webhooks[0]!, { ...webhooks[1]!, configured: true, preview: 'https://hooks.example/…' }]
        })
      )
      await until(() => !root.querySelector('.hook-card'))
      assert.equal(root.querySelector('.announce')!.textContent, t().panel.hook.saved('CEO · MyHome'))
      // the returned board turns the item's action bar on at once
      await until(() => !!root.querySelector('.action-bar .act:not([disabled])'))
      assert.ok([...root.querySelectorAll<HTMLButtonElement>('.action-bar .act')].every((button) => !button.disabled))
      assert.equal(root.querySelector('.hook-open'), null)
      assert.equal(root.querySelector('.hook-toggle .hook-flag')!.textContent, '1')
      assert.ok(!window.document.documentElement.outerHTML.includes('private-bearer-path'))

      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      assert.equal(hookUrl(root)!.value, '')
      assert.equal(sent('webhook.save').length, 1)
    }
  )
})

test('a late command for an earlier bot is dropped, the shell switches, and copying falls back or says it failed', async () => {
  setLanguage('ko')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' }), hookOf({ hostId: 'local', bot: 'Ops' })]
  const commands: Record<string, ReturnType<typeof deferred<ReturnType<typeof setupOf>>>> = {
    CEO: deferred(),
    Ops: deferred()
  }
  await withPanel(
    boardOf([mine()], { hosts: [{ ...localHost, readBots: ['CEO', 'Ops'] }, remoteHost], webhooks }),
    { 'webhook.setupCommand': ({ bot }: Hook) => commands[bot]!.promise },
    async ({ root, window, click, sent, settle }) => {
      const shown = () => root.querySelector('pre.hook-command')?.textContent ?? null
      click('.hook-toggle')
      await until(() => !!root.querySelector('.hook-loading'))
      assert.equal(root.querySelector('.hook-loading')!.textContent, '명령을 불러오는 중…')
      click('.hook-target[data-host="local"][data-bot="Ops"]')
      await until(() => sent('webhook.setupCommand').length === 2)
      commands.Ops!.resolve(setupOf('Ops'))
      await until(() => shown() === setupOf('Ops').setupCommand)
      // the answer for CEO, picked first, lands last: it never replaces what Ops shows
      commands.CEO!.resolve(setupOf('CEO'))
      await settle()
      await settle()
      assert.equal(shown(), setupOf('Ops').setupCommand)
      assert.equal(root.querySelector('.hook-shell-hint')!.textContent, t().shellHint)

      assert.equal(root.querySelector('[data-shell="bash"]')!.getAttribute('aria-pressed'), 'true')
      assert.equal(root.querySelector('[data-shell="bash"]')!.textContent!.trim(), 'bash / zsh')
      click('[data-shell="pwsh"]')
      await until(() => shown() === setupOf('Ops').setupCommandPwsh)
      assert.equal(root.querySelector('[data-shell="pwsh"]')!.getAttribute('aria-pressed'), 'true')

      let copied = ''
      let clipboard = true
      let fallback = true
      Object.defineProperty(window.navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            if (!clipboard) throw new Error('denied')
            copied = text
          }
        }
      })
      window.document.execCommand = () => {
        copied = window.document.querySelector('textarea')!.value
        return fallback
      }
      const note = () => root.querySelector('.hook-copy-note')
      click('.hook-copy')
      await until(() => note()?.textContent?.trim() === '명령을 복사했습니다. 터미널에 붙여넣으세요.')
      assert.equal(copied, setupOf('Ops').setupCommandPwsh)
      assert.equal(note()!.getAttribute('role'), 'status')

      clipboard = false
      copied = ''
      click('[data-shell="bash"]')
      await until(() => !note())
      click('.hook-copy')
      await until(() => !!note())
      assert.equal(copied, setupOf('Ops').setupCommand)
      assert.equal(note()!.getAttribute('role'), 'status')

      fallback = false
      click('.hook-copy')
      await until(() => note()?.getAttribute('role') === 'alert')
      assert.equal(note()!.textContent!.trim(), '복사하지 못했습니다. 명령을 직접 선택해 복사하세요.')
      assert.equal(root.querySelector('.hook-card textarea'), null)
    }
  )
})

test('failures keep the card and what was typed; switching bots, closing or a bot leaving clears the URL', async () => {
  setLanguage('fr')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' }), hookOf({ hostId: 'local', bot: 'Ops' })]
  const hosts = [{ ...localHost, readBots: ['CEO', 'Ops'] }, remoteHost]
  let commandFails = true
  let saveFails = true
  await withPanel(
    boardOf([mine()], { hosts, webhooks }),
    {
      'webhook.setupCommand': ({ bot }: Hook) => {
        if (commandFails) throw new Error('Worker offline')
        return setupOf(bot)
      },
      'webhook.save': () => {
        if (saveFails) throw new Error('URL de webhook invalide https://leak.example/token')
        return boardOf([mine()], { hosts, webhooks })
      }
    },
    async ({ root, window, click, post, press, sent, settle }) => {
      click('.hook-toggle')
      await until(() => !!root.querySelector('.hook-setup-error'))
      assert.match(
        root.querySelector('.hook-setup-error')!.textContent!,
        /Impossible de charger la commande : Worker offline/
      )
      commandFails = false
      click('.hook-setup-error .link')
      await until(() => !!root.querySelector('pre.hook-command'))
      assert.equal(root.querySelector('.hook-setup-error'), null)

      // not a URL: said at once, nothing sent
      typeInto(window, hookUrl(root)!, 'hooks.example/abc')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !!root.querySelector('.hook-error'))
      assert.equal(root.querySelector('.hook-error')!.textContent, t().panel.hook.invalid)
      assert.deepEqual(sent('webhook.save'), [])

      typeInto(window, hookUrl(root)!, 'https://hooks.example/abc')
      await until(() => !root.querySelector('.hook-error'))
      click('.hook-save')
      await until(() => !!root.querySelector('.hook-error'))
      assert.equal(root.querySelector('.hook-error')!.textContent, 'Non enregistré : URL de webhook invalide …')
      assert.ok(!root.textContent!.includes('leak.example'))
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(hookUrl(root)!.value, 'https://hooks.example/abc')
      assert.equal(root.querySelector<HTMLButtonElement>('.hook-save')!.disabled, false)
      assert.equal(sent('webhook.save').length, 1)

      // another bot: what was typed for the first is gone at once
      click('.hook-target[data-host="local"][data-bot="Ops"]')
      await until(() => hookTarget(root, 'local', 'Ops').getAttribute('aria-pressed') === 'true')
      assert.equal(hookUrl(root)!.value, '')
      assert.equal(root.querySelector('.hook-error'), null)

      typeInto(window, hookUrl(root)!, 'https://hooks.example/ops')
      click('.hook-close')
      await until(() => !root.querySelector('.hook-card'))
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      assert.equal(hookUrl(root)!.value, '')
      assert.equal(hookTarget(root, 'local', 'Ops').getAttribute('aria-pressed'), 'true')

      typeInto(window, hookUrl(root)!, 'https://hooks.example/ops')
      press(hookUrl(root)!, 'Escape')
      await until(() => !root.querySelector('.hook-card'))
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      assert.equal(hookUrl(root)!.value, '')

      // the bot being set up leaves the board: its form goes, the card says why and waits for a pick
      typeInto(window, hookUrl(root)!, 'https://hooks.example/ops')
      post(boardOf([mine()], { hosts, webhooks: [webhooks[0]!] }))
      await until(() => !!root.querySelector('.hook-gone'))
      assert.equal(hookUrl(root), null)
      assert.equal(root.querySelector('.hook-gone')!.textContent, t().panel.hook.gone)
      assert.equal(root.querySelectorAll('.hook-target').length, 1)
      saveFails = false
      click('.hook-target[data-host="local"][data-bot="CEO"]')
      await until(() => !!hookUrl(root))
      assert.equal(hookUrl(root)!.value, '')
      assert.equal(root.querySelector('.hook-gone'), null)
      await settle()
      assert.equal(sent('webhook.save').length, 1)
    }
  )
})

test('a connected bot is replaced with a new URL, or removed only after a second press', async () => {
  setLanguage('en')
  const connected = [hookOf({ hostId: 'local', bot: 'CEO', configured: true, preview: 'https://hooks.example/…' })]
  const of = mine({ version: 3, webhookConfigured: true })
  let removal: 'fail' | 'ok' = 'fail'
  await withPanel(
    boardOf([of], { webhooks: connected }),
    {
      'item.show': () => detailOf(of, { version: 3 }),
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot),
      'webhook.save': ({ url }: { url: string }) => {
        if (url === '' && removal === 'fail') throw new Error('Cannot save webhook settings')
        return url === ''
          ? boardOf([{ ...of, webhookConfigured: false }], { webhooks: [hookOf({ hostId: 'local', bot: 'CEO' })] })
          : boardOf([of], { webhooks: connected })
      }
    },
    async ({ root, window, click, sent }) => {
      click('button.item')
      await until(() => !!root.querySelector('.action-bar .act:not([disabled])'))
      assert.equal(root.querySelector('.hook-open'), null)
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      assert.equal(root.querySelector('.hook-save')!.textContent!.trim(), 'Replace')
      typeInto(window, hookUrl(root)!, 'https://hooks.example/rotated')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !root.querySelector('.hook-card'))
      assert.deepEqual(sent('webhook.save'), [{ hostId: 'local', bot: 'CEO', url: 'https://hooks.example/rotated' }])

      click('.hook-toggle')
      await until(() => !!root.querySelector('.hook-remove'))
      click('.hook-remove')
      await until(() => !!root.querySelector('.hook-confirm'))
      assert.equal(root.querySelector('.hook-confirm .note')!.textContent, t().panel.hook.removeWarn('CEO'))
      click('.hook-remove-cancel')
      await until(() => !root.querySelector('.hook-confirm'))
      assert.equal(sent('webhook.save').length, 1)

      click('.hook-remove')
      await until(() => !!root.querySelector('.hook-remove-confirm'))
      click('.hook-remove-confirm')
      await until(() => !!root.querySelector('.hook-error'))
      assert.equal(root.querySelector('.hook-error')!.textContent, 'Not removed: Cannot save webhook settings')
      assert.ok(root.querySelector('.hook-card'))
      assert.ok([...root.querySelectorAll<HTMLButtonElement>('.action-bar .act')].every((button) => !button.disabled))

      removal = 'ok'
      click('.hook-remove-confirm')
      await until(() => !root.querySelector('.hook-card'))
      assert.deepEqual(sent('webhook.save').at(-1), { hostId: 'local', bot: 'CEO', url: '' })
      assert.equal(sent('webhook.save').length, 3)
      assert.equal(root.querySelector('.announce')!.textContent, t().panel.hook.removed('CEO'))
      await until(() => !!root.querySelector('.hook-open'))
      assert.ok([...root.querySelectorAll<HTMLButtonElement>('.action-bar .act')].every((button) => button.disabled))
    }
  )
})

test('a bot whose saved webhook cannot be read says so on its item and opens the card on it', async () => {
  setLanguage('en')
  const of = mine({ bot: 'Ops', version: 3, webhookConfigured: true })
  const webhooks = [
    hookOf({ hostId: 'local', bot: 'CEO' }),
    hookOf({ hostId: 'local', bot: 'Ops', configured: true, preview: 'https://ops.example/…', secretError: true })
  ]
  await withPanel(
    boardOf([of], { hosts: [{ ...localHost, readBots: ['CEO', 'Ops'] }, remoteHost], webhooks }),
    { 'item.show': () => detailOf(of, { version: 3 }), 'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot) },
    async ({ root, click, sent }) => {
      click('button.item')
      await until(() => !!root.querySelector('.hook-open'))
      assert.equal(root.querySelector('.hook-hint .note')!.textContent, t().panel.hook.secretNote)
      assert.equal(root.querySelector('.hook-open')!.textContent, t().panel.hook.fix)
      click('.hook-open')
      await until(() => !!root.querySelector('.hook-secret'))
      assert.equal(hookTarget(root, 'local', 'Ops').getAttribute('aria-pressed'), 'true')
      await until(() => sent('webhook.setupCommand').length === 1)
      assert.deepEqual(sent('webhook.setupCommand'), [{ hostId: 'local', bot: 'Ops' }])
    }
  )
})

test('a save whose secret cannot be read back keeps the card open on the bot and says so', async () => {
  setLanguage('ko')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' })]
  const unreadable = [
    hookOf({ hostId: 'local', bot: 'CEO', configured: true, preview: 'https://hooks.example/…', secretError: true })
  ]
  await withPanel(
    boardOf([mine()], { webhooks }),
    {
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot),
      'webhook.save': () => boardOf([mine({ webhookConfigured: true })], { webhooks: unreadable })
    },
    async ({ root, window, click, sent, settle }) => {
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      typeInto(window, hookUrl(root)!, 'https://hooks.example/abc')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !!root.querySelector('.hook-secret'))
      await settle()
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(
        root.querySelector('.hook-secret')!.textContent,
        '저장된 Webhook URL을 읽을 수 없습니다. URL을 다시 저장하거나 제거하세요.'
      )
      assert.equal(hookUrl(root)!.value, '')
      assert.equal(root.querySelector('.hook-save')!.textContent!.trim(), '교체')
      assert.equal(root.querySelector('.hook-toggle .hook-flag.danger')!.textContent, '!')
      assert.equal(sent('webhook.save').length, 1)
    }
  )
})

test('the webhook card speaks the same keys in English, French and Korean', () => {
  const shape = (value: unknown): unknown =>
    value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)]))
      : typeof value === 'function'
        ? `fn${value.length}`
        : typeof value
  const of = (language: 'en' | 'fr' | 'ko') => {
    setLanguage(language)
    return t()
  }
  try {
    const [en, fr, ko] = [of('en'), of('fr'), of('ko')]
    assert.deepEqual(shape(fr), shape(en))
    assert.deepEqual(shape(ko), shape(en))
    const hook = (strings: typeof en) => strings.panel.hook
    for (const [key, text] of Object.entries(hook(ko)))
      if (typeof text === 'string' && !['bash', 'pwsh', 'urlPlaceholder', 'urlLabel'].includes(key))
        assert.notEqual(text, (hook(en) as Record<string, unknown>)[key], key)
    assert.equal(hook(ko).toggle(1, 3, 1), '액션 Webhook: 3개 중 1개 연결, 1개 읽기 오류')
    assert.equal(hook(fr).toggle(2, 3, 0), 'Webhooks d’actions : 2 sur 3 connectés')
  } finally {
    setLanguage('en')
  }
})

test('the webhook card scrolls its command inside itself and wraps the rest at 280, 320 and 380 px', async () => {
  const long = 'un-bot-au-nom-vraiment-tres-long-pour-une-barre-laterale-etroite'
  const webhooks = [hookOf({ hostId: 'local', bot: long }), hookOf({ hostId: REMOTE, bot: long, configured: true })]
  for (const [language, width] of [
    ['ko', 280],
    ['fr', 320],
    ['en', 380]
  ] as const) {
    setLanguage(language)
    await withPanel(
      boardOf([mine()], {
        hosts: [
          { ...localHost, readBots: [long] },
          { ...remoteHost, readBots: [long] }
        ],
        webhooks
      }),
      { 'webhook.setupCommand': ({ bot, hostId }: Hook) => setupOf(bot, hostId !== 'local') },
      async ({ root, window, click }) => {
        window.document.documentElement.style.width = `${width}px`
        const css = (selector: string) => window.getComputedStyle(root.querySelector(selector)!)
        click('.hook-toggle')
        await until(() => !!root.querySelector('pre.hook-command'))
        assert.equal(css('pre.hook-command').overflowX, 'auto', `${width}`)
        assert.equal(css('pre.hook-command').whiteSpace, 'pre')
        assert.equal(css('pre.hook-command').maxWidth, '100%')
        assert.equal(css('.hook-card').minWidth, '0')
        assert.equal(css('.hook-card').overflowWrap, 'anywhere')
        for (const selector of ['.hook-row', '.hook-shells', '.hook-hint, .hook-row'])
          assert.equal(css(selector).flexWrap, 'wrap')
        for (const selector of ['.hook-name', '.hook-target .host-badge', '.hook-state strong'])
          assert.equal(css(selector).textOverflow, 'ellipsis', selector)
        assert.equal(css('.hook-url').minWidth, '0')
        assert.equal(css('.hook-card .act').height, 'auto')
      }
    )
  }
})

test('a save that lands after a host was unselected never brings that host back', async () => {
  setLanguage('en')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' }), hookOf({ hostId: REMOTE, bot: 'CEO' })]
  const both = boardOf([mine(), theirs()], { webhooks })
  const localOnly = boardOf([mine()], { selectedHosts: ['local'], webhooks: [webhooks[0]!] })
  // what the worker reads now: both hosts until the person unselects the remote one
  let server = both
  const saving = deferred<Board>()
  await withPanel(
    both,
    {
      'board.load': () => ({ ...server }),
      'hosts.select': () => {
        server = localOnly
        return { ...localOnly }
      },
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot),
      'webhook.save': () => saving.promise
    },
    async ({ root, window, click, sent, settle }) => {
      const chip = () => root.querySelector(`button.host[data-host="${REMOTE}"]`)!
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      assert.equal(hookTarget(root, 'local', 'CEO').getAttribute('aria-pressed'), 'true')
      typeInto(window, hookUrl(root)!, 'https://hooks.example/local')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => sent('webhook.save').length === 1)
      click(`button.host[data-host="${REMOTE}"]`)
      await until(() => chip().getAttribute('aria-pressed') === 'false' && !rowOf(root, `${REMOTE}:1`))
      // the answer was read with both hosts selected
      saving.resolve(
        boardOf([{ ...mine(), webhookConfigured: true }, theirs()], {
          webhooks: [{ ...webhooks[0]!, configured: true, preview: 'https://hooks.example/…' }, webhooks[1]!]
        })
      )
      await until(() => !root.querySelector('.hook-card'))
      await settle()
      await settle()
      assert.equal(chip().getAttribute('aria-pressed'), 'false')
      assert.equal(rowOf(root, `${REMOTE}:1`), null)
      assert.equal(root.querySelector('.announce')!.textContent, t().panel.hook.saved('CEO · SRP'))
    }
  )
})

test('a save under way survives the card closing: opened again it sends nothing twice and is never folded by it', async () => {
  setLanguage('en')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' })]
  const saving = deferred<Board>()
  await withPanel(
    boardOf([mine()], { webhooks }),
    { 'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot), 'webhook.save': () => saving.promise },
    async ({ root, window, click, sent, settle }) => {
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      typeInto(window, hookUrl(root)!, 'https://hooks.example/first')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => sent('webhook.save').length === 1)
      click('.hook-close')
      await until(() => !root.querySelector('.hook-card'))
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      // the same bot, still saving: its buttons say so and nothing more leaves
      await until(() => root.querySelector('.hook-save')?.textContent?.trim() === t().panel.hook.saving)
      typeInto(window, hookUrl(root)!, 'https://hooks.example/second')
      await settle()
      root.querySelector<HTMLButtonElement>('.hook-save')!.click()
      hookUrl(root)!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await settle()
      assert.equal(sent('webhook.save').length, 1)

      saving.resolve(
        boardOf([{ ...mine(), webhookConfigured: true }], {
          webhooks: [{ ...webhooks[0]!, configured: true, preview: 'https://hooks.example/…' }]
        })
      )
      await until(() => root.querySelector('.announce')?.textContent === t().panel.hook.saved('CEO'))
      await settle()
      // the earlier session's answer neither folds this card nor clears what was typed in it
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(hookUrl(root)!.value, 'https://hooks.example/second')
      assert.equal(root.querySelector<HTMLButtonElement>('.hook-save')!.textContent!.trim(), 'Replace')
      assert.equal(root.querySelector<HTMLButtonElement>('.hook-save')!.disabled, false)
    }
  )
})

test('a closed item acts, or offers the card, as its bot’s webhook stands now, not as the row was read', async () => {
  setLanguage('en')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' })]
  const connected = [{ ...webhooks[0]!, configured: true, preview: 'https://hooks.example/…' }]
  await withPanel(
    boardOf([mine()], { webhooks }),
    {
      'items.closed': () => closedPage([closedRow({ webhookConfigured: false })]),
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot),
      'webhook.save': ({ url }: { url: string }) =>
        boardOf([{ ...mine(), webhookConfigured: url !== '' }], { webhooks: url ? connected : webhooks })
    },
    async ({ root, window, click, sent }) => {
      const acts = () => [...root.querySelectorAll<HTMLButtonElement>('.closed-rows .action-bar .act')]
      click('.closed-group .group-head')
      await until(() => !!root.querySelector('[data-load-closed]'))
      click('[data-load-closed]')
      await until(() => !!root.querySelector('.closed-item'))
      click('.closed-item')
      await until(() => !!root.querySelector('.closed-rows .hook-open'))
      assert.ok(acts().length === 2 && acts().every((button) => button.disabled))
      click('.closed-rows .hook-open')
      await until(() => !!hookUrl(root))
      typeInto(window, hookUrl(root)!, 'https://hooks.example/closed')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !root.querySelector('.hook-card'))
      // Reopen and Comment work at once; the row itself was not read again
      await until(() => acts().every((button) => !button.disabled))
      assert.equal(root.querySelector('.closed-rows .hook-open'), null)
      assert.equal(sent('items.closed').length, 1)

      click('.hook-toggle')
      await until(() => !!root.querySelector('.hook-remove'))
      click('.hook-remove')
      await until(() => !!root.querySelector('.hook-remove-confirm'))
      click('.hook-remove-confirm')
      await until(() => !root.querySelector('.hook-card'))
      await until(() => acts().every((button) => button.disabled))
      assert.ok(root.querySelector('.closed-rows .hook-open'))
      assert.equal(sent('items.closed').length, 1)
    }
  )
})

test('a copy that finishes after another bot was picked says nothing on that bot', async () => {
  setLanguage('en')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' }), hookOf({ hostId: REMOTE, bot: 'CEO' })]
  await withPanel(
    boardOf([mine()], { webhooks }),
    { 'webhook.setupCommand': ({ bot, hostId }: Hook) => setupOf(bot, hostId !== 'local') },
    async ({ root, window, click, settle }) => {
      const copies: { text: string; done: ReturnType<typeof deferred<void>> }[] = []
      Object.defineProperty(window.navigator, 'clipboard', {
        value: {
          writeText: (text: string) => {
            const done = deferred<void>()
            copies.push({ text, done })
            return done.promise
          }
        }
      })
      click('.hook-toggle')
      await until(() => !!root.querySelector('pre.hook-command'))
      click('.hook-copy')
      await until(() => copies.length === 1)
      click(`.hook-target[data-host="${REMOTE}"][data-bot="CEO"]`)
      await until(() => !!root.querySelector('.hook-remote') && !!root.querySelector('pre.hook-command'))
      copies[0]!.done.resolve()
      await settle()
      await settle()
      assert.equal(root.querySelector('.hook-copy-note'), null)

      // the same holds for a shell switched while the copy runs, and the latest copy still says it worked
      click('.hook-copy')
      await until(() => copies.length === 2)
      click('[data-shell="pwsh"]')
      await until(() => root.querySelector('[data-shell="pwsh"]')!.getAttribute('aria-pressed') === 'true')
      copies[1]!.done.resolve()
      await settle()
      await settle()
      assert.equal(root.querySelector('.hook-copy-note'), null)
      click('.hook-copy')
      await until(() => copies.length === 3)
      copies[2]!.done.resolve()
      await until(() => !!root.querySelector('.hook-copy-note'))
      assert.equal(root.querySelector('.hook-copy-note')!.getAttribute('role'), 'status')
      assert.equal(copies[2]!.text, setupOf('CEO', true).setupCommandPwsh)
    }
  )
})

test('a read again after a save never undoes a host selection changed while it was under way', async () => {
  setLanguage('en')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' }), hookOf({ hostId: REMOTE, bot: 'CEO' })]
  const both = boardOf([mine(), theirs()], { webhooks })
  const localOnly = boardOf([mine()], { selectedHosts: ['local'], webhooks: [webhooks[0]!] })
  const saving = deferred<Board>()
  const reads: ReturnType<typeof deferred<Board>>[] = []
  let first = true
  await withPanel(
    both,
    {
      'board.load': () => {
        if (first) {
          first = false
          return { ...both }
        }
        const read = deferred<Board>()
        reads.push(read)
        return read.promise
      },
      'hosts.select': ({ hostIds }: { hostIds: string[] }) => ({ ...(hostIds.includes(REMOTE) ? both : localOnly) }),
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot),
      'webhook.save': () => saving.promise
    },
    async ({ root, window, click, sent, settle }) => {
      const chip = () => root.querySelector(`button.host[data-host="${REMOTE}"]`)!
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      typeInto(window, hookUrl(root)!, 'https://hooks.example/local')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => sent('webhook.save').length === 1)
      // the remote host unselected while the save runs: its answer is dropped and the board read again
      click(`button.host[data-host="${REMOTE}"]`)
      await until(() => chip().getAttribute('aria-pressed') === 'false' && !rowOf(root, `${REMOTE}:1`))
      saving.resolve({ ...both })
      await until(() => reads.length === 1)
      // selected again before that read answers
      click(`button.host[data-host="${REMOTE}"]`)
      await until(() => chip().getAttribute('aria-pressed') === 'true' && !!rowOf(root, `${REMOTE}:1`))
      reads[0]!.resolve({ ...localOnly })
      await settle()
      await settle()
      assert.equal(chip().getAttribute('aria-pressed'), 'true')
      assert.ok(rowOf(root, `${REMOTE}:1`))
      assert.deepEqual(
        sent('hosts.select').map((input) => input.hostIds),
        [['local'], ['local', REMOTE]]
      )

      // a read with the selection unchanged still lands
      click('button.icon-button[aria-busy]')
      await until(() => reads.length === 2)
      reads[1]!.resolve(boardOf([mine(), theirs({ title: 'Remote decision, read again' })], { webhooks }))
      await until(() => !!root.textContent!.includes('Remote decision, read again'))
    }
  )
})

test('a save whose secret cannot be read back says no success, only the error the card shows', async () => {
  setLanguage('en')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' })]
  const unreadable = [{ ...webhooks[0]!, configured: true, preview: 'https://hooks.example/…', secretError: true }]
  await withPanel(
    boardOf([mine()], { webhooks }),
    {
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot),
      'webhook.save': () => boardOf([mine({ webhookConfigured: true })], { webhooks: unreadable })
    },
    async ({ root, window, click, settle }) => {
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      typeInto(window, hookUrl(root)!, 'https://hooks.example/abc')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !!root.querySelector('.hook-secret'))
      await settle()
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(root.querySelector('.hook-secret')!.getAttribute('role'), 'alert')
      assert.ok(!root.textContent!.includes(t().panel.hook.saved('CEO')))
      assert.equal(root.querySelector('.announce')!.textContent, '')
    }
  )
})

test('a save whose webhook settings cannot be read back says no success, keeps the card and says why', async () => {
  setLanguage('en')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' })]
  const secret = 'https://hooks.example/index-unreadable-secret'
  await withPanel(
    boardOf([mine()], { webhooks }),
    {
      'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot),
      // the worker wrote the secret, then could not read its index back
      'webhook.save': () => boardOf([mine()], { webhooks: [], webhookIndexError: true })
    },
    async ({ root, window, click, settle, sent }) => {
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      typeInto(window, hookUrl(root)!, secret)
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !!root.querySelector('.hook-unconfirmed'))
      await settle()
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(root.querySelector('.hook-unconfirmed')!.textContent, t().panel.hook.unconfirmed)
      assert.equal(root.querySelector('.hook-unconfirmed')!.getAttribute('role'), 'alert')
      assert.equal(root.querySelector('.announce')!.textContent, '')
      assert.ok(!root.textContent!.includes(t().panel.hook.saved('CEO')))
      // the bot is not said to be gone, nor the hosts to have no bot: the settings could not be read
      assert.equal(root.querySelector('.hook-gone'), null)
      assert.equal(root.querySelector('.hook-none'), null)
      assert.ok(root.textContent!.includes(t().webhook.read))
      assert.ok(!window.document.documentElement.outerHTML.includes('index-unreadable-secret'))
      assert.equal(sent('webhook.save').length, 1)
    }
  )
})

test('a save the returned board does not show connected, missing or not configured, is never announced', async () => {
  setLanguage('fr')
  const webhooks = [hookOf({ hostId: 'local', bot: 'CEO' }), hookOf({ hostId: 'local', bot: 'Ops' })]
  const hosts = [{ ...localHost, readBots: ['CEO', 'Ops'] }, remoteHost]
  let answer = boardOf([mine()], { hosts, webhooks: [webhooks[1]!] })
  await withPanel(
    boardOf([mine()], { hosts, webhooks }),
    { 'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot), 'webhook.save': () => answer },
    async ({ root, window, click, settle }) => {
      click('.hook-toggle')
      await until(() => !!hookUrl(root))
      assert.equal(hookTarget(root, 'local', 'CEO').getAttribute('aria-pressed'), 'true')
      // the saved bot is missing from the answer
      typeInto(window, hookUrl(root)!, 'https://hooks.example/missing')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !!root.querySelector('.hook-unconfirmed'))
      await settle()
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(root.querySelector('.hook-unconfirmed')!.textContent, t().panel.hook.unconfirmed)
      assert.equal(root.querySelector('.announce')!.textContent, '')

      // listed again, but still not configured
      answer = boardOf([mine()], { hosts, webhooks })
      click('.hook-target[data-host="local"][data-bot="Ops"]')
      await until(() => !root.querySelector('.hook-unconfirmed') && !!hookUrl(root))
      typeInto(window, hookUrl(root)!, 'https://hooks.example/ops')
      await until(() => !root.querySelector<HTMLButtonElement>('.hook-save')!.disabled)
      click('.hook-save')
      await until(() => !!root.querySelector('.hook-unconfirmed'))
      await settle()
      assert.ok(root.querySelector('.hook-card'))
      assert.equal(hookUrl(root)!.value, '')
      assert.equal(root.querySelector('.announce')!.textContent, '')
      assert.ok(!root.textContent!.includes(t().panel.hook.saved('Ops')))
    }
  )
})

test('a removal the returned board cannot confirm is never announced and keeps the card', async () => {
  setLanguage('ko')
  const connected = [hookOf({ hostId: 'local', bot: 'CEO', configured: true, preview: 'https://hooks.example/…' })]
  const answers = [
    boardOf([mine({ webhookConfigured: true })], { webhooks: [], webhookIndexError: true }),
    boardOf([mine({ webhookConfigured: true })], { webhooks: connected })
  ]
  await withPanel(
    boardOf([mine({ webhookConfigured: true })], { webhooks: connected }),
    { 'webhook.setupCommand': ({ bot }: Hook) => setupOf(bot), 'webhook.save': () => answers.shift() },
    async ({ root, click, post, settle, sent }) => {
      for (const [round, reason] of ['index unreadable', 'still configured'].entries()) {
        if (reason === 'still configured') {
          // the settings read again: the bot is listed, the card back on it
          post(boardOf([mine({ webhookConfigured: true })], { webhooks: connected }))
          await until(() => !!root.querySelector('.hook-remove'))
        } else {
          click('.hook-toggle')
          await until(() => !!root.querySelector('.hook-remove'))
        }
        click('.hook-remove')
        await until(() => !!root.querySelector('.hook-remove-confirm'))
        click('.hook-remove-confirm')
        await until(() => sent('webhook.save').length === round + 1)
        await settle()
        await until(() => !!root.querySelector('.hook-unconfirmed'))
        assert.ok(root.querySelector('.hook-card'), reason)
        assert.equal(root.querySelector('.hook-unconfirmed')!.textContent, t().panel.hook.unconfirmedRemove, reason)
        assert.equal(root.querySelector('.announce')!.textContent, '', reason)
      }
      assert.equal(sent('webhook.save').length, 2)
    }
  )
})
