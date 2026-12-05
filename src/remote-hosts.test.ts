import { WebhookFailure } from './server/webhooks'
import { bridgeBoard, bridgeClosed, measureBridgePayload } from './server/bridge'
import { assert, test as registerTest, mountWorker, mockHost, hostError } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import activate, { loadHost, waitingOnYou } from './worker'
import { CommandError } from './server/exec'
import { hostPoller, serialQueue } from './server/polling'
import { closedQuery } from './server/closed'
import { item } from './test-fixtures'
import { isUnread, buildView, seedSeen, readSeen } from './web/view'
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

// Orca's test API has no timeout option. Bound scenarios that wait on an injected transport.
function test(name: string, run: () => unknown) {
  return registerTest(name, async () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Test timed out: ' + name)), 10000)
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  })
}
function fixture() {
  const state = {
    environments: [{ id: remote, name: 'Rho' }, null, 42, { id: '--pairing-code' }, { id: 'bad\nname' }] as unknown[],
    remoteBots: [{ name: 'CEO' }, { name: 'CEO' }, { name: 'other', server: 'other' }],
    discovery: async () => {},
    beforeRemote: async () => {},
    localOffline: false,
    localNumbers: [14],
    version: 1,
    remoteNumbers: [14],
    rows: [home] as unknown[],
    truncated: false,
    omitted: [] as string[],
    calls: [] as string[][],
    cursor: null as string | null
  }
  const runner = async (args: string[], timeout?: number, _signal?: AbortSignal) => {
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
          version: state.version,
          createdAt: 1,
          title: 'Decide',
          question: { eventId: 'q' }
        })),
        nextCursor: environment && !argsFor(args, 'cursor') ? state.cursor : null
      })
    }
    if (command === 'bot item' && args[2] === 'show')
      return envelope({
        item: { version: state.version, status: 'needs_you', owner: { name: 'CEO' }, question: { eventId: 'q' } }
      })
    if (command === 'worktree ps') {
      assert.equal(args[args.indexOf('--since') + 1], '30d')
      return envelope({
        worktrees: state.rows,
        truncated: state.truncated,
        hostScope: { omittedHostIds: state.omitted }
      })
    }
    if (command === 'orchestration send' && !args.includes('--on') && !environment) return envelope({ delivered: true })
    throw new Error('Unexpected CLI call ' + command)
  }
  return { state, runner }
}
type Setup = (api: OrcaWorkerApi) => void
async function harness(f: ReturnType<typeof fixture>, setup?: Setup, options: Parameters<typeof activate>[1] = {}) {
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
  let dispose!: () => void
  let poll!: () => Promise<Board>
  const worker = await mountWorker(
    {
      default: (api) => {
        api = {
          ...api,
          panels: { ...api.panels },
          secrets: { ...api.secrets },
          settings: { ...api.settings },
          events: { ...api.events },
          storage: { ...api.storage }
        }
        setup?.(api)
        const idle = () => undefined
        const mounted = activate(api, {
          runner: f.runner,
          avatars: async () => ({ CEO: 'local-mascot' }),
          interval: idle as unknown as typeof setInterval,
          later: idle as unknown as typeof setTimeout,
          ...options
        })
        poll = mounted.refresh
        dispose = mounted.dispose
      }
    },
    { host }
  )
  return { worker, host, poll, dispose }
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
  let childSignal: AbortSignal | undefined
  await assert.rejects(
    loadHost(
      { id: remote, name: 'Rho' },
      async (argv, _timeout, signal) => {
        childSignal = signal
        args.push(argv)
        await hung.promise
        return envelope({ bots: [{ name: 'CEO' }] })
      },
      async () => ({}),
      10
    )
  )
  assert.equal(childSignal?.aborted, true)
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
  let oldSignal: AbortSignal | undefined
  f.runner = async (args, timeout, signal) => {
    const reply = await run(args, timeout)
    if (hold && args[2] === 'list' && argsFor(args, 'environment') === remote) {
      hold = false
      oldSignal = signal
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
  assert.equal(oldSignal?.aborted, true)
  f.state.remoteNumbers = [22]
  const count = f.state.calls.filter((args) => argsFor(args, 'environment') === remote).length
  const newRead = select()
  await settle()
  assert.equal(f.state.calls.filter((args) => argsFor(args, 'environment') === remote).length, count)
  release.release()
  const latest = await newRead
  assert.deepEqual(
    latest.items.map((i) => i.key),
    ['rho:22']
  )
  await first
  await worker.request('item.snooze', { number: 22, hostId: remote, until: null })
  assert.deepEqual(
    (await worker.request('board.load')).items.map((i) => i.key),
    ['rho:22']
  )
})

test('late successes cannot restore a discarded snapshot on a storage-only publication', async () => {
  let saved: string[] = ['rho'],
    iteration = 0
  const start = gate(),
    finish = gate()
  let board!: Board
  const poll = hostPoller(
    {
      get: async () => saved,
      set: async (_, ids) => {
        saved = ids as string[]
      }
    },
    async () => [
      { id: 'local', name: 'Local' },
      { id: remote, name: remote }
    ],
    async (h) => {
      const number = ++iteration
      if (number === 1) {
        start.release()
        await finish.promise
      }
      return { items: [item({ number, hostId: h.id })], avatars: {}, failures: [] }
    },
    async (b) => {
      board = b
    },
    () => {},
    () => {}
  )
  const old = poll.refresh()
  await start.promise
  await poll.select(['local'])
  await poll.select([remote])
  finish.release()
  await old
  await poll.emit()
  assert.deepEqual(
    board.items.map((i) => i.number),
    [3]
  )
})

test('a rejected queue operation does not poison its successor', async () => {
  const write = serialQueue()
  const bad = write(async () => {
    throw new Error('busy')
  })
  const good = write(async () => 42)
  await assert.rejects(bad)
  assert.equal(await good, 42)
})

test('a recovered host notifies only arrivals during its outage, and reselecting seeds it again', async () => {
  const f = fixture()
  const { worker, host } = await harness(f)
  const select = () => worker.request('hosts.select', { hostIds: ['local', remote] })
  await select()
  f.state.localOffline = true
  f.state.beforeRemote = async () => {
    throw new Error('offline')
  }
  await select()
  f.state.localOffline = false
  f.state.beforeRemote = async () => {}
  f.state.localNumbers.push(15)
  f.state.remoteNumbers.push(16)
  await select()
  const notes = host.callsOf('notifications.show') as { body: string }[]
  assert.deepEqual(notes.map((n) => n.body.split(' ')[0]).sort(), ['15', '16'])
  await worker.request('hosts.select', { hostIds: ['local'] })
  f.state.remoteNumbers.push(17)
  await select()
  assert.equal(host.callsOf('notifications.show').length, 2)
})

test('a broken or capped sibling bot does not disable notifications or unread dots', async () => {
  for (const capped of [false, true]) {
    const f = fixture(),
      run = f.runner
    f.state.remoteBots.push({ name: 'BAD' })
    f.runner = async (args, ...rest) => {
      if (argsFor(args, 'bot') === 'BAD') {
        if (!capped) throw new Error('bad bot')
        return envelope({
          items: Array.from({ length: 100 }, (_, i) => ({
            number: 1000 + i,
            status: 'planned',
            createdAt: 1,
            title: 'Capped'
          })),
          nextCursor: 'more'
        })
      }
      return run(args, ...rest)
    }
    const { worker, host } = await harness(f)
    const select = () => worker.request('hosts.select', { hostIds: [remote] })
    const partial = await select(),
      seen = seedSeen(partial, {})
    assert.equal(seen['rho:14'], 'q')
    f.state.remoteNumbers.push(15)
    const next = await select()
    assert.equal(seedSeen(next, seen)['rho:15'], undefined)
    assert.equal(host.callsOf('notifications.show').length, 1)
  }
})

test('selection and pruning survive read-only storage, and a failed new selection never returns the previous board', async () => {
  const f = fixture()
  const { worker, host } = await harness(f, (api) => {
    const get = api.storage.get
    api.storage.get = async (key) => (key === 'selectedHosts' ? ['removed'] : get(key))
    api.storage.set = async () => {
      throw new Error('read-only')
    }
  })
  assert.deepEqual((await worker.request('board.load')).selectedHosts, ['local'])
  assert.ok(!host.callsOf('statusBar.update').some((line) => (line as { text: string }).text === 'Bots !'))
  assert.deepEqual((await worker.request('hosts.select', { hostIds: [remote] })).selectedHosts, [remote])
  f.state.localOffline = true
  await assert.rejects(worker.request('hosts.select', { hostIds: ['local'] }))
  await assert.rejects(worker.request('board.load'))
  f.state.localOffline = false
  assert.deepEqual(
    (await worker.request('board.load')).items.map((i) => i.key),
    ['14']
  )
})

test('discovery failure reports an unknown remote count on cold start and expires a previously reachable server', async () => {
  const f = fixture()
  f.state.discovery = async () => {
    throw new Error('offline')
  }
  const { worker, host, poll } = await harness(f, (api) => {
    const get = api.storage.get
    api.storage.get = async (key) => (key === 'selectedHosts' ? [remote] : get(key))
  })
  const cold = await worker.request('board.load')
  assert.equal(cold.hosts.find((h) => h.id === remote)?.reachable, false)
  assert.equal((host.callsOf('statusBar.update').at(-1) as { text: string }).text, 'Bots !')
  f.state.discovery = async () => {}
  await poll()
  f.state.discovery = async () => {
    throw new Error('offline')
  }
  const clock = Date.now,
    then = clock()
  try {
    Date.now = () => then + 100_000
    const stale = await poll()
    assert.equal(stale.hosts.find((h) => h.id === remote)?.reachable, false)
    assert.equal((host.callsOf('statusBar.update').at(-1) as { text: string }).text, 'Bots !')
  } finally {
    Date.now = clock
  }
})

test('a successful empty local read keeps a partial count while the selected remote is pending or undiscovered', async () => {
  const f = fixture()
  const discovery = gate()
  f.state.localNumbers = []
  f.state.discovery = async () => {
    await discovery.promise
    throw new Error('offline')
  }
  const { host, worker } = await harness(f, (api) => {
    const get = api.storage.get
    api.storage.get = async (key) => (key === 'selectedHosts' ? ['local', remote] : get(key))
  })
  await worker.request('board.load')
  const status = () => host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  assert.equal(status().text, '0+ need you · 0+ active')
  assert.match(status().tooltip, /incomplete/)
  discovery.release()
  await settle()
  assert.equal(status().text, '0+ need you · 0+ active')
  assert.match(status().tooltip, /incomplete/)
})

test('periodic local polls reuse the catalog and storage-only posts cannot extend board freshness', async () => {
  const f = fixture(),
    { worker, host, poll } = await harness(f)
  await worker.request('board.load')
  await settle()
  const discoveries = () => f.state.calls.filter((args) => args[0] === 'environment').length
  const count = discoveries(),
    posts = host.callsOf('statusBar.update').length
  const board = await poll()
  assert.equal(discoveries(), count)
  assert.equal(host.callsOf('statusBar.update').length, posts)
  const clock = Date.now
  try {
    Date.now = () => board.loadedAt + 14_000
    const snoozed = await worker.request('item.snooze', { number: 14, until: null })
    assert.equal(snoozed.loadedAt, board.loadedAt)
    Date.now = () => board.loadedAt + 16_000
    f.state.localNumbers.push(15)
    assert.equal((await worker.request('board.load')).items.length, 2)
  } finally {
    Date.now = clock
  }
  await worker.request('board.load', { refresh: true })
  await settle()
  assert.equal(discoveries(), count + 1)
})

test('local writes proceed during another answer and merge receipts despite an initial storage read failure', async () => {
  const f = fixture(),
    run = f.runner,
    started = gate(),
    release = gate()
  f.runner = async (args, ...rest) => {
    if (args[1] === 'send' && args[args.indexOf('--item') + 1] === '14') {
      started.release()
      await release.promise
    }
    return run(args, ...rest)
  }
  let fail = false
  f.state.localNumbers = [14, 15, 16]
  const { worker, host } = await harness(f, (api) => {
    const get = api.storage.get
    api.storage.get = async (key) => {
      if (key === 'answers' && fail) {
        fail = false
        throw new Error('busy')
      }
      return get(key)
    }
  })
  await worker.request('board.load')
  await settle()
  fail = true
  const first = worker.request('item.answer', answer)
  await started.promise
  try {
    assert.equal((await worker.request('item.answer', answer)).sent, false)
    assert.equal((await worker.request('item.answer', { ...answer, number: 15 })).sent, true)
    await worker.request('item.snooze', { number: 16, until: Date.now() + 60000 })
  } finally {
    release.release()
  }
  assert.equal((await first).sent, true)
  const receipts = host.data().storage.answers as Record<string, { question: string }>
  assert.equal(receipts['14'].question, 'q')
  assert.equal(receipts['15'].question, 'q')
})

test('a confirmed answer survives receipt storage errors without replacing unread receipts or resending', async () => {
  const f = fixture()
  f.state.localNumbers = [14, 15, 16]
  let readFails = false,
    writeFails = false
  const { worker, host } = await harness(f, (api) => {
    const { get, set } = api.storage
    api.storage.get = async (key) => {
      if (key === 'answers' && readFails) throw new Error('unreadable')
      return get(key)
    }
    api.storage.set = async (key, value) => {
      if (key === 'answers' && writeFails) throw new Error('read only')
      return set(key, value)
    }
  })
  await worker.request('board.load')
  readFails = true
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  assert.equal((await worker.request('item.answer', answer)).sent, false)
  readFails = false
  writeFails = true
  assert.equal((await worker.request('item.answer', { ...answer, number: 15 })).sent, true)
  assert.equal((await worker.request('item.answer', { ...answer, number: 15 })).sent, false)
  writeFails = false
  assert.equal((await worker.request('item.answer', { ...answer, number: 16 })).sent, true)
  const receipts = host.data().storage.answers as Record<string, { question: string }>
  for (const key of ['14', '15', '16', 'rho:14']) assert.equal(receipts[key].question, 'q')
})

test('matching receipts survive cleanup while a changed question loses its stale receipt', async () => {
  const f = fixture()
  f.state.localNumbers = [14, 15, 16]
  const { worker, host } = await harness(f, (api) => {
    void api.storage.set('answers', { '15': { question: 'q', at: 1 }, '16': { question: 'old', at: 1 } })
  })
  await worker.request('board.load')
  await worker.request('item.answer', answer)
  const receipts = host.data().storage.answers as Record<string, unknown>
  assert.ok(receipts['15'])
  assert.equal(receipts['16'], undefined)
})

test('remote open distinguishes omitted hosts, permissions and connection refusal', async () => {
  const f = fixture(),
    run = f.runner
  let cliError: Error | undefined
  f.runner = async (args, ...rest) => {
    if (args[0] === 'worktree' && cliError) throw cliError
    return run(args, ...rest)
  }
  const { worker, host } = await harness(f)
  const open = () => worker.request('chat.open', { hostId: remote, bot: 'CEO' })
  f.state.omitted = ['runtime:rho']
  assert.match((await open()).reason!, /connect/)
  assert.equal(host.callsOf('workspace.open').length, 0)
  f.state.omitted = []
  cliError = new CommandError('Restricted', { errorCode: 'capability_denied' })
  assert.equal((await open()).code, 'permission')
  cliError = undefined
  for (const [code, message, want] of [
    ['consent_required', 'Restricted', 'permission'],
    ['action_failed', 'Permission denied', 'permission'],
    ['action_failed', 'Accès refusé', 'permission'],
    ['action_failed', 'acces refuse', 'permission'],
    ['unavailable', 'ECONNREFUSED: connection refused', 'cli_error']
  ]) {
    host.respond('workspace.open', () => {
      throw hostError(code, message)
    })
    assert.equal((await open()).code, want)
  }
})

test('a saved empty local seen store keeps its meaning and a removed remote reseeds after registration', async () => {
  const f = fixture(),
    { worker } = await harness(f)
  const local = await worker.request('board.load')
  assert.equal(seedSeen(local, readSeen({}))['14'], undefined)
  assert.equal(seedSeen(local, readSeen(null))['14'], 'q')
  const choose = () => worker.request('hosts.select', { hostIds: ['local', remote] })
  const seen = seedSeen(await choose(), {})
  f.state.environments = []
  const pruned = seedSeen(await choose(), seen)
  assert.equal(pruned['seen-host:rho:seeded'], 'inactive')
  f.state.environments = [{ id: remote, name: 'Rho' }]
  await worker.request('board.load', { refresh: true })
  await settle()
  f.state.remoteNumbers.push(17)
  assert.equal(seedSeen(await choose(), pruned)['rho:17'], 'q')
})

test('local selection finishes while a remote selection is validating against stalled discovery', async () => {
  const f = fixture(),
    discovering = gate(),
    finish = gate()
  f.state.discovery = async () => {
    discovering.release()
    await finish.promise
  }
  const { worker } = await harness(f)
  const remoteChoice = worker.request('hosts.select', { hostIds: [remote] })
  await discovering.promise
  const board = await worker.request('hosts.select', { hostIds: ['local'] })
  assert.deepEqual(board.selectedHosts, ['local'])
  finish.release()
  await remoteChoice
  assert.deepEqual((await worker.request('board.load')).selectedHosts, ['local'])
})

test('an arrival is delivered even when selection changes while its status-bar update is pending', async () => {
  const f = fixture(),
    started = gate(),
    release = gate()
  const { worker, host, poll } = await harness(f)
  await poll()
  await settle()
  host.respond('statusBar.update', async ({ text }: { text: string }) => {
    if (text === '2 need you · 0 active') {
      started.release()
      await release.promise
    }
    return {}
  })
  f.state.localNumbers.push(15)
  const read = poll()
  await started.promise
  const selected = worker.request('hosts.select', { hostIds: ['local'] })
  await settle()
  release.release()
  await Promise.all([read, selected])
  const notes = host.callsOf('notifications.show') as { body: string }[]
  assert.equal(notes.length, 1)
  assert.match(notes[0]!.body, /^15 /)
})

async function seedHarness(id: string, initialB?: number[] | 'offline') {
  const lists: Record<string, number[] | 'offline'> = { A: [] }
  if (initialB !== undefined) lists.B = initialB
  const f = fixture(),
    run = f.runner
  f.runner = async (args, ...rest) => {
    if (args[0] === 'bot' && args[1] === 'list') return envelope({ bots: Object.keys(lists).map((name) => ({ name })) })
    const bot = argsFor(args, 'bot')
    if (!bot) return run(args, ...rest)
    const numbers = lists[bot]
    if (numbers === 'offline') throw new Error('offline')
    const offset = Number(argsFor(args, 'cursor') ?? 0)
    return envelope({
      items: numbers.slice(offset, offset + 100).map((number) => ({
        number,
        status: 'needs_you',
        createdAt: 1,
        title: 'Decision',
        question: { eventId: 'q' + number }
      })),
      nextCursor: offset + 100 < numbers.length ? String(offset + 100) : null
    })
  }
  const { worker, host } = await harness(f, (api) => {
    const get = api.storage.get
    api.storage.get = async (key) => (key === 'selectedHosts' ? [id] : get(key))
  })
  const read = () => worker.request('hosts.select', { hostIds: [id] })
  const notes = () => (host.callsOf('notifications.show') as { body: string }[]).map((note) => note.body)
  return { lists, read, notes }
}

test('a new bot on a seeded host notifies and stays unread even if the panel missed its empty roster entry', async () => {
  for (const id of ['local', remote])
    for (const emptyFirst of [false, true]) {
      const { lists, read, notes } = await seedHarness(id)
      const saved = seedSeen(await read(), {})
      if (emptyFirst) {
        lists.B = []
        await read()
      }
      lists.B = [50]
      const board = await read()
      const seen = seedSeen(board, readSeen(saved))
      assert.deepEqual(notes(), ['50 Decision'])
      assert.equal(isUnread(board.items[0], seen, Date.now()), true)
    }
})

test('a continuously capped bot seeds visible items once and keeps new and previously unread questions', async () => {
  for (const id of ['local', remote]) {
    const numbers = Array.from({ length: 501 }, (_, index) => 50 + index)
    const { lists, read, notes } = await seedHarness(id, numbers)
    const first = await read()
    assert.equal(first.items.length, 500)
    assert.equal(first.failures[0].bot, 'B')
    const seeded = seedSeen(first, {})
    const question50 = first.items.find((row) => row.number === 50)!
    assert.equal(isUnread(question50, seeded, Date.now()), false)
    const existing = readSeen(id === 'local' ? { '9': 'q9' } : { ['seen-host:' + id + ':seeded']: '2' })
    assert.equal(isUnread(question50, seedSeen(first, existing), Date.now()), true)
    lists.B = [49, ...numbers]
    const next = await read()
    assert.equal(next.items.length, 500)
    assert.equal(next.failures[0].bot, 'B')
    const seen = seedSeen(next, seeded)
    assert.deepEqual(
      next.items.filter((row) => isUnread(row, seen, Date.now())).map((row) => row.number),
      [49]
    )
    assert.deepEqual(notes(), ['49 Decision'])
  }
})

test('only a bot that missed the initial baseline seeds on recovery, without marking its sibling read', async () => {
  for (const id of ['local', remote]) {
    const { lists, read, notes } = await seedHarness(id, 'offline')
    let seen = seedSeen(await read(), {})
    lists.A = [51]
    lists.B = [50]
    const recovery = await read()
    const b = recovery.items.find((row) => row.bot === 'B')!
    // The panel may render the recovery board before the seed effect commits.
    assert.equal(isUnread(b, seen, Date.now()), false)
    seen = seedSeen(recovery, seen)
    assert.equal(seen[b.key], 'q50')
    assert.deepEqual(
      recovery.items.filter((row) => isUnread(row, seen, Date.now())).map((row) => row.number),
      [51]
    )
    assert.deepEqual(notes(), ['51 Decision'])
    lists.B = 'offline'
    seen = seedSeen(await read(), seen)
    lists.B = [50, 52]
    const next = await read()
    assert.equal(
      isUnread(
        next.items.find((row) => row.number === 52)!,
        seedSeen(next, seen),
        Date.now()
      ),
      true
    )
    assert.deepEqual(notes(), ['51 Decision', '52 Decision'])
  }
})

test('legacy numeric local history preserves an unread question across the first failed bot read', async () => {
  const { lists, read, notes } = await seedHarness('local', 'offline')
  const seen = seedSeen(await read(), readSeen({ '9': 'q9' }))
  lists.B = [50]
  const recovered = await read()
  const restored = seedSeen(recovered, readSeen(seen))
  assert.equal(restored['9'], 'q9')
  assert.equal(restored['50'], undefined)
  assert.equal(isUnread(recovered.items[0], restored, Date.now()), true)
  assert.equal(notes().length, 0)
})

test('two simultaneous board reads share one local CLI read in the same generation', async () => {
  const f = fixture(),
    run = f.runner,
    started = gate(),
    finish = gate()
  let count = 0
  f.runner = async (args, ...rest) => {
    if (args[0] === 'bot' && args[1] === 'list') {
      count++
      started.release()
      await finish.promise
    }
    return run(args, ...rest)
  }
  const { worker } = await harness(f)
  await started.promise
  const reads = [worker.request('board.load'), worker.request('board.load', { refresh: true })]
  await settle()
  finish.release()
  await Promise.all(reads)
  assert.equal(count, 1)
})

test('a cancelled generation waiting for the previous transport never launches its remote CLI', async () => {
  const f = fixture(),
    run = f.runner,
    started = gate(),
    finish = gate()
  let remoteCalls = 0
  f.runner = async (args, ...rest) => {
    if (args[1] === 'list' && argsFor(args, 'environment') === remote) {
      remoteCalls++
      started.release()
      await finish.promise
    }
    return run(args, ...rest)
  }
  const { worker, host } = await harness(f)
  const choose = (id: string) => worker.request('hosts.select', { hostIds: [id] })
  const old = choose(remote)
  await started.promise
  await choose('local')
  const queued = choose(remote)
  await settle()
  assert.deepEqual(host.data().storage.selectedHosts, [remote])
  await choose('local')
  finish.release()
  await Promise.all([old, queued])
  assert.equal(remoteCalls, 1)
})

test('an invalid request during remote validation cannot cancel that valid choice', async () => {
  const f = fixture(),
    started = gate(),
    finish = gate()
  f.state.discovery = async () => {
    started.release()
    await finish.promise
  }
  const { worker } = await harness(f)
  const valid = worker.request('hosts.select', { hostIds: [remote] })
  await started.promise
  const invalid = assert.rejects(worker.request('hosts.select', { hostIds: ['unknown'] }))
  await settle()
  finish.release()
  await invalid
  assert.deepEqual((await valid).selectedHosts, [remote])
})

test('local-only counts ignore discovery outages and report a failed local read first', async () => {
  const f = fixture()
  f.state.localNumbers = []
  f.state.discovery = async () => {
    throw new Error('directory down')
  }
  const { worker, host, poll } = await harness(f)
  await worker.request('board.load')
  await settle()
  const status = () => host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  assert.equal(status().text, '0 need you · 0 active')
  assert.match(status().tooltip, /nothing needs you$/)
  f.state.localOffline = true
  await poll()
  assert.equal(status().text, 'Bots !')
  assert.match(status().tooltip, /local offline/)
})

test('status distinguishes a whole host from a bot and keeps discovery diagnostics on their own line', async () => {
  const f = fixture(),
    run = f.runner
  let botError = false
  f.runner = async (args, ...rest) => {
    if (botError && argsFor(args, 'bot') === 'CEO' && !argsFor(args, 'environment')) throw new Error('bot error')
    return run(args, ...rest)
  }
  const { worker, host } = await harness(f)
  const choose = () => worker.request('hosts.select', { hostIds: ['local', remote] })
  await choose()
  f.state.beforeRemote = async () => {
    throw new Error('connection')
  }
  f.state.discovery = async () => {
    throw new Error('directory down')
  }
  botError = true
  await choose()
  const line = host.callsOf('statusBar.update').at(-1) as { tooltip: string }
  assert.match(line.tooltip, /Server Rho/)
  assert.match(line.tooltip, /CEO/)
  assert.ok(!line.tooltip.includes('Server CEO'))
  assert.match(line.tooltip, /\nCould not refresh the list of Orca servers \(directory down\)\.$/)
  f.state.localOffline = true
  await choose()
  const failed = host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  assert.equal(failed.text, 'Bots !')
  assert.match(failed.tooltip, /local offline[\s\S]*connection[\s\S]*directory down/)
})

test('a saved receipt still blocks resend during a read outage, and the same item accepts its next question', async () => {
  const f = fixture(),
    run = f.runner
  let question = 'q',
    fail = false
  f.runner = async (args, ...rest) =>
    args[2] === 'show'
      ? envelope({ item: { status: 'needs_you', owner: { name: 'CEO' }, question: { eventId: question } } })
      : run(args, ...rest)
  const { worker } = await harness(f, (api) => {
    const get = api.storage.get
    api.storage.get = async (key) => {
      if (fail && key === 'answers') throw new Error('temporary')
      return get(key)
    }
  })
  await worker.request('board.load')
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  fail = true
  assert.equal((await worker.request('item.answer', answer)).sent, false)
  assert.equal(f.state.calls.filter((args) => args[1] === 'send').length, 1)
  question = 'q2'
  assert.equal((await worker.request('item.answer', { ...answer, expectedQuestionEventId: question })).sent, true)
})

test('remote-only seen storage seeds local on first selection', async () => {
  const f = fixture(),
    { worker } = await harness(f)
  const remoteSeen = seedSeen(await worker.request('hosts.select', { hostIds: [remote] }), {})
  const restored = readSeen(remoteSeen)
  assert.equal(restored['seen-host:local:seeded'], undefined)
  assert.equal(seedSeen(await worker.request('hosts.select', { hostIds: ['local'] }), restored)['14'], 'q')
})

test('storage-only publication evaluates Orca snooze expiry at the current time on both sides', async () => {
  const f = fixture(),
    run = f.runner
  const deadline = Date.now() + 120000
  f.runner = async (args, ...rest) => {
    if (args[2] === 'list')
      return envelope({
        items: [{ number: 14, status: 'needs_you', title: 'Decision', snoozedUntil: deadline, createdAt: 1 }]
      })
    return run(args, ...rest)
  }
  const { worker, host } = await harness(f)
  const before = await worker.request('board.load')
  assert.equal(before.items[0].snoozedUntil, deadline)
  const now = Date.now
  try {
    Date.now = () => deadline + 1
    const after = await worker.request('item.snooze', { number: 15, until: null })
    assert.equal(after.loadedAt, before.loadedAt)
    assert.equal(waitingOnYou(after, Date.now()).length, 1)
    assert.equal((host.callsOf('statusBar.update').at(-1) as { text: string }).text, '1 needs you · 0 active')
    const view = buildView(after, { bot: null, open: [], uncapped: [] })
    assert.deepEqual(
      view.groups.map((g) => g.status),
      ['needs_you']
    )
    assert.equal(view.bots[0].needsYou, 1)
  } finally {
    Date.now = now
  }
})

for (const scenario of [
  'fresh',
  'stale',
  'board version',
  'panel version',
  'refresh',
  'selection',
  'question'
] as const)
  test('local answer preflight: ' + scenario, async () => {
    const f = fixture()
    const { worker, poll } = await harness(f)
    await worker.request('board.load')
    const original = Date.now
    let now = original()
    Date.now = () => now
    try {
      await worker.request('item.show', { number: 14 })
      now += scenario === 'stale' ? 15001 : 15000
      if (scenario === 'board version') {
        f.state.version++
        await poll()
      }
      if (scenario === 'refresh') await worker.request('board.load', { refresh: true })
      if (scenario === 'selection') await worker.request('hosts.select', { hostIds: ['local', remote] })
      const result = await worker.request('item.answer', {
        ...answer,
        expectedVersion: scenario === 'panel version' ? 0 : 1,
        expectedQuestionEventId: scenario === 'question' ? 'old' : 'q'
      })
      assert.equal(result.sent, scenario !== 'question')
      const shows = () => f.state.calls.filter((args) => args[2] === 'show').length
      assert.equal(shows(), scenario === 'fresh' ? 1 : 2)
      const before = shows()
      await worker.request('item.answer', { ...answer, expectedVersion: 1 })
      assert.equal(shows(), before + 1)
    } finally {
      Date.now = original
    }
  })

test('a failed handoff consumes the cached preflight before a retry', async () => {
  const f = fixture()
  const run = f.runner
  let fail = true
  f.runner = async (args, ...rest) => {
    if (fail && args[0] === 'orchestration') throw new Error('send failed')
    return run(args, ...rest)
  }
  const { worker } = await harness(f)
  await worker.request('board.load')
  await worker.request('item.show', { number: 14 })
  const attempt = () => worker.request('item.answer', { ...answer, expectedVersion: 1 })
  assert.equal((await attempt()).sent, false)
  fail = false
  assert.equal((await attempt()).sent, true)
  assert.equal(f.state.calls.filter((args) => args[2] === 'show').length, 2)
})

for (const collision of ['refresh', 'answer'] as const)
  test('a late item.show cannot restore a preflight invalidated by ' + collision, async () => {
    const f = fixture(),
      run = f.runner,
      started = gate(),
      release = gate()
    let shows = 0
    f.runner = async (args, ...rest) => {
      if (args[2] === 'show' && ++shows === 1) {
        started.release()
        await release.promise
      }
      return run(args, ...rest)
    }
    const { worker } = await harness(f)
    await worker.request('board.load')
    const showing = worker.request('item.show', { number: 14 })
    await started.promise
    const send = () => worker.request('item.answer', { ...answer, expectedVersion: 1 })
    try {
      if (collision === 'answer') assert.equal((await send()).sent, true)
      else await worker.request('board.load', { refresh: true })
    } finally {
      release.release()
    }
    await showing
    const before = shows
    assert.equal((await send()).sent, collision === 'refresh')
    assert.equal(shows, before + 1)
  })

for (const failedBot of ['CEO', 'Other'])
  test('a partial poll only invalidates snapshots of the affected bot: ' + failedBot, async () => {
    const f = fixture(),
      run = f.runner
    let partial = false
    f.runner = async (args, ...rest) => {
      if (args[0] === 'bot' && args[1] === 'list') return envelope({ bots: [{ name: 'CEO' }, { name: 'Other' }] })
      if (args[2] === 'list') {
        const bot = argsFor(args, 'bot')
        if (bot === 'Other' && partial && failedBot === bot) throw new Error('unavailable')
        if (bot === 'Other') return envelope({ items: [] })
        if (partial && failedBot === bot) {
          const raw = JSON.parse(await run(args, ...rest))
          raw.result.nextCursor = 'more'
          return JSON.stringify(raw)
        }
      }
      return run(args, ...rest)
    }
    const { worker, poll } = await harness(f)
    await worker.request('board.load')
    await worker.request('item.show', { number: 14 })
    partial = true
    const board = await poll()
    assert.equal(board.failures[0]?.bot, failedBot)
    assert.equal(board.items[0]?.number, 14)
    partial = false
    await poll()
    assert.equal((await worker.request('item.answer', { ...answer, expectedVersion: 1 })).sent, true)
    assert.equal(f.state.calls.filter((args) => args[2] === 'show').length, failedBot === 'CEO' ? 2 : 1)
  })

test('same-name local and remote bots deliver answers to their own saved endpoints and publish safe receipts', async () => {
  const f = fixture()
  f.state.remoteNumbers = [15]
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const { worker, poll } = await harness(f, undefined, {
    request: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      return new Response(null, { status: 204 })
    }
  })
  await poll()
  await worker.request('hosts.select', { hostIds: ['local', remote] })
  for (const [hostId, number] of [
    ['local', 14],
    [remote, 15]
  ] as const) {
    const url = 'https://example.org/secret-' + hostId
    const board = await worker.request('webhook.save', { hostId, bot: 'CEO', url })
    assert.ok(!JSON.stringify(board).includes('secret-'))
    assert.equal(board.items.find((i) => i.hostId === hostId)?.webhookConfigured, true)
    assert.equal(board.webhooks?.find((w) => w.hostId === hostId)?.preview, 'https://example.org/…')
    assert.equal((await worker.request('item.answer', { ...answer, hostId, number })).sent, true)
    assert.equal(calls.at(-1)?.url, url)
    assert.equal(calls.at(-1)?.body.host_id, hostId)
    await settle()
    assert.ok(
      (await worker.request('board.load')).pendingActions?.some((a) => a.hostId === hostId && a.itemNumber === number)
    )
  }
  assert.ok(!f.state.calls.some((a) => a[0] === 'orchestration'))
  const action = await worker.request('item.action', {
    hostId: remote,
    bot: 'CEO',
    number: 15,
    action: 'comment',
    text: 'hello'
  })
  assert.equal(action.sent, true)
  assert.equal(calls.at(-1)?.url, 'https://example.org/secret-' + remote)
  assert.equal(calls.at(-1)?.body.action, 'comment')
  f.state.version++
  assert.equal((await poll()).pendingActions?.length, 0)
  await worker.request('webhook.save', { hostId: remote, bot: 'CEO', url: '' })
  assert.equal((await worker.request('item.answer', { ...answer, hostId: remote, number: 15 })).sent, false)
})

