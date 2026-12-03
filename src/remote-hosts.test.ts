import { assert, test, mountWorker, mockHost, hostError } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import activate, { loadHost } from './worker'
import { buildView, seedSeen } from './web/view'
import type { Board } from './protocol'

const remote = 'rho'
const argsFor = (args: string[], name: string) =>
  args.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
const envelope = (result: unknown) => JSON.stringify({ ok: true, result })
const home = {
  hostId: 'runtime:rho',
  botHome: true,
  workspaceKind: 'folder-workspace',
  bot: 'CEO',
  worktreeId: 'folder:79037aeb-9346-4c62-a99b-06ffb25b5c40'
}
function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release }
}
function fixture() {
  const state = {
    environments: [{ id: remote, name: 'Rho' }, null, 42, { id: '--pairing-code' }, { id: 'bad\nname' }] as unknown[],
    remoteBots: [{ name: 'CEO' }, { name: 'CEO' }, { name: 'other', server: 'other' }],
    discovery: async () => {},
    beforeRemote: async () => {},
    localOffline: false,
    localNumbers: [14],
    remoteNumbers: [14],
    rows: [home] as unknown[],
    truncated: false,
    calls: [] as string[][],
    cursor: null as string | null
  }
  const runner = async (args: string[], timeout?: number) => {
    state.calls.push(args)
    const environment = argsFor(args, 'environment')
    if (environment) {
      assert.equal(environment, remote)
      assert.ok(timeout && timeout <= 8_000 && timeout > 0)
    } else assert.equal(timeout, undefined)
    const command = args.slice(0, 2).join(' ')
    if (command === 'host list') return envelope({ hosts: [{ id: 'local', machineName: 'SRP' }] })
    if (command === 'environment list') {
      await state.discovery()
      return envelope({ environments: state.environments })
    }
    if (command === 'bot chats' && args[2] === 'open') return envelope({ chatId: args[3], focused: true })
    if (command === 'bot list') {
      if (environment) await state.beforeRemote()
      else if (state.localOffline) throw new Error('local offline')
      return envelope({ bots: environment ? state.remoteBots : [{ name: 'CEO' }] })
    }
    if (command === 'bot item' && args[2] === 'list') {
      assert.equal(argsFor(args, 'bot'), 'CEO')
      const numbers = environment ? state.remoteNumbers : state.localNumbers
      return envelope({
        items: (argsFor(args, 'cursor') ? [] : numbers).map((number) => ({
          number,
          status: 'needs_you',
          createdAt: 1,
          title: 'Decide',
          question: { eventId: 'q' }
        })),
        nextCursor: environment && !argsFor(args, 'cursor') ? state.cursor : null
      })
    }
    if (command === 'bot item' && args[2] === 'show')
      return envelope({ item: { status: 'needs_you', owner: { name: 'CEO' }, question: { eventId: 'q' } } })
    if (command === 'worktree ps') {
      assert.equal(args[args.indexOf('--since') + 1], '30d')
      return envelope({ worktrees: state.rows, truncated: state.truncated })
    }
    if (command === 'orchestration send' && !args.includes('--on') && !environment) return envelope({ delivered: true })
    throw new Error('Unexpected CLI call ' + command)
  }
  return { state, runner }
}
type Setup = (api: OrcaWorkerApi) => void
async function harness(f: ReturnType<typeof fixture>, setup?: Setup) {
  const host = mockHost({
    settings: { language: 'en' },
    storage: {
      answers: {
        'rho:14': { question: 'q', at: 1 },
        '999': { question: 'old', at: 1 },
        '1000': { question: 'new', at: Date.now() + 60_000 },
        'old-host:3': { question: 'old', at: 1 }
      }
    }
  })
  let poll!: () => Promise<Board>
  const worker = await mountWorker(
    {
      default: (api) => {
        api = { ...api, storage: { ...api.storage } }
        setup?.(api)
        const idle = () => undefined
        poll = activate(api, {
          runner: f.runner,
          avatars: async () => ({ CEO: 'local-mascot' }),
          interval: idle as unknown as typeof setInterval,
          later: idle as unknown as typeof setTimeout
        }).refresh
      }
    },
    { host }
  )
  return { worker, host, poll }
}
const answer = { number: 14, answers: [{ question: 'Decide', reply: 'Yes' }], expectedQuestionEventId: 'q' }
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test('activate serves local actions during stalled discovery and a stalled remote read, and ignores superseded results', async () => {
  const f = fixture()
  const discovery = gate()
  f.state.discovery = () => discovery.promise
  const { worker, host } = await harness(f)
  const local = await worker.request('board.load')
  assert.deepEqual(
    local.items.map((i) => i.key),
    ['14']
  )
  assert.ok(host.callsOf('statusBar.update').length)
  discovery.release()
  await settle()
  const started = gate(),
    finish = gate()
  f.state.beforeRemote = async () => {
    started.release()
    await finish.promise
  }
  const obsolete = worker.request('hosts.select', { hostIds: ['local', remote] })
  await started.promise
  assert.equal((await worker.request('item.show', { number: 14 })).key, '14')
  assert.equal((await worker.request('chat.open', { bot: 'CEO', chatId: 'chat:local-session' })).opened, true)
  const until = Date.now() + 100000
  await worker.request('item.snooze', { number: 14, until })
  assert.deepEqual(host.data().storage.snoozes, { '14': until })
  await worker.request('item.snooze', { number: 14, until: null })
  await worker.request('item.snooze', { number: 14, hostId: remote, until })
  assert.deepEqual(host.data().storage.snoozes, { 'rho:14': until })
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  const receipts = host.data().storage.answers as Record<string, { question: string; at: number }>
  assert.equal(receipts['14'].question, 'q')
  assert.deepEqual(receipts['rho:14'], { question: 'q', at: 1 })
  assert.ok(receipts['old-host:3'])
  assert.equal(receipts['999'], undefined)
  assert.ok(receipts['1000'])
  assert.equal((await worker.request('item.answer', answer)).sent, false)
  const current = await worker.request('hosts.select', { hostIds: ['local'] })
  assert.deepEqual(current.selectedHosts, ['local'])
  finish.release()
  await obsolete
  assert.deepEqual((await worker.request('board.load')).selectedHosts, ['local'])
  assert.deepEqual(host.data().storage.selectedHosts, ['local'])
  assert.equal((await worker.request('board.load')).items.length, 1)
})

