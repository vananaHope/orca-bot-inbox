import { test, assert } from 'orca/testing'
import { JSDOM } from 'jsdom'
import { render, html, useEffect } from '../vendor/preact.mjs'
import { App } from './app'
import { item } from '../test-fixtures'
import { setLanguage, t } from '../i18n'
import type { Board } from '../protocol'

async function until(check: () => boolean) {
  const end = Date.now() + 3000
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(check())
}

test('refresh invalidates folded details and replaces an expanded free question without blanking the screen', async () => {
  setLanguage('en')
  const dom = new JSDOM('<body><main id="root"></main></body>')
  const root = dom.window.document.querySelector<HTMLElement>('#root')!
  const board: Board = {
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
  // Wait for pending RPC continuations, then for Preact to flush the effects queued by that render.
  const probe = dom.window.document.createElement('div')
  function AfterEffects({ done }: { done: () => void }) {
    useEffect(done, [done])
    return null
  }
  const tick = async () => {
    await new Promise<void>((done) => setImmediate(done))
    await new Promise<void>((done) => render(html`<${AfterEffects} done=${done} />`, probe))
  }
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