test('closed history stays separate while counts, worker links and the interval update live', async () => {
  const f = fixture(),
    run = f.runner
  const delays: number[] = [],
    canceled: number[] = []
  let change!: (event: { key: string }) => void
  let seconds = 45,
    lang = 'en',
    closed = false
  f.runner = async (args, ...rest) => {
    if (args[2] === 'list') {
      assert.ok(!args.includes('--all'))
      return envelope({
        items: [
          {
            number: 14,
            title: 'Asking',
            status: 'needs_you',
            question: { decisions: ['First', 'Second'].map((question) => ({ question, replies: [] })) }
          },
          {
            number: 15,
            title: 'Working',
            status: 'in_progress',
            links: [
              { kind: 'dispatch', ref: 'old-step', latest: 'worker-id', title: 'Review', state: 'working' },
              { kind: 'dispatch', ref: 'worker-id', title: 'Review', state: 'working' }
            ]
          },
          ...(closed
            ? [
                {
                  number: 16,
                  title: 'Finished',
                  status: 'done',
                  closeNote: 'shipped',
                  lastActivityAt: 42,
                  closedAt: 40,
                  lastEventId: 'e42'
                }
              ]
            : [])
        ]
      })
    }
    return run(args, ...rest)
  }
  const { poll, host, worker } = await harness(
    f,
    (api) => {
      Object.assign(api.settings, {
        get: async (k: string) => (k === 'language' ? lang : seconds),
        onDidChange: (fn: typeof change) => {
          change = fn
          return { dispose() {} }
        }
      })
    },
    {
      cancelInterval: (id) => {
        if (id) canceled.push(Number(id))
      },
      interval: ((fn: () => void, ms: number) => {
        delays.push(ms)
        return delays.length
      }) as unknown as typeof setInterval
    }
  )
  await poll()
  closed = true
  const board = await poll()
  assert.deepEqual(board.counts, { needsYou: 1, inProgress: 1, waiting: 0, planned: 0, open: 2, done: 0, canceled: 0 })
  const seen = seedSeen(board, {})
  assert.ok(seen['14'])
  assert.equal(seen['16'], undefined)
  const page = await worker.request('items.closed', {})
  assert.equal(page.items[0]?.closeNote, 'shipped')
  assert.equal(page.items[0]?.lastActivityAt, 42)
  assert.equal(page.items[0]?.closedAt, 40)
  assert.equal(board.items.length, 2)
  assert.equal(board.items[0]?.decisions?.length, 2)
  assert.deepEqual(board.items[1]?.workers, [{ id: 'worker-id', title: 'Review', state: 'working' }])
  assert.equal(board.items[1]?.runningWorkerCount, 1)
  assert.equal(host.callsOf('notifications.show').length, 0)
  const status = () => (host.callsOf('statusBar.update').at(-1) as { text: string }).text
  assert.equal(status(), '1 needs you · 1 active')
  await worker.request('item.snooze', { number: 15, until: Date.now() + 60000 })
  assert.equal(status(), '1 needs you · 0 active')
  await worker.request('item.snooze', { number: 15, until: null })
  assert.equal(board.pollIntervalSec, 45)
  lang = 'ko'
  seconds = 3
  change({ key: 'pollIntervalSec' })
  await settle()
  assert.equal((await poll()).pollIntervalSec, 5)
  assert.equal(status(), '답변 필요 1 · 진행 중 1')
  lang = 'fr'
  seconds = 350
  change({ key: 'language' })
  await settle()
  assert.equal((await poll()).pollIntervalSec, 300)
  assert.equal(status(), 'À traiter 1 · En cours 1')
  assert.deepEqual(delays, [45000, 5000, 300000])
  assert.deepEqual(canceled, [1, 2])
})

