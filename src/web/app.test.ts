import { test, assert } from 'orca/testing'
import { JSDOM } from 'jsdom'
import { render, html, useEffect } from '../vendor/preact.mjs'
import { App, requestPanelAction } from './app'
import { item } from '../test-fixtures'
import { localeLanguage, detectLanguage, setLanguage, t } from '../i18n'
import { STYLES } from './style'
import type { Board, BotItem, ItemDetail } from '../protocol'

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
  /** Once every pending reply is drawn and its effects ran: what did not happen by then will not. */
  settle: () => Promise<void>
}

/** Draws the panel over a board, with the worker's replies given per request; any other request fails. */
async function withPanel(
  board: Board,
  replies: Record<string, (input: never) => unknown>,
  check: (panel: Panel) => Promise<void>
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
  const all: Record<string, (input: never) => unknown> = { 'board.load': () => ({ ...board }), ...replies }
  const api = {
    host: { call: async () => ({ value: null }) },
    plugin: {
      on: (event: string, listener: (board: Board) => void) => {
        if (event === 'board.changed') post = listener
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
    async ({ root, click, sent, window, post, settle }) => {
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