test('activate serializes overlapping selection writes and rejects unregistered or unsafe IDs', async () => {
  const f = fixture()
  const start = gate(),
    finish = gate()
  const { worker, host } = await harness(f, (api) => {
    const set = api.storage.set.bind(api.storage)
    api.storage.set = async (key, value) => {
      if (key === 'selectedHosts' && Array.isArray(value) && value.includes(remote)) {
        start.release()
        await finish.promise
      }
      return set(key, value)
    }
  })
  await worker.request('board.load')
  const first = worker.request('hosts.select', { hostIds: [remote] })
  await start.promise
  const second = worker.request('hosts.select', { hostIds: [] })
  await settle()
  finish.release()
  await Promise.all([first, second])
  assert.deepEqual(host.data().storage.selectedHosts, ['local'])
  for (const id of ['', '--pairing-code', 'bad\nname', 'unknown']) {
    const beforeInvalid = f.state.calls.length
    await assert.rejects(worker.request('hosts.select', { hostIds: [id] }))
    await assert.rejects(worker.request('item.show', { number: 14, hostId: id }))
    await assert.rejects(worker.request('item.snooze', { number: 14, hostId: id, until: 1 }))
    assert.equal(f.state.calls.length, beforeInvalid)
  }
  const before = f.state.calls.length
  const result = await worker.request('item.answer', { ...answer, hostId: remote })
  assert.equal(result.sent, false)
  assert.match(result.reason!, /Open chat/)
  assert.equal(f.state.calls.length, before)
})