test('authoritative webhook answers use the detail version and preserve selected and typed pairs', async () => {
  const f = fixture(),
    base = f.runner
  f.state.remoteNumbers = [15]
  let event = 'q',
    status = 'needs_you'
  f.runner = async (args, ...rest) =>
    args[2] === 'show'
      ? envelope({
          item: {
            owner: { name: 'CEO' },
            uid: 'uid',
            status,
            version: 3,
            lastEventId: 'e3',
            question: { eventId: event }
          }
        })
      : base(args, ...rest)
  const bodies: Record<string, unknown>[] = []
  const { worker, poll } = await harness(f, undefined, {
    request: async (_, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(null, { status: 204 })
    }
  })
  await poll()
  await worker.request('hosts.select', { hostIds: [remote] })
  await worker.request('webhook.save', { hostId: remote, bot: 'CEO', url: 'https://example.org/private' })
  const input = {
    hostId: remote,
    number: 15,
    expectedQuestionEventId: 'q',
    expectedVersion: 2,
    answers: [
      { question: 'A?', reply: 'yes', selectedOption: 'yes' },
      { question: 'B?', reply: 'free form' }
    ]
  }
  event = 'q2'
  const beforeStale = f.state.calls.filter((a) => a[2] === 'list').length
  assert.equal((await worker.request('item.answer', input)).stale, true)
  await settle()
  assert.ok(f.state.calls.filter((a) => a[2] === 'list').length > beforeStale)
  assert.equal(bodies.length, 0)
  event = 'q'
  status = 'done'
  assert.equal(
    (
      await worker.request('item.action', {
        hostId: remote,
        bot: 'CEO',
        number: 15,
        action: 'answer_decision',
        decisionQuestion: 'A?',
        selectedOption: 'yes'
      })
    ).stale,
    true
  )
  status = 'needs_you'
  const result = await worker.request('item.answer', input)
  assert.equal(result.sent, true)
  assert.equal(result.deliveryOnly, false)
  assert.equal(bodies[0]?.expected_version, 3)
  assert.equal(bodies[0]?.selected_option, 'yes')
  assert.deepEqual(bodies[0]?.answers, [
    { question: 'A?', selected_option: 'yes', reply_text: null },
    { question: 'B?', selected_option: null, reply_text: 'free form' }
  ])
  assert.equal(
    (
      await worker.request('item.action', {
        hostId: remote,
        bot: 'CEO',
        number: 15,
        action: 'answer_decision',
        decisionQuestion: 'A?',
        selectedOption: 'yes'
      })
    ).sent,
    false
  )
  assert.equal(bodies.length, 1)
})
test('item.action locks across both RPCs, refreshes obsolete versions and persists the decision receipt', async () => {
  const f = fixture(),
    hold = gate(),
    started = gate()
  let posts = 0
  const { worker, poll } = await harness(f, undefined, {
    request: async (_, init) => {
      if (JSON.parse(String(init?.body)).action === 'comment') return new Response(null, { status: 204 })
      posts++
      started.release()
      await hold.promise
      return new Response(null, { status: 204 })
    }
  })
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/local' })
  assert.equal(
    (
      await worker.request('item.action', {
        bot: 'CEO',
        number: 14,
        action: 'comment',
        text: 'note',
        expectedVersion: 99
      })
    ).sent,
    true
  )
  const input = {
    bot: 'CEO',
    number: 14,
    action: 'answer_decision' as const,
    decisionQuestion: 'Decide',
    replyText: 'yes',
    expectedVersion: null
  }
  const first = worker.request('item.action', input)
  await started.promise
  assert.equal((await worker.request('item.action', input)).sent, false)
  assert.equal((await worker.request('item.answer', answer)).sent, false)
  hold.release()
  assert.equal((await first).sent, true)
  assert.equal((await worker.request('item.action', input)).sent, false)
  assert.equal(posts, 1)
})
test('an unreadable keyring still permits local handoff and tracks the authoritative version until confirmed removal', async () => {
  const f = fixture(),
    base = f.runner
  let failed = false
  f.runner = async (args, ...rest) => {
    if (args[2] === 'show')
      return envelope({
        item: { version: 2, status: 'needs_you', lastEventId: 'e2', question: { eventId: 'q' }, owner: { name: 'CEO' } }
      })
    if (failed && args[2] === 'list') throw Error('offline')
    return base(args, ...rest)
  }
  const { worker, poll } = await harness(f, (api) => {
    api.secrets.get = async () => {
      throw Error('keyring')
    }
  })
  await poll()
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  assert.equal((await worker.request('board.load')).pendingActions?.[0]?.baseVersion, 2)
  assert.equal((await poll()).pendingActions?.length, 1)
  failed = true
  assert.equal((await poll()).pendingActions?.length, 1)
  failed = false
  f.state.localNumbers = []
  assert.equal((await poll()).pendingActions?.length, 0)
})
for (const mode of ['stop', 'deselect'] as const)
  test('in-flight webhook aborts immediately on ' + mode, async () => {
    const f = fixture(),
      started = gate(),
      finish = gate()
    const canceled: number[] = []
    let signal: AbortSignal | null | undefined
    const { worker, poll, dispose } = await harness(f, undefined, {
      request: async (_, init) => {
        signal = init?.signal
        started.release()
        await finish.promise
        return new Response(null, { status: 204 })
      },
      interval: (() => 42) as unknown as typeof setInterval,
      cancelInterval: (id) => {
        if (id) canceled.push(Number(id))
      }
    })
    await poll()
    await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/secret' })
    const sent = worker.request('item.action', { bot: 'CEO', number: 14, action: 'comment', text: 'hi' })
    await started.promise
    if (mode === 'stop') {
      dispose()
      assert.deepEqual(canceled, [42])
    } else await worker.request('hosts.select', { hostIds: [remote] })
    try {
      assert.ok(signal?.aborted)
    } finally {
      finish.release()
    }
    assert.equal((await sent).sent, true)
  })
