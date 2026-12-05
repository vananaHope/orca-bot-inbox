import { assert, test } from 'orca/testing'
import type { Board, ItemDetail, ItemPreview } from '../protocol'
import { DAY, NOW, item } from '../test-fixtures'
import {
  buildView,
  detailText,
  validDetails,
  compressTimeline,
  highlight,
  kpiTiles,
  openGroups,
  pendingOf,
  previewDetail,
  pruneStaleDetails,
  readFoldSettings,
  searchNeedle,
  searchText,
  workerChips
} from './view'

const preview: ItemPreview = {
  version: 4,
  questionEventId: 'q1',
  description: 'Ship it',
  decisions: [{ question: 'Go?', replies: [{ label: 'Yes', recommended: true }] }],
  moreDecisions: 0,
  explanation: null
}
const row = item({ number: 1, version: 4, questionId: 'q1', preview })
const board: Board = {
  items: [row],
  hosts: [{ id: 'local', name: 'SRP', reachable: true, readBots: ['Cofounder'] }],
  selectedHosts: ['local'],
  failures: [],
  loadedAt: 1,
  avatars: {},
  snoozedHere: []
}

test('a preview stands for the detail only with the same host, item, version and question, read without failure', () => {
  const shown = previewDetail(board, row)!
  assert.equal(shown.key, row.key)
  assert.equal(shown.description, 'Ship it')
  assert.deepEqual(shown.history, [])
  assert.equal(previewDetail(board, { ...row, version: 5 }), null)
  assert.equal(previewDetail(board, { ...row, version: undefined }), null)
  assert.equal(previewDetail(board, { ...row, questionId: 'q2' }), null)
  assert.equal(previewDetail(board, { ...row, preview: undefined }), null)
  assert.equal(previewDetail({ ...board, failures: [{ hostId: 'local', bot: 'Cofounder', reason: 'x' }] }, row), null)
  assert.equal(
    previewDetail({ ...board, failures: [{ hostId: 'local', bot: 'x', wholeHost: true, reason: 'x' }] }, row),
    null
  )
  assert.equal(previewDetail({ ...board, hosts: [{ id: 'local', name: 'SRP', reachable: false }] }, row), null)
  assert.equal(previewDetail({ ...board, selectedHosts: [] }, row), null)
  assert.notEqual(previewDetail({ ...board, failures: [{ hostId: 'local', bot: 'Other', reason: 'x' }] }, row), null)
})

test('a preview held for an older version of the row is dropped with the board update', () => {
  const details = { [row.key]: { status: 'preview', detail: previewDetail(board, row)! as ItemDetail } }
  assert.equal(pruneStaleDetails(details, [row]), details)
  assert.deepEqual(pruneStaleDetails(details, [{ ...row, version: 5 }]), {})
  assert.deepEqual(pruneStaleDetails(details, [{ ...row, questionId: 'q2' }]), {})
})

test('runs of status moves and of one side’s events fold into one line, newest first', () => {
  const e = (at: number, who: 'bot' | 'owner', kind: 'status' | 'comment') => ({ at, who, kind, text: `${kind} ${at}` })
  const entries = compressTimeline([
    e(9, 'bot', 'status'),
    e(8, 'owner', 'status'),
    e(7, 'bot', 'comment'),
    e(6, 'bot', 'comment'),
    e(5, 'bot', 'comment'),
    e(4, 'owner', 'comment'),
    e(3, 'bot', 'comment')
  ])
  assert.deepEqual(
    entries.map((entry) => (entry.kind === 'run' ? `${entry.reason}:${entry.events.length}` : entry.event.at)),
    ['status:2', 'source:3', 4, 3]
  )
  assert.deepEqual(compressTimeline([]), [])
  assert.equal(compressTimeline([e(1, 'bot', 'status')])[0]!.kind, 'event')
})

