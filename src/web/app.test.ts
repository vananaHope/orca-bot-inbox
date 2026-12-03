import { test, assert } from 'orca/testing'
import { JSDOM } from 'jsdom'
import { render, html } from '../vendor/preact.mjs'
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
    hosts: [{ id: 'rho', name: 'Rho', reachable: true }],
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
    board.items.push(item({ hostId: 'rho', number: 15, questionId: 'q2', title: 'Second decision' }))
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