test('worker RPC errors redact URLs at the bridge boundary', async () => {
  const f = fixture()
  const { worker, poll } = await harness(f, (api) => {
    api.storage.set = async () => {
      throw Error('storage https://private.example/secret')
    }
  })
  await poll()
  await assert.rejects(
    worker.request('item.snooze', { number: 14, until: Date.now() + 20000 }),
    (e) => e instanceof Error && e.message.includes('[redacted-url]') && !e.message.includes('private.example')
  )
})
test('closed pages and oversized open rows respect bridge budgets without adding open polling calls', async () => {
  const f = fixture(),
    base = f.runner
  let closedCalls = 0,
    openCalls = 0
  f.runner = async (args, ...rest) => {
    if (args[0] === 'bot' && args[1] === 'list') return envelope({ bots: [{ name: 'CEO' }, { name: 'Broken' }] })
    if (args[2] !== 'list') return base(args, ...rest)
    if (!args.includes('--status')) {
      openCalls++
      assert.ok(!args.includes('--all'))
      return envelope({
        items:
          argsFor(args, 'bot') === 'CEO'
            ? [
                {
                  number: 14,
                  title: 'open',
                  status: 'needs_you',
                  workers: Array.from({ length: 10010 }, (_, i) => ({ id: String(i), title: 'x', state: 'working' }))
                }
              ]
            : []
      })
    }
    if (argsFor(args, 'bot') === 'Broken') throw Error('history offline')
    const page = Number(argsFor(args, 'cursor') ?? 0)
    closedCalls++
    return envelope({
      items: Array.from({ length: 100 }, (_, i) => ({
        number: 100 * page + i + 1,
        title: '한'.repeat(500),
        closeNote: '글'.repeat(500),
        status: 'done',
        uid: 'uid',
        version: 1,
        lastActivityAt: page * 100 + i
      })),
      nextCursor: String(page + 1)
    })
  }
  const { worker, poll } = await harness(f)
  await poll()
  assert.equal(closedCalls, 0)
  const before = openCalls
  const board = await worker.request('board.load')
  assert.ok(!('closedItems' in board))
  assert.equal(board.truncated, true)
  assert.equal(board.items[0]?.number, 14)
  const budget = (value: unknown, bytes: number) => {
    const m = measureBridgePayload(value)
    assert.ok(m.bytes <= bytes)
    assert.ok(m.nodes <= 8000)
  }
  budget(board, 768 * 1024)
  const updates = worker.posts.filter((p) => p.event === 'board.changed')
  assert.ok(updates.length > 0)
  for (const post of updates) {
    budget(post.payload, 200 * 1024)
    assert.ok(!('closedItems' in (post.payload as Board)))
  }
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/secret' })
  const closed = await worker.request('items.closed', { limit: 500, query: '글' })
  assert.equal(closedCalls, 5)
  assert.equal(openCalls, before)
  assert.equal(closed.total, 500)
  assert.equal(closed.truncated, true)
  assert.equal(closed.hasMore, true)
  assert.equal(closed.items[0]?.webhookConfigured, true)
  assert.equal(closed.items[0]?.closeNote?.length, 240)
  budget(closed, 768 * 1024)
  const next = await worker.request('items.closed', { offset: closed.items.length, limit: 500, query: '글' })
  assert.equal(next.items.length + closed.items.length, 500)
  assert.equal(closedCalls, 5)
  assert.equal((await poll()).items[0]?.number, 14)
})