test('activate matches only a complete unique remote bot home and classifies structured host failures', async () => {
  const f = fixture()
  const { worker, host } = await harness(f)
  const open = () => worker.request('chat.open', { hostId: remote, bot: 'CEO', chatId: 'chat:other' })
  host.respond('workspace.open', { opened: true })
  for (const rows of [
    [],
    [{ ...home, botHome: false }],
    [{ ...home, workspaceKind: 'git' }],
    [{ ...home, hostId: 'local' }],
    [{ ...home, bot: 'Other' }],
    [home, home],
    [{ ...home, worktreeId: 'folder:' }]
  ]) {
    f.state.rows = rows
    assert.equal((await open()).code, 'gone')
  }
  f.state.rows = [home]
  f.state.truncated = true
  assert.equal((await open()).opened, false)
  assert.equal(host.callsOf('workspace.open').length, 0)
  f.state.truncated = false
  assert.equal((await open()).opened, true)
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: home.worktreeId }])
  host.respond('workspace.open', () => {
    throw hostError('not_permitted', 'Restricted')
  })
  assert.equal((await open()).code, 'permission')
})

test('per-host baselines survive discovery errors, seed on recovery and reselection, and preserve same-name identities', async () => {
  const f = fixture()
  f.state.localOffline = true
  const { worker, host, poll } = await harness(f)
  await assert.rejects(poll())
  assert.equal(worker.posts.length, 0)
  f.state.localOffline = false
  await poll()
  assert.equal(host.callsOf('notifications.show').length, 0)
  const select = () => worker.request('hosts.select', { hostIds: ['local', remote] })
  const board = await select()
  assert.deepEqual(
    board.items.map((i) => i.key),
    ['14', 'rho:14']
  )
  const view = buildView(board, { bot: null, open: [], uncapped: [] })
  assert.deepEqual(
    view.bots.map((b) => b.avatar),
    ['local-mascot', null]
  )
  assert.equal(new Set(view.bots.map((b) => b.key)).size, 2)
  assert.match(view.headline!, /2 bots/)
  const seen = seedSeen(board, {})
  assert.equal(seen['rho:14'], 'q')
  assert.equal(seen['14'], 'q')
  assert.match((host.callsOf('statusBar.update').at(-1) as { tooltip: string }).tooltip, /2 bots/)
  assert.equal(board.items.find((i) => i.key === 'rho:14')?.answeredAt, 1)
  assert.equal(board.items.find((i) => i.key === '14')?.answeredAt, null)
  assert.equal(host.callsOf('notifications.show').length, 0)
  f.state.localOffline = true
  const failed = await poll()
  assert.equal(failed.items.find((i) => i.hostId === 'local')?.key, '14')
  f.state.localOffline = false
  f.state.discovery = async () => {
    throw new Error('temporary discovery failure')
  }
  const cached = await select()
  assert.match(cached.discoveryError!, /temporary discovery failure/)
  assert.deepEqual(cached.failures, [])
  const before = f.state.calls.length
  await worker.request('item.snooze', { hostId: remote, number: 14, until: null })
  assert.equal(f.state.calls.length, before)
  assert.equal(host.callsOf('notifications.show').length, 0)
  f.state.remoteNumbers.push(15)
  await select()
  assert.equal(host.callsOf('notifications.show').length, 1)
  await worker.request('hosts.select', { hostIds: ['local'] })
  await select()
  assert.equal(host.callsOf('notifications.show').length, 1)
  f.state.discovery = async () => {}
  f.state.environments = []
  const clean = await select()
  assert.deepEqual(clean.selectedHosts, ['local'])
  assert.deepEqual(host.data().storage.selectedHosts, ['local'])
})

test('storage read failure defaults to local and invalid remote bot names or cursors never reach the CLI', async () => {
  const f = fixture()
  const { worker } = await harness(f, (api) => {
    const get = api.storage.get.bind(api.storage)
    api.storage.get = (key) => (key === 'selectedHosts' ? Promise.reject(new Error('storage busy')) : get(key))
  })
  assert.deepEqual((await worker.request('board.load')).selectedHosts, ['local'])
  f.state.remoteBots.push({ name: '--pairing-code' }, { name: 'bad\u0007name' })
  f.state.cursor = '--environment=other'
  const board = await worker.request('hosts.select', { hostIds: [remote] })
  assert.equal(board.hosts.find((h) => h.id === remote)?.reachable, true)
  assert.equal(board.failures.length, 3)
  assert.ok(
    !f.state.calls
      .flat()
      .some((arg) => arg.includes('pairing-code') || arg.includes('bad\u0007') || arg.includes('environment=other'))
  )
  assert.equal(
    f.state.calls.filter((args) => argsFor(args, 'bot') === 'CEO' && argsFor(args, 'environment') === remote).length,
    1
  )
})