test('a search matches title, description, bot and host, case-insensitively, and marks each match', () => {
  const rows = [
    item({ number: 1, title: 'Release train', bot: 'CEO' }),
    item({
      number: 2,
      title: 'Other',
      version: 4,
      questionId: 'q1',
      preview: { ...preview, description: 'mentions RELEASE notes' }
    }),
    item({ number: 3, title: 'Third', hostId: 'rho', hostName: 'Rho box' })
  ]
  const many = { ...board, items: rows, hosts: [...board.hosts, { id: 'rho', name: 'Rho box', reachable: true }] }
  const keys = (query: string) =>
    buildView(many, { bot: null, open: [], uncapped: [], query }, NOW).groups.flatMap((g) => g.rows.map((r) => r.key))
  assert.deepEqual(keys('release'), ['1', '2'])
  assert.deepEqual(keys('  RHO  '), ['rho:3'])
  assert.deepEqual(keys('ceo'), ['1'])
  const none = buildView(many, { bot: null, open: [], uncapped: [], query: 'zzz' }, NOW)
  assert.equal(none.empty, 'search')
  assert.equal(none.matches, 0)
  assert.equal(searchNeedle('  A  b '), 'a b')
  assert.deepEqual(highlight('Release the release', 'release'), [
    { text: 'Release', hit: true },
    { text: ' the ', hit: false },
    { text: 'release', hit: true }
  ])
  assert.deepEqual(highlight('plain', ''), [{ text: 'plain', hit: false }])
})

test('a pressed tile shows one status unfolded; older rows fold under their own line', () => {
  const rows = [
    item({ number: 1, status: 'waiting', createdAt: NOW - DAY }),
    item({ number: 2, status: 'waiting', createdAt: NOW - 20 * DAY, lastActivityAt: NOW - 20 * DAY }),
    item({ number: 3, status: 'needs_you' })
  ]
  const view = buildView({ ...board, items: rows }, { bot: null, open: [], uncapped: [], status: 'waiting' }, NOW)
  assert.deepEqual(
    view.groups.map((g) => [g.status, g.open, g.rows.length]),
    [['waiting', true, 2]]
  )
  const older = buildView({ ...board, items: rows }, { bot: null, open: ['waiting'], uncapped: [], olderDays: 7 }, NOW)
  const waiting = older.groups.find((g) => g.status === 'waiting')!
  assert.deepEqual(
    waiting.rows.map((r) => r.number),
    [1]
  )
  assert.deepEqual(
    waiting.older.map((r) => r.number),
    [2]
  )
  assert.equal(waiting.olderOpen, false)
  assert.equal(waiting.count, 2)
})

test('fold settings fall back to their defaults and name the groups that start open', () => {
  assert.deepEqual(readFoldSettings({}), { closed: true, olderDays: 0, groups: 'default' })
  assert.deepEqual(readFoldSettings({ closed: false, olderDays: 999, groups: 'none' }), {
    closed: false,
    olderDays: 365,
    groups: 'none'
  })
  assert.deepEqual(readFoldSettings({ closed: 'no', olderDays: -3, groups: 'weird' }), {
    closed: true,
    olderDays: 0,
    groups: 'default'
  })
  assert.deepEqual(openGroups(readFoldSettings({ groups: 'needsYou' })), ['needs_you'])
  assert.deepEqual(openGroups(readFoldSettings({ groups: 'none' })), [])
  assert.equal(openGroups(readFoldSettings({ groups: 'all' })).length, 5)
})

test('KPI tiles count open statuses from the worker and closed items only once read', () => {
  const counts = { needsYou: 3, inProgress: 2, waiting: 1, planned: 0, done: 0, canceled: 0, open: 6 }
  const tiles = kpiTiles({ ...board, counts }, null, NOW)
  assert.deepEqual(
    tiles.map((tile) => [tile.key, tile.count]),
    [
      ['needs_you', 3],
      ['in_progress', 2],
      ['waiting', 1],
      ['planned', 0],
      ['closedToday', null]
    ]
  )
  const today = kpiTiles(
    board,
    {
      items: [
        { lastActivityAt: NOW, closedAt: NOW },
        { lastActivityAt: NOW - 3 * DAY, closedAt: NOW - 3 * DAY }
      ],
      complete: false
    },
    NOW
  )
  assert.deepEqual([today[4]!.count, today[4]!.partial], [1, true])
  assert.equal(today[0]!.count, 1)
})