test('saving requires a known bot; deleting an unpaired secret returns the current selection', async () => {
  const f = fixture()
  const { worker, poll, host } = await harness(f)
  await poll()
  await assert.rejects(worker.request('webhook.save', { hostId: 'local', bot: 'absent', url: 'https://example.org/a' }))
  await worker.request('hosts.select', { hostIds: [remote] })
  await worker.request('webhook.save', { hostId: remote, bot: 'CEO', url: 'https://example.org/r' })
  await worker.request('hosts.select', { hostIds: ['local'] })
  f.state.environments = []
  await worker.request('board.load', { refresh: true })
  const board = await worker.request('webhook.save', { hostId: remote, bot: 'CEO', url: '' })
  assert.deepEqual(board.selectedHosts, ['local'])
  assert.equal(host.data().secrets['actionWebhook:rho:CEO'], undefined)
})
test('canceling a panel request reaches its active HTTP request', async () => {
  const controller = new AbortController(),
    start = gate(),
    finish = gate()
  let signal: AbortSignal | null | undefined
  const { worker, poll } = await harness(
    fixture(),
    (api) => {
      const handle = api.panels.handle.bind(api.panels)
      api.panels.handle = (...[name, handler]: Parameters<typeof handle>) =>
        handle(name, (input, ctx) => handler(input, { ...ctx, signal: controller.signal }))
    },
    {
      request: async (_, init) => {
        signal = init?.signal
        start.release()
        await finish.promise
        return new Response(null, { status: 204 })
      }
    }
  )
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/s' })
  const pending = worker.request('item.action', { number: 14, bot: 'CEO', action: 'done' })
  await start.promise
  controller.abort()
  try {
    assert.ok(signal?.aborted)
  } finally {
    finish.release()
  }
  assert.equal((await pending).sent, true)
})

