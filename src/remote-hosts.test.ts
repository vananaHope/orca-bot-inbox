import { test, assert } from 'orca/testing'
import {
  readSelectedBoard,
  answerItem,
  showItem,
  openRemoteChat,
  withAnswers,
  withSnoozes,
  waitingOnYou,
  arrivals,
  nextKnown
} from './worker'
import { buildView } from './web/view'
import { compareItems } from './items'

const envelope = (result: unknown) => JSON.stringify({ ok: true, result })
const remote = { id: 'rho', name: 'Rho' }

test('saved hosts are opt-in, allowlisted on each read, and isolated when one times out', async () => {
  let ids: string[] | null = null
  const storage: Parameters<typeof readSelectedBoard>[1] = {
    get: async () => ids,
    set: async (key, value) => {
      assert.equal(key, 'selectedHosts')
      ids = value as string[]
    }
  }
  let environments = [remote, { id: 'offline', name: 'Offline' }, { id: '--pairing-code', name: 'Invalid' }]
  const calls: string[][] = []
  const runner = async (args: string[], timeout?: number) => {
    calls.push(args)
    if (args[0] === 'host') return envelope({ hosts: [{ id: 'local', machineName: 'SRP' }] })
    if (args[0] === 'environment') return envelope({ environments })
    const routed = args.includes('--environment')
    assert.equal(timeout, routed ? 10_000 : undefined)
    if (args.includes('offline')) throw new Error('timed out')
    if (args[1] === 'list') return envelope({ bots: [{ name: 'CEO' }] })
    if (routed)
      assert.deepEqual(args, [
        'bot',
        'item',
        'list',
        '--environment',
        'rho',
        '--bot',
        'CEO',
        '--limit',
        '100',
        ...(args.includes('--cursor') ? ['--cursor', 'page2'] : []),
        '--json'
      ])
    if (routed && !args.includes('--cursor')) return envelope({ items: [], nextCursor: 'page2' })
    return envelope({
      items: [{ number: 14, title: 'Decide', status: 'needs_you', createdAt: 1, question: { eventId: 'q' } }]
    })
  }
  const read = (selection?: { ids: unknown }) =>
    readSelectedBoard(runner, storage, async () => ({ CEO: 'mascot' }), selection)
  const initial = await read()
  assert.deepEqual(initial.selectedHosts, ['local'])
  assert.equal(
    calls.some((args) => args.includes('--environment')),
    false
  )
  assert.deepEqual(
    initial.hosts.map((h) => h.name),
    ['SRP', 'Rho', 'Offline']
  )
  for (const invalid of ['', '--pairing-code', 'missing', '-x', null]) {
    await assert.rejects(() => read({ ids: ['local', invalid] }))
    assert.equal(
      calls.some((args) => args.includes('--environment')),
      false
    )
  }
  const selected = ['local', 'rho', 'offline']
  const board = await read({ ids: selected })
  assert.deepEqual(ids, selected)
  assert.deepEqual((await read()).selectedHosts, selected)
  assert.deepEqual(
    board.items.map((i) => i.key),
    ['14', 'rho:14']
  )
  const [local, other] = board.items
  assert.ok(compareItems(local!, other!) !== 0)
  assert.equal(board.hosts.find((h) => h.id === 'offline')?.reachable, false)
  assert.deepEqual(board.failures, [{ hostId: 'offline', bot: 'Offline', reason: 'timed out', wholeHost: true }])
  assert.equal(waitingOnYou(board, 0).length, 2)
  const known = nextKnown(null, [local!], [])
  assert.deepEqual(arrivals(known, board.items), [other])
  const snoozed = withSnoozes(board, { '14': 100 }, 0)
  assert.deepEqual(snoozed.snoozedHere, ['14'])
  assert.deepEqual(
    waitingOnYou(snoozed, 0).map((i) => i.key),
    ['rho:14']
  )
  assert.deepEqual(
    withAnswers(board, { 'rho:14': { at: 2, question: 'q' } }).items.map((i) => i.answeredAt),
    [null, 2]
  )
  const view = buildView(board, { bot: null, open: [], uncapped: [] })
  assert.equal(view.bots[0]?.avatar, null)
  assert.equal(buildView(initial, { bot: null, open: [], uncapped: [] }).bots[0]?.avatar, 'mascot')
  environments = []
  assert.deepEqual((await read()).selectedHosts, ['local'])
  assert.deepEqual(ids, ['local'])
  assert.deepEqual((await read({ ids: [] })).selectedHosts, ['local'])
})

test('remote answers read the expected question on the environment and send one handoff on its server', async () => {
  const calls: string[][] = []
  let status = 'needs_you'
  const runner = async (args: string[], timeout?: number) => {
    assert.equal(timeout, 10_000)
    calls.push(args)
    if (args[0] === 'orchestration') return envelope({})
    assert.deepEqual(args, ['bot', 'item', 'show', '14', '--environment', 'rho', '--json'])
    return envelope({ item: { status, owner: { name: 'CEO' }, question: { eventId: 'q' } } })
  }
  const detail = await showItem(runner, 14, remote)
  assert.deepEqual([detail.hostName, detail.hostId, detail.key], ['Rho', 'rho', 'rho:14'])
  const answer = (expected?: string, previous: string | null = null) =>
    answerItem(runner, 14, [{ question: 'Q', reply: 'Yes' }], previous, expected, {}, remote)
  assert.equal((await answer('old')).stale, true)
  assert.equal((await answer()).sent, false)
  assert.equal((await answer('q', 'q')).sent, false)
  status = 'done'
  assert.equal((await answer('q')).sent, false)
  status = 'needs_you'
  assert.equal((await answer('q')).sent, true)
  const sends = calls.filter((args) => args[0] === 'orchestration')
  assert.equal(sends.length, 1)
  assert.deepEqual(sends[0]!.slice(0, 12), [
    'orchestration',
    'send',
    '--from',
    'plugin:bot-inbox',
    '--on',
    'rho',
    '--to',
    'bot:CEO',
    '--type',
    'handoff',
    '--item',
    '14'
  ])
  assert.equal(sends[0]!.includes('--environment'), false)
})

test('remote chat opens the unique workspace on the paired runtime and reports lookup or permission failures', async () => {
  const opened: string[] = []
  const workspaces = ['local', 'ssh:rho', 'runtime:other', 'runtime:rho'].map((hostId, i) => ({
    hostId,
    id: String(i),
    name: 'CEO'
  }))
  const list = async () => ({ workspaces })
  const open = async (id: string) => opened.push(id)
  assert.equal((await openRemoteChat('rho', 'CEO', list, open)).opened, true)
  assert.equal((await openRemoteChat('rho', 'missing', list, open)).code, 'gone')
  const denied = async () => {
    throw new Error('permission denied')
  }
  assert.equal((await openRemoteChat('rho', 'CEO', denied, open)).code, 'permission')
  assert.equal((await openRemoteChat('rho', 'CEO', list, denied)).code, 'permission')
  assert.deepEqual(opened, ['3'])
})