test('remote reads spend at most one host budget across batches and pages', async () => {
  let now = 1000
  const realNow = Date.now
  const timeouts: number[] = []
  try {
    Date.now = () => now
    await assert.rejects(
      loadHost({ id: remote, name: 'Rho' }, async (args, timeout) => {
        timeouts.push(timeout!)
        if (args[1] === 'list') return envelope({ bots: Array.from({ length: 12 }, (_, i) => ({ name: String(i) })) })
        now += timeout!
        throw new Error('timed out')
      })
    )
    assert.ok(now <= 15000)
    assert.deepEqual(timeouts, [8000, 8000, 6000])
  } finally {
    Date.now = realNow
  }
})

test('an unresponsive CLI cannot hold a host snapshot past its deadline', async () => {
  const hung = gate()
  const args: string[][] = []
  await assert.rejects(
    loadHost(
      { id: remote, name: 'Rho' },
      async (argv) => {
        args.push(argv)
        await hung.promise
        return envelope({ bots: [{ name: 'CEO' }] })
      },
      async () => ({}),
      10
    )
  )
  hung.release()
  await settle()
  assert.equal(args.length, 1)
})

test('a remote outage leaves local counts intact, then seeds existing items on its first successful read', async () => {
  const f = fixture()
  const { worker, host } = await harness(f)
  const choose = () => worker.request('hosts.select', { hostIds: ['local', remote] })
  f.state.beforeRemote = async () => {
    throw new Error('unreachable')
  }
  const offline = await choose()
  assert.deepEqual(
    offline.items.map((i) => i.key),
    ['14']
  )
  assert.equal(offline.hosts.find((h) => h.id === remote)?.reachable, false)
  assert.equal(offline.failures[0]?.hostId, remote)
  const partial = seedSeen(offline, {})
  f.state.beforeRemote = async () => {}
  const online = await choose()
  const seeded = seedSeen(online, partial)
  assert.equal(seeded['rho:14'], 'q')
  assert.equal(host.callsOf('notifications.show').length, 0)
  assert.equal((await worker.request('item.show', { number: 14, hostId: remote })).key, 'rho:14')
  f.state.cursor = 'next-page'
  await choose()
  assert.ok(
    f.state.calls.some((args) => argsFor(args, 'cursor') === 'next-page' && argsFor(args, 'environment') === remote)
  )
})

test('remote-only selection and its unread history survive a temporary discovery failure', async () => {
  const f = fixture()
  const { worker, host, poll } = await harness(f)
  await worker.request('hosts.select', { hostIds: [remote] })
  f.state.discovery = async () => {
    throw new Error('offline')
  }
  const board = await poll()
  assert.deepEqual(board.selectedHosts, [remote])
  assert.deepEqual(
    board.items.map((i) => i.key),
    ['rho:14']
  )
  assert.deepEqual(host.data().storage.selectedHosts, [remote])
  f.state.discovery = async () => {}
  await poll()
  assert.equal(host.callsOf('notifications.show').length, 0)
})

test('a late result from the previous selection cannot replace a newer read of the same remote host', async () => {
  const f = fixture()
  const start = gate(),
    release = gate()
  const run = f.runner
  let hold = true
  f.runner = async (args, timeout) => {
    const reply = await run(args, timeout)
    if (hold && args[2] === 'list' && argsFor(args, 'environment') === remote) {
      hold = false
      start.release()
      await release.promise
    }
    return reply
  }
  const { worker } = await harness(f)
  const select = () => worker.request('hosts.select', { hostIds: [remote] })
  const first = select()
  await start.promise
  await worker.request('hosts.select', { hostIds: ['local'] })
  f.state.remoteNumbers = [22]
  const latest = await select()
  assert.deepEqual(
    latest.items.map((i) => i.key),
    ['rho:22']
  )
  release.release()
  await first
  assert.deepEqual(
    (await worker.request('board.load')).items.map((i) => i.key),
    ['rho:22']
  )
})