test('a capped healthy closed history marks even a one-row response as truncated', async () => {
  const f = fixture(),
    base = f.runner
  let reads = 0,
    stopAt = 7
  f.runner = async (args, ...rest) => {
    if (!args.includes('--status')) return base(args, ...rest)
    const n = Number(argsFor(args, 'cursor') ?? 0)
    reads++
    if (n === stopAt) throw Error('second page offline')
    return envelope({
      items: [{ title: 'closed', number: n + 1, status: 'done' }],
      nextCursor: n < 6 ? String(n + 1) : null
    })
  }
  const { worker, poll } = await harness(f)
  const before = await poll()
  assert.equal(reads, 0)
  const small = await worker.request('items.closed', { limit: 1 })
  assert.equal(small.items.length, 1)
  assert.equal(small.total, 5)
  assert.equal(small.truncated, true)
  assert.equal(reads, 5)
  assert.equal((await worker.request('board.load')).items[0]?.number, before.items[0]?.number)
  stopAt = 1
  await worker.request('hosts.select', { hostIds: [remote] })
  const partial = await worker.request('items.closed', { limit: 1 })
  assert.equal(partial.items.length, 1)
  assert.equal(partial.truncated, true)
  assert.equal((await worker.request('board.load')).items[0]?.number, 14)
})

test('webhook worker failures never expose encoded URLs, bare bearer paths or empty upstream errors', async () => {
  const f = fixture(),
    base = f.runner
  f.runner = async (args, ...rest) => {
    if (args[2] === 'show') throw new AggregateError([new Error('/private-bearer')], 'https%3A%2F%2Fexample.org')
    return base(args, ...rest)
  }
  const { worker, poll } = await harness(f)
  await poll()
  await worker.request('webhook.save', { bot: 'CEO', hostId: 'local', url: 'https://example.org/private-bearer' })
  const result = await worker.request('item.answer', answer)
  assert.equal(result.error, 'Could not read the current item')
  assert.ok(!JSON.stringify(worker.logs).includes('private-bearer'))
})

test('a late completion from a deselected host cannot replace a newer action after reselection', async () => {
  const f = fixture(),
    start = gate(),
    finish = gate()
  const newerStarted = gate(),
    newerFinish = gate()
  let calls = 0
  const { worker, poll } = await harness(f, undefined, {
    request: async () => {
      if (++calls === 1) {
        start.release()
        await finish.promise
      } else if (calls === 2) {
        newerStarted.release()
        await newerFinish.promise
      }
      return new Response(null, { status: 204 })
    }
  })
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/local' })
  const previous = worker.request('item.action', { action: 'done', number: 14, bot: 'CEO' })
  await start.promise
  await worker.request('hosts.select', { hostIds: [remote] })
  await worker.request('hosts.select', { hostIds: ['local'] })
  const newer = worker.request('item.action', { action: 'comment', text: 'hi', number: 14, bot: 'CEO' })
  await newerStarted.promise
  finish.release()
  assert.equal((await previous).sent, true)
  assert.equal((await worker.request('item.action', { action: 'done', number: 14, bot: 'CEO' })).sent, false)
  newerFinish.release()
  const current = await newer
  assert.equal(current.sent, true)
  assert.equal((await worker.request('board.load')).pendingActions?.[0]?.actionId, current.actionId)
})

test('configured bot secret errors stay visible and block fallback, while blank identities cannot send or delete', async () => {
  const f = fixture()
  let failed = false
  let deliveries = 0
  const { worker, poll, host } = await harness(
    f,
    (api) => {
      const get = api.secrets.get
      api.secrets.get = async (key) => {
        if (failed) throw Error('private-keyring-error')
        return get(key)
      }
    },
    {
      request: async () => {
        deliveries++
        return new Response(null, { status: 204 })
      }
    }
  )
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/secret' })
  assert.equal(
    (await worker.request('item.action', { hostId: 'local', bot: 'Another', number: 14, action: 'done' })).error,
    'Unknown bot or item'
  )
  assert.equal(deliveries, 0)
  failed = true
  const board = await worker.request('board.load', { refresh: true })
  assert.equal(board.webhooks?.[0]?.secretError, true)
  assert.equal(board.webhooks?.[0]?.configured, true)
  assert.ok(worker.logs.some((line) => String(line).includes('Cannot read webhook settings')))
  assert.equal((await worker.request('item.answer', answer)).error, 'Cannot read webhook settings')
  assert.ok(!f.state.calls.some((args) => args[0] === 'orchestration'))
  await poll()
  assert.equal(worker.logs.filter((line) => String(line).includes('Cannot read webhook settings')).length, 1)
  for (const [hostId, bot] of [
    ['local', ' '],
    ['  ', 'CEO']
  ]) {
    assert.equal(
      (await worker.request('item.action', { hostId, bot: bot!, number: 14, action: 'done' })).error,
      'Invalid bot identity'
    )
    await assert.rejects(worker.request('webhook.save', { hostId: hostId!, bot: bot!, url: '' }))
  }
  assert.ok(host.data().secrets['actionWebhook:local:CEO'])
})
test('local webhook bypasses the 15 second detail cache and verifies every action against live state', async () => {
  const f = fixture(),
    base = f.runner
  let status = 'needs_you',
    question = 'q',
    version = 1,
    shows = 0
  const bodies: Record<string, unknown>[] = []
  f.runner = async (args, ...rest) => {
    if (args[2] === 'show') {
      shows++
      return envelope({ item: { status, version, question: { eventId: question }, owner: { name: 'CEO' } } })
    }
    return base(args, ...rest)
  }
  const { worker, poll } = await harness(f, undefined, {
    request: async (_, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(null, { status: 204 })
    }
  })
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/test' })
  await worker.request('item.show', { number: 14 })
  question = 'new'
  assert.equal((await worker.request('item.answer', { ...answer, expectedVersion: 1 })).stale, true)
  assert.equal(shows, 2)
  assert.equal(bodies.length, 0)
  for (const action of ['done', 'cancel', 'comment', 'reopen'] as const) {
    status = action === 'reopen' ? 'planned' : 'done'
    const input = { number: 14, bot: 'CEO', action, reason: 'r', text: 'c', expectedVersion: 1 }
    if (action !== 'comment') assert.equal((await worker.request('item.action', input)).stale, true)
    status = action === 'reopen' || action === 'comment' ? 'done' : 'planned'
    version++
    assert.equal((await worker.request('item.action', input)).sent, true)
    assert.equal(bodies.at(-1)?.expected_version, version)
  }
})
test('closed queries normalize input, isolate identical bot names and discard deselected in-flight history', async () => {
  const f = fixture(),
    base = f.runner,
    start = gate(),
    finish = gate()
  let remoteReads = 0,
    block = true
  f.runner = async (args, ...rest) => {
    if (!args.includes('--status')) return base(args, ...rest)
    const id = argsFor(args, 'environment') ?? 'local'
    if (id === remote) {
      remoteReads++
      if (block) {
        start.release()
        await finish.promise
      }
    }
    return envelope({ items: [{ number: 1, status: 'done', lastActivityAt: 1, title: id + ' history' }] })
  }
  const { worker, poll } = await harness(f)
  await poll()
  assert.equal((await worker.request('items.closed', null)).items[0]?.title, 'local history')
  for (const input of [{ limit: -1 }, { offset: 1.5 }, { query: 2 }, { hostIds: [true] }])
    await assert.rejects(worker.request('items.closed', input as never))
  await worker.request('hosts.select', { hostIds: ['local', remote] })
  const pending = worker.request('items.closed', {})
  await start.promise
  await worker.request('hosts.select', { hostIds: ['local'] })
  assert.deepEqual(
    (await pending).items.map((r) => r.hostId),
    ['local']
  )
  finish.release()
  block = false
  await worker.request('hosts.select', { hostIds: ['local', remote] })
  const page = await worker.request('items.closed', {})
  assert.deepEqual(
    page.items.map((r) => r.title),
    ['local history', 'rho history']
  )
  assert.equal(remoteReads, 2)
})
test('open fast refresh reads the list and confirms a version change', async () => {
  const f = fixture(),
    timers = new Map<number, () => void>()
  const { worker, poll } = await harness(f, undefined, {
    later: ((cb: () => void, ms: number) => {
      timers.set(ms, cb)
      return ms
    }) as unknown as typeof setTimeout,
    request: async () => new Response(null, { status: 204 })
  })
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  await worker.request('item.action', { number: 14, bot: 'CEO', action: 'done' })
  const before = f.state.calls.filter((a) => a[2] === 'list').length
  f.state.version++
  timers.get(2000)!()
  await settle()
  await settle()
  assert.ok(f.state.calls.filter((a) => a[2] === 'list').length > before)
  assert.equal((await worker.request('board.load')).pendingActions?.length, 0)
})
test('reopened items return on the fast list read and delayed closed comments settle on a regular poll', async () => {
  const f = fixture(),
    base = f.runner,
    timers = new Map<number, () => void>()
  let opened = false,
    version = 2,
    regular = () => {}
  f.state.localNumbers = []
  f.runner = async (args, ...rest) => {
    if (args[2] === 'show')
      return envelope({ item: { status: opened ? 'planned' : 'done', owner: { name: 'CEO' }, version } })
    return base(args, ...rest)
  }
  const { worker, poll } = await harness(f, undefined, {
    interval: ((cb: () => void) => {
      regular = cb
      return 42
    }) as unknown as typeof setInterval,
    later: ((cb: () => void, ms: number) => {
      timers.set(ms, cb)
      return ms
    }) as unknown as typeof setTimeout,
    request: async () => new Response(null, { status: 204 })
  })
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  assert.equal((await worker.request('item.action', { number: 14, bot: 'CEO', action: 'reopen' })).sent, true)
  opened = true
  f.state.localNumbers = [14]
  f.state.version = 3
  timers.get(2000)!()
  await settle()
  await settle()
  assert.equal((await worker.request('board.load')).items[0]?.number, 14)
  opened = false
  f.state.localNumbers = []
  await poll()
  assert.equal(
    (await worker.request('item.action', { number: 14, bot: 'CEO', action: 'comment', text: 'c' })).sent,
    true
  )
  for (const ms of [2000, 5000, 10000, 20000]) {
    timers.get(ms)!()
    await settle()
  }
  assert.equal((await worker.request('board.load')).pendingActions?.length, 1)
  version++
  regular()
  await settle()
  await settle()
  assert.equal((await worker.request('board.load')).pendingActions?.length, 0)
})
test('successful delivery invalidates cached history, then confirmation and manual refresh invalidate it again', async () => {
  const f = fixture(),
    run = f.runner
  let closedReads = 0
  f.runner = async (args, ...rest) =>
    args.includes('--status')
      ? envelope({ items: [{ title: String(++closedReads), status: 'done', number: 2 }] })
      : run(args, ...rest)
  const { worker, poll } = await harness(f, undefined, { request: async () => new Response(null, { status: 204 }) })
  await poll()
  const first = () => worker.request('items.closed', {}).then((p) => p.items[0]?.title)
  assert.equal(await first(), '1')
  assert.equal(await first(), '1')
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  await worker.request('item.action', { number: 14, bot: 'CEO', action: 'done' })
  assert.equal(await first(), '2')
  f.state.version++
  await poll()
  assert.equal(await first(), '3')
  await worker.request('board.load', { refresh: true })
  assert.equal(await first(), '4')
})