test('worker chips put running workers first in a stable order, and pending actions match their item', () => {
  const chips = workerChips({
    workers: [
      { id: 'b', title: 'codex: review', state: 'done' },
      { id: 'c', title: null, state: 'running' },
      { id: 'a', title: 'claude: build', state: 'working' }
    ]
  })
  assert.deepEqual(
    chips.map((c) => [c.id, c.label, c.running]),
    [
      ['a', 'claude: build', true],
      ['c', 'c', true],
      ['b', 'codex: review', false]
    ]
  )
  const action = {
    hostId: 'local',
    bot: 'Cofounder',
    itemNumber: 1,
    actionId: 'act_1',
    action: 'done' as const,
    summary: '',
    sentAt: 1,
    baseVersion: 4,
    baseLastEventId: null,
    timedOut: false
  }
  assert.equal(pendingOf({ pendingActions: [action] }, row), action)
  assert.equal(pendingOf({ pendingActions: [action] }, { ...row, bot: 'Other' }), null)
  assert.equal(pendingOf({}, row), null)
})

test('a preview its row can no longer vouch for is dropped from the cache and from the search, a read detail is kept', () => {
  const shown = previewDetail(board, row)! as ItemDetail
  const details = { [row.key]: { status: 'preview', detail: shown } }
  assert.equal(validDetails(details, board), details)
  const failed = { ...board, failures: [{ hostId: 'local', bot: 'Cofounder', reason: 'x' }] }
  assert.deepEqual(validDetails(details, failed), {})
  assert.deepEqual(validDetails(details, { ...board, hosts: [{ id: 'local', name: 'SRP', reachable: false }] }), {})
  assert.deepEqual(validDetails(details, { ...board, items: [{ ...row, preview: undefined }] }), {})
  const ready = { [row.key]: { status: 'ready', detail: { ...shown, history: [] } } }
  assert.equal(validDetails(ready, failed), ready)
  assert.ok(searchText(row, 'SRP', board).includes('ship it'))
  assert.ok(!searchText(row, 'SRP', failed).includes('ship it'))
  assert.ok(!searchText(row, 'SRP').includes('ship it'))
})

test('a detail already read is searched by its body, even for a row that carried no preview', () => {
  const plain = item({ number: 5, title: 'Plain', questionId: 'q5' })
  const body = detailText({
    description: 'The quarterly ROADMAP',
    explanation: 'Why now',
    decisions: [{ question: 'Pick?', replies: [{ label: 'Option Z', recommended: false }] }]
  })
  const keys = (read?: Record<string, string>) =>
    buildView({ ...board, items: [plain] }, { bot: null, open: [], uncapped: [], query: 'roadmap', read }, NOW)
      .groups.flatMap((g) => g.rows)
      .map((r) => r.key)
  assert.deepEqual(keys(), [])
  assert.deepEqual(keys({ [plain.key]: body }), [plain.key])
  assert.ok(body.includes('Option Z'))
})

test('closed today counts what closed today, not what was only touched today', () => {
  const tileOf = (items: { lastActivityAt?: number; closedAt?: number }[]) =>
    kpiTiles(board, { items, complete: true }, NOW).find((t) => t.key === 'closedToday')!
  const tile = (items: { lastActivityAt?: number; closedAt?: number }[]) => tileOf(items).count
  assert.equal(tile([{ lastActivityAt: NOW, closedAt: NOW - DAY }]), 0)
  assert.equal(tile([{ lastActivityAt: NOW, closedAt: NOW }]), 1)
  assert.equal(tileOf([{ lastActivityAt: NOW, closedAt: NOW }]).partial, false)
  // an Orca that leaves the closing time out: a row touched today is not counted as closed today, and the
  // count says it may be short
  assert.deepEqual(tileOf([{ lastActivityAt: NOW }]), { ...tileOf([]), count: 0, partial: true })
  assert.deepEqual(tileOf([{ lastActivityAt: NOW - DAY }]), { ...tileOf([]), count: 0, partial: false })
})