test('closed cache keys include the host when both hosts have the same bot', async () => {
  const f = fixture(),
    run = f.runner
  f.runner = async (args, ...rest) =>
    args.includes('--status')
      ? envelope({ items: [{ title: argsFor(args, 'environment') ?? 'local', status: 'done', number: 1 }] })
      : run(args, ...rest)
  const { worker, poll } = await harness(f)
  await poll()
  await worker.request('hosts.select', { hostIds: ['local', remote] })
  for (const id of ['local', remote])
    assert.equal((await worker.request('items.closed', { hostIds: [id] })).items[0]?.title, id)
})
test('deactivation disposes both subscriptions, cancels pending timers and interrupts closed CLI work', async () => {
  const f = fixture(),
    run = f.runner,
    start = gate(),
    finish = gate(),
    subscriptions: string[] = []
  let signal: AbortSignal | undefined
  f.runner = async (args, ms, abort) => {
    if (args.includes('--status')) {
      signal = abort
      start.release()
      await finish.promise
      return envelope({ items: [] })
    }
    return run(args, ms, abort)
  }
  const timers: ReturnType<typeof setTimeout>[] = []
  const { worker, poll, dispose } = await harness(
    f,
    (api) => {
      api.settings.onDidChange = () => ({
        dispose: () => {
          subscriptions.push('settings')
        }
      })
      api.events.on = () => ({
        dispose: () => {
          subscriptions.push('events')
        }
      })
    },
    {
      later: ((cb: () => void, ms: number) => {
        const timer = setTimeout(cb, ms)
        timers.push(timer)
        return timer
      }) as typeof setTimeout,
      request: async () => new Response(null, { status: 204 })
    }
  )
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  await worker.request('item.action', { number: 14, bot: 'CEO', action: 'comment', text: 'note' })
  const history = worker.request('items.closed', {})
  await start.promise
  dispose()
  try {
    assert.deepEqual(subscriptions.sort(), ['events', 'settings'])
    assert.equal(timers.length, 5)
    assert.ok(timers.every((timer) => (timer as unknown as { _destroyed: boolean })._destroyed))
    assert.ok(signal?.aborted)
  } finally {
    finish.release()
    timers.forEach(clearTimeout)
    await history
  }
})
test('confirmed HTTP delivery after cancellation retains its receipt and blocks a duplicate answer', async () => {
  const controller = new AbortController()
  let posts = 0
  const { worker, poll, host } = await harness(
    fixture(),
    (api) => {
      const handle = api.panels.handle
      api.panels.handle = (...[name, handler]: Parameters<typeof handle>) =>
        handle(name, (input, ctx) => handler(input, { ...ctx, signal: posts === 0 ? controller.signal : ctx.signal }))
    },
    {
      request: async () => {
        posts++
        controller.abort()
        return new Response(null, { status: 204 })
      }
    }
  )
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  await settle()
  assert.equal((host.data().storage.answers as Record<string, { question: string }>)['14']?.question, 'q')
  assert.equal((await worker.request('board.load')).pendingActions?.length, 1)
  assert.equal((await worker.request('item.answer', answer)).sent, false)
  assert.equal(posts, 1)
})
test('canceled HTTP without confirmation reports unknown delivery and secret preflight cancellation releases its lock', async () => {
  let controller = new AbortController(),
    block = false
  const started = gate(),
    finish = gate()
  const { worker, poll } = await harness(
    fixture(),
    (api) => {
      const handle = api.panels.handle,
        get = api.secrets.get
      api.panels.handle = (...[name, handler]: Parameters<typeof handle>) =>
        handle(name, (input, ctx) => handler(input, { ...ctx, signal: controller.signal }))
      api.secrets.get = async (k) => {
        if (block) {
          started.release()
          await finish.promise
        }
        return get(k)
      }
    },
    {
      request: async () => {
        controller.abort()
        throw Error('secret')
      }
    }
  )
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  block = true
  const send = () => worker.request('item.action', { number: 14, bot: 'CEO', action: 'done' })
  const waiting = send()
  await started.promise
  controller.abort()
  assert.equal((await waiting).error, 'Action canceled')
  controller = new AbortController()
  block = false
  finish.release()
  const unknown = await send()
  assert.equal(unknown.outcome, 'unknown')
  assert.match(unknown.error!, /Check the bot chat/)
})
test('action error classification masks unexpected transport messages and supplies an empty local error fallback', async () => {
  const f = fixture(),
    run = f.runner
  let empty = false
  f.runner = async (args, ...rest) => {
    if (empty && args[2] === 'show') throw Error('')
    return run(args, ...rest)
  }
  const { worker, poll } = await harness(f, undefined, {
    request: async () =>
      ({
        get body() {
          throw Error('bearer-path https%3A%2F%2Fhidden')
        }
      }) as unknown as Response
  })
  await poll()
  empty = true
  assert.equal((await worker.request('item.answer', answer)).error, 'Could not read the current item')
  empty = false
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/secret' })
  const result = await worker.request('item.action', { bot: 'CEO', number: 14, action: 'done' })
  assert.equal(result.error, 'Webhook connection failed')
  const { worker: masked, poll: refresh } = await harness(f, undefined, {
    request: async () =>
      ({
        get body() {
          throw new WebhookFailure('Denied https://example.org/private')
        }
      }) as unknown as Response
  })
  await refresh()
  await masked.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/test' })
  assert.equal(
    (await masked.request('item.action', { bot: 'CEO', number: 14, action: 'done' })).error,
    'Denied [redacted-url]'
  )
})

test('the same compact board preserves a trailing decision, registrations, pending actions and controls', async () => {
  const f = fixture(),
    run = f.runner
  f.runner = async (args, ...rest) => {
    if (args[2] !== 'list') return run(args, ...rest)
    const start = Number(argsFor(args, 'cursor') ?? 0)
    const items = Array.from({ length: start ? 10 : 100 }, (_, i) => ({
      number: start + i + 1,
      title: '한'.repeat(900),
      status: start + i === 109 ? 'needs_you' : 'planned',
      workers: Array.from({ length: 8 }, (_, n) => ({ id: String(n), state: 'running', title: '워커' }))
    }))
    return envelope({ items, nextCursor: start ? null : '100' })
  }
  const { worker, poll } = await harness(f, undefined, { request: async () => new Response(null, { status: 204 }) })
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  const setup = await worker.request('webhook.setupCommand', { hostId: 'local', bot: 'CEO' })
  assert.match(setup.setupCommand, /body.host_id/)
  await worker.request('item.action', { bot: 'CEO', number: 14, action: 'done' })
  const board = await worker.request('board.load')
  const post = worker.posts.filter((p) => p.event === 'board.changed').at(-1)?.payload as Board
  assert.deepEqual(board.items, post.items)
  assert.equal(board.truncated, true)
  assert.equal(board.items[0]?.number, 110)
  assert.equal(board.counts?.open, 110)
  assert.deepEqual(board.selectedHosts, ['local'])
  assert.ok(board.hosts.length)
  assert.equal(board.webhooks?.[0]?.configured, true)
  assert.ok(!JSON.stringify(board.webhooks).includes('automations create'))
  assert.equal(board.pendingActions?.length, 1)
  assert.equal(board.pollIntervalSec, 30)
  for (const msg of [board, post]) assert.ok(Buffer.byteLength(JSON.stringify(msg)) <= 240 * 1024)
  const row = board.items[0]!
  assert.equal(bridgeBoard({ ...board, items: [{ ...row, title: '큰'.repeat(1000000) }] }).items[0]?.number, row.number)
  const compact = bridgeClosed({
    items: [{ ...row, status: 'done', uid: 'x'.repeat(2000000) }],
    total: 1,
    hasMore: false,
    truncated: false
  })
  assert.equal(compact.items.length, 1)
  assert.equal(compact.hasMore, false)
})

test('preflight and history deadlines interrupt stalled CLI calls within their separate budgets', async () => {
  const f = fixture(),
    run = f.runner,
    timeout = AbortSignal.timeout
  const showStarted = gate(),
    historyStarted = gate(),
    release = gate()
  const actionDeadline = new AbortController(),
    historyDeadline = new AbortController()
  let showSignal: AbortSignal | undefined, historySignal: AbortSignal | undefined
  f.runner = async (args, ms, signal) => {
    if (args[2] === 'show') {
      showSignal = signal
      showStarted.release()
      await release.promise
    }
    if (args.includes('--status')) {
      historySignal = signal
      historyStarted.release()
      await release.promise
    }
    return run(args, ms, signal)
  }
  const { worker, poll } = await harness(f)
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  AbortSignal.timeout = (ms: number) =>
    ms === 52000 ? actionDeadline.signal : ms === 12000 ? historyDeadline.signal : timeout(ms)
  try {
    const action = worker.request('item.action', { bot: 'CEO', number: 14, action: 'done' })
    await showStarted.promise
    actionDeadline.abort(new DOMException('deadline', 'TimeoutError'))
    assert.ok(showSignal?.aborted)
    assert.equal((await action).error, 'Webhook timed out')
    const history = worker.request('items.closed', null)
    await Promise.race([
      historyStarted.promise,
      history.then(() => {
        throw Error('History finished before reading')
      })
    ])
    historyDeadline.abort()
    assert.ok(historySignal?.aborted)
    assert.equal((await history).truncated, true)
  } finally {
    release.release()
    AbortSignal.timeout = timeout
  }
})
test('confirmed local handoff survives cancellation and closed local items retain the original explanation', async () => {
  const f = fixture(),
    run = f.runner,
    controller = new AbortController()
  let closed = true
  f.runner = async (args, ...rest) => {
    if (closed && args[2] === 'show') return envelope({ item: { status: 'done', owner: { name: 'CEO' } } })
    const result = await run(args, ...rest)
    if (args[0] === 'orchestration') controller.abort()
    return result
  }
  const { worker, poll } = await harness(f, (api) => {
    const handle = api.panels.handle
    api.panels.handle = (...[name, handler]: Parameters<typeof handle>) =>
      handle(name, (input, ctx) => handler(input, { ...ctx, signal: controller.signal }))
  })
  await poll()
  assert.equal((await worker.request('item.answer', answer)).error, 'This item no longer needs your answer')
  closed = false
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  await settle()
  assert.equal((await worker.request('board.load')).pendingActions?.length, 1)
})
test('a delayed confirmed answer cannot replace a newer confirmed question receipt', async () => {
  const f = fixture(),
    run = f.runner,
    start = gate(),
    finish = gate()
  let question = 'q',
    calls = 0
  f.runner = async (args, ...rest) =>
    args[2] === 'show'
      ? envelope({ item: { version: 2, status: 'needs_you', owner: { name: 'CEO' }, question: { eventId: question } } })
      : run(args, ...rest)
  const { worker, poll, host } = await harness(f, undefined, {
    request: async () => {
      if (++calls === 1) {
        start.release()
        await finish.promise
      }
      return new Response(null, { status: 204 })
    }
  })
  await poll()
  await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/a' })
  const old = worker.request('item.answer', answer)
  await start.promise
  await worker.request('hosts.select', { hostIds: [remote] })
  await worker.request('hosts.select', { hostIds: ['local'] })
  question = 'new'
  const send = () => worker.request('item.answer', { ...answer, expectedQuestionEventId: 'new' })
  assert.equal((await send()).sent, true)
  finish.release()
  assert.equal((await old).sent, true)
  await settle()
  assert.equal((host.data().storage.answers as Record<string, { question: string }>)['14']?.question, 'new')
  assert.equal((await send()).sent, false)
})

test('a finished closed batch survives invalidation and is omitted after deselection while another host loads', async () => {
  for (const deselect of [false, true]) {
    const f = fixture(),
      base = f.runner,
      remoteStarted = gate(),
      release = gate()
    f.runner = async (args, ...rest) => {
      if (!args.includes('--status')) return base(args, ...rest)
      if (argsFor(args, 'environment')) {
        remoteStarted.release()
        await release.promise
      }
      return envelope({ items: [{ number: 1, status: 'done', title: 'closed' }] })
    }
    const { worker, poll, dispose } = await harness(f, undefined, {
      request: async () => new Response(null, { status: 204 })
    })
    try {
      await poll()
      await worker.request('hosts.select', { hostIds: ['local', remote] })
      await worker.request('webhook.save', { hostId: 'local', bot: 'CEO', url: 'https://example.org/test' })
      await worker.request('items.closed', { hostIds: ['local'] })
      const page = worker.request('items.closed', {})
      await remoteStarted.promise
      await settle()
      if (deselect) await worker.request('hosts.select', { hostIds: [remote] })
      else assert.equal((await worker.request('item.action', { number: 14, bot: 'CEO', action: 'done' })).sent, true)
      release.release()
      const result = await page
      assert.equal(
        result.items.some((row) => row.hostId === 'local'),
        !deselect
      )
      assert.equal(result.total, deselect ? 1 : 2)
      assert.equal(result.truncated, false)
    } finally {
      release.release()
      dispose()
    }
  }
})
test('index outages appear on the board until recovery and avatar-only trimming keeps all rows', async () => {
  let failed = false
  const { worker, poll } = await harness(fixture(), (api) => {
    const get = api.storage.get
    api.storage.get = async (key) => {
      if (failed && key === 'actionWebhookIndex') throw Error('private error')
      return get(key)
    }
  })
  await poll()
  failed = true
  assert.equal((await poll()).webhookIndexError, true)
  assert.equal((await poll()).webhookIndexError, true)
  assert.equal(worker.logs.filter((line) => String(line).includes('Cannot read webhook settings')).length, 1)
  failed = false
  const board = await poll()
  assert.ok(!board.webhookIndexError)
  const compact = bridgeBoard({ ...board, avatars: { CEO: 'x'.repeat(300000) } })
  assert.deepEqual(compact.items, board.items)
  assert.deepEqual(compact.avatars, {})
  assert.ok(!compact.truncated)
})
test('a failed migration for another bot permits the local chat handoff', async () => {
  const f = fixture()
  const { worker, poll } = await harness(f, (api) => {
    api.secrets.get = async (key) =>
      key === 'actionWebhooks' ? JSON.stringify({ 'local::Other': 'https://example.org/old' }) : null
    api.secrets.set = async () => {
      throw Error('locked')
    }
  })
  await poll()
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  assert.ok(f.state.calls.some((args) => args[0] === 'orchestration'))
})
test('an unreadable legacy webhook key shows on the board while chat answers stay possible', async () => {
  let locked = true
  const f = fixture()
  const { worker, poll } = await harness(f, (api) => {
    api.secrets.get = async (key) => {
      if (locked && key === 'actionWebhooks') throw Error('private error')
      return null
    }
  })
  assert.equal((await poll()).webhookLegacyError, true)
  assert.equal((await worker.request('item.answer', answer)).sent, true)
  locked = false
  assert.ok(!(await poll()).webhookLegacyError)
})
test('a board over its post budget drops row previews, those that need you last, before any row', () => {
  const preview = (n: number) => ({
    version: 1,
    questionEventId: 'q' + n,
    description: 'd'.repeat(10_000),
    decisions: [],
    moreDecisions: 0,
    explanation: null
  })
  const rows = Array.from({ length: 30 }, (_, n) =>
    item({ number: n + 1, status: n < 5 ? 'needs_you' : 'planned', version: 1, preview: preview(n) })
  )
  const board: Board = {
    items: rows,
    hosts: [{ id: 'local', name: 'local', reachable: true }],
    selectedHosts: ['local'],
    failures: [],
    loadedAt: 1,
    avatars: {},
    snoozedHere: []
  }
  const lean = bridgeBoard(board)
  assert.ok(!lean.truncated)
  assert.equal(lean.items.length, 30)
  assert.equal(lean.items.filter((row) => row.preview).length, 5)
  assert.ok(lean.items.filter((row) => row.preview).every((row) => row.status === 'needs_you'))
  assert.ok(measureBridgePayload(lean).bytes <= 240 * 1024)
  const heavy = bridgeBoard({ ...board, items: rows.map((row) => ({ ...row, status: 'needs_you' as const })) })
  assert.ok(!heavy.truncated)
  assert.equal(heavy.items.length, 30)
  assert.equal(heavy.items.filter((row) => row.preview).length, 0)
})

test('a closed search past the byte budget is refused by the worker too, counted in UTF-8 bytes', () => {
  assert.equal(closedQuery({ query: 'a'.repeat(512) }).query?.length, 512)
  // 171 Hangul syllables are 513 bytes: fewer characters than the budget, more bytes
  assert.throws(() => closedQuery({ query: '가'.repeat(171) }))
  assert.equal(closedQuery({ query: '가'.repeat(170) }).query?.length, 170)
})
