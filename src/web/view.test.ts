import { assert, test } from 'orca/testing'
import { t } from '../i18n'
import type { Board, HostInfo, LinkedPr } from '../protocol'
import { DAY, NOW, inLanguage, item } from '../test-fixtures'
import {
  buildView as buildCurrentView,
  DEFAULT_OPEN,
  hostChips,
  hostNames,
  initials,
  isDetailFresh,
  moreLabel,
  NEEDS_YOU_CAP,
  pruneStaleDetails,
  prSummary,
  ROW_CAP,
  snoozeChoices,
  toggleHost
} from './view'

const board = (items: Board['items'], avatars: Board['avatars'] = {}): Board => ({
  loadedAt: NOW,
  failures: [],
  items,
  avatars,
  hosts: [],
  selectedHosts: ['local'],
  snoozedHere: []
})
const buildView = (data: Board, choices: Parameters<typeof buildCurrentView>[1]) => buildCurrentView(data, choices, NOW)
const chosen = { bot: null, open: DEFAULT_OPEN, uncapped: [] }

const sample = board(
  [
    item({ number: 81, bot: 'Release Manager', createdAt: NOW - 8 * DAY }),
    item({ number: 82, bot: 'Release Manager', createdAt: NOW - DAY }),
    item({ number: 23, bot: 'DevEx Engineer', createdAt: NOW - 2 * DAY }),
    item({ number: 88, bot: 'Bot Father', status: 'waiting' }),
    item({ number: 98, bot: 'Bot Father', status: 'in_progress' })
  ],
  { 'Release Manager': 'data:image/svg+xml;base64,AA' }
)

test('the header says how many wait, at how many bots, and since when', () => {
  const view = buildView(sample, chosen)
  assert.equal(view.headline, "3 cartes t'attendent chez 2 bots")
  assert.equal(view.since, 'La plus ancienne depuis le 17/11.')
  assert.equal(buildView(board([item({ number: 1, createdAt: NOW - 3 * DAY })]), chosen).headline, "1 carte t'attend")
  assert.equal(
    buildView(board([item({ number: 1, createdAt: NOW - 3 * DAY })]), chosen).since,
    'La plus ancienne depuis 3 j.'
  )
})

test('the bot strip puts who waits on you first, with its mascot', () => {
  assert.deepEqual(
    buildView(sample, chosen).bots.map((bot) => [bot.name, bot.needsYou, bot.open, bot.avatar !== null]),
    [
      ['Release Manager', 2, 2, true],
      ['DevEx Engineer', 1, 1, false],
      ['Bot Father', 0, 2, false]
    ]
  )
})

test('groups come in order, waiting folded, and a long group shows six rows then the rest', () => {
  const view = buildView(sample, chosen)
  assert.deepEqual(
    view.groups.map((group) => [group.label, group.count, group.open]),
    [
      ['Besoin de toi', 3, true],
      ['En cours', 1, true],
      ['En attente', 1, false]
    ]
  )
  const needs = board(Array.from({ length: NEEDS_YOU_CAP + 3 }, (_, at) => item({ number: at + 1 })))
  const [capped] = buildView(needs, chosen).groups
  assert.deepEqual([capped.rows.length, capped.hidden, capped.canCollapse], [NEEDS_YOU_CAP, 3, false])
  assert.equal(moreLabel(capped.hidden), 'Voir les 3 autres')
  assert.equal(moreLabel(1), "Voir l'autre carte")
  const [all] = buildView(needs, { ...chosen, uncapped: ['needs_you'] }).groups
  assert.deepEqual([all.rows.length, all.hidden, all.canCollapse], [NEEDS_YOU_CAP + 3, 0, true])
  const waiting = board(Array.from({ length: ROW_CAP + 2 }, (_, at) => item({ number: at + 1, status: 'waiting' })))
  const [folded] = buildView(waiting, { ...chosen, open: ['waiting'] }).groups
  assert.deepEqual([folded.rows.length, folded.hidden], [ROW_CAP, 2])
})

test('filters narrow the list, fall back when their value left, and tell a filtered list from an empty one', () => {
  assert.deepEqual(
    buildView(sample, { ...chosen, bot: JSON.stringify(['local', 'Bot Father']) }).groups.map((group) => group.label),
    ['En cours', 'En attente']
  )
  assert.equal(buildView(sample, { ...chosen, bot: JSON.stringify(['local', 'Bot Father']) }).headline, null)
  assert.equal(
    buildView(sample, { ...chosen, bot: JSON.stringify(['local', 'Release Manager']) }).headline,
    "Release Manager : 2 cartes t'attendent"
  )
  assert.equal(buildView(sample, { ...chosen, bot: JSON.stringify(['local', 'Gone']) }).bot, null)
  assert.equal(
    buildView(board(sample.items.filter((row) => row.bot !== 'DevEx Engineer')), {
      ...chosen,
      bot: JSON.stringify(['local', 'DevEx Engineer'])
    }).bot,
    null
  )
  assert.equal(buildView(board([]), chosen).empty, 'none')
})

test('a snoozed item leaves its group and the count for a folded Reportées group, soonest first', () => {
  const view = buildView(
    board([
      item({ number: 1 }),
      item({ number: 2, snoozedUntil: NOW + 3 * DAY }),
      item({ number: 3, status: 'in_progress', snoozedUntil: NOW + DAY })
    ]),
    { bot: null, open: DEFAULT_OPEN, uncapped: [] }
  )
  assert.equal(view.headline, "1 carte t'attend")
  assert.deepEqual(
    view.groups.map((group) => [group.status, group.open, group.rows.map((row) => row.number)]),
    [
      ['needs_you', true, [1]],
      ['snoozed', false, [3, 2]]
    ]
  )
})

test('a pull request reads worst first: failing checks, running, open, draft, unchecked, then done', () => {
  const pr = (fields: Partial<LinkedPr>): LinkedPr => ({
    repo: 'a/b',
    number: 1,
    url: 'u',
    title: null,
    state: 'open',
    checks: null,
    ...fields
  })
  const labels = [
    pr({ state: 'merged' }),
    pr({ state: null }),
    pr({ state: 'draft' }),
    pr({ checks: 'success' }),
    pr({ checks: 'pending' }),
    pr({ checks: 'failure' })
  ]
    .sort((x, y) => prSummary(x).rank - prSummary(y).rank)
    .map((one) => prSummary(one).label)
  assert.deepEqual(labels, ['checks en échec', 'checks en cours', 'checks OK', 'brouillon', '#1', 'mergée'])
})

test('a snooze ends on a later morning at nine: tomorrow, the next Monday, a week out', () => {
  // a Wednesday afternoon
  const now = new Date(2026, 10, 25, 15, 30).getTime()
  assert.deepEqual(
    snoozeChoices(now).map((choice) => [choice.label, new Date(choice.until).toString().slice(0, 21)]),
    [
      ['demain', new Date(2026, 10, 26, 9).toString().slice(0, 21)],
      ['lundi', new Date(2026, 10, 30, 9).toString().slice(0, 21)],
      ['dans une semaine', new Date(2026, 11, 2, 9).toString().slice(0, 21)]
    ]
  )
})

test('on a Sunday Monday is tomorrow, and on a Monday it is a week out: each day is offered once', () => {
  const sunday = new Date(2026, 10, 29, 15).getTime()
  const monday = new Date(2026, 10, 30, 15).getTime()
  assert.deepEqual(
    snoozeChoices(sunday).map((choice) => choice.label),
    ['demain', 'dans une semaine']
  )
  assert.deepEqual(
    snoozeChoices(monday).map((choice) => choice.label),
    ['demain', 'lundi']
  )
  assert.match(snoozeChoices(sunday)[0]!.name, /^Reporter à lundi 30 novembre, 9 h$/)
})

test('the English header counts with plurals, and the folds and snoozes read in English', async () => {
  await inLanguage('en', () => {
    const view = buildView(sample, chosen)
    assert.equal(view.headline, '3 items need you across 2 bots')
    assert.equal(view.since, 'Oldest one waiting since Nov 17.')
    assert.equal(buildView(board([item({ number: 1, createdAt: NOW - 3 * DAY })]), chosen).headline, '1 item needs you')
    assert.equal(
      buildView(sample, { ...chosen, bot: JSON.stringify(['local', 'Release Manager']) }).headline,
      'Release Manager: 2 items need you'
    )
    assert.deepEqual(
      view.groups.map((group) => group.label),
      ['Needs you', 'In progress', 'Waiting']
    )
    assert.equal(moreLabel(1), 'Show 1 more')
    assert.equal(moreLabel(3), 'Show 3 more')
    assert.equal(
      prSummary({ repo: 'a/b', number: 1, url: 'u', title: null, state: 'open', checks: 'failure' }).label,
      'checks failing'
    )
    const sunday = new Date(2026, 10, 29, 15).getTime()
    assert.deepEqual(
      snoozeChoices(sunday).map((choice) => [choice.label, choice.name, choice.when]),
      [
        ['tomorrow', 'Snooze until Monday, November 30, 9 AM', 'Mon, Nov 30, 9 AM'],
        ['in a week', 'Snooze until Sunday, December 6, 9 AM', 'Sun, Dec 6, 9 AM']
      ]
    )
  })
})

test('stale cached details are detected and pruned when the board item moves to a new question eventId', () => {
  const oldDetail = { questionEventId: 'e100' }
  const freshDetail = { questionEventId: 'e200' }
  const updatedBoardItems = [item({ number: 1, questionId: 'e200' }), item({ number: 2, questionId: 'e200' })]
  assert.equal(isDetailFresh(oldDetail, updatedBoardItems[0]!), false)
  assert.equal(isDetailFresh(freshDetail, updatedBoardItems[1]!), true)

  const cached: Record<number, { status: string; detail?: { questionEventId: string } }> = {
    1: { status: 'ready', detail: oldDetail },
    2: { status: 'ready', detail: freshDetail },
    3: { status: 'loading' }
  }
  const pruned = pruneStaleDetails(cached, updatedBoardItems)
  assert.equal(1 in pruned, false)
  assert.equal(pruned[2]?.detail?.questionEventId, 'e200')
  assert.equal(3 in pruned, false)
})

const srp: HostInfo = { id: 'local', name: 'SRP', reachable: true, readBots: ['CEO'] }
const home: HostInfo = { id: 'env-home', name: 'MyHome', reachable: true, readBots: ['CEO'] }
const multi = (fields: Partial<Board> = {}): Board => ({
  ...board([
    item({ number: 1, bot: 'CEO', hostName: 'SRP' }),
    item({ number: 1, bot: 'CEO', hostId: 'env-home', hostName: 'MyHome' }),
    item({ number: 2, bot: 'QA', hostId: 'env-home', hostName: 'MyHome' })
  ]),
  avatars: { CEO: 'data:image/svg+xml;base64,AA', QA: 'data:image/svg+xml;base64,BB' },
  hosts: [srp, home],
  selectedHosts: ['local', 'env-home'],
  ...fields
})

test('the host chips stay away until a remote server is paired, then show each host and its state', () => {
  assert.deepEqual(hostChips(multi({ hosts: [srp], selectedHosts: ['local'] })), [])
  assert.deepEqual(hostChips(multi({ hosts: [], selectedHosts: ['local'] })), [])
  const state = (data: Board) => hostChips(data).map((chip) => [chip.name, chip.selected, chip.last, chip.state])
  assert.deepEqual(state(multi()), [
    ['SRP', true, false, 'ok'],
    ['MyHome', true, false, 'ok']
  ])
  assert.deepEqual(state(multi({ hosts: [srp, { id: 'env-home', name: 'MyHome' }], selectedHosts: ['local'] })), [
    ['SRP', true, true, 'ok'],
    ['MyHome', false, false, 'ok']
  ])
  assert.deepEqual(state(multi({ hosts: [srp, { id: 'env-home', name: 'MyHome' }] }))[1], [
    'MyHome',
    true,
    false,
    'reading'
  ])
  assert.equal(hostChips(multi({ failures: [{ hostId: 'env-home', bot: 'QA', reason: 'cut' }] }))[1]!.state, 'partial')
  const offline = hostChips(multi({ hosts: [srp, { ...home, reachable: false, error: 'timeout' }] }))[1]!
  assert.deepEqual([offline.state, offline.reason], ['failed', 'timeout'])
  // a selection on its way is drawn before the worker confirms it
  assert.deepEqual(
    hostChips(multi(), ['env-home']).map((chip) => [chip.selected, chip.last]),
    [
      [false, false],
      [true, true]
    ]
  )
})

test('pressing a host adds it or takes it away in board order, and never takes the last one', () => {
  const data = multi()
  assert.deepEqual(toggleHost(data, ['env-home'], 'local'), ['local', 'env-home'])
  assert.deepEqual(toggleHost(data, ['local', 'env-home'], 'local'), ['env-home'])
  assert.equal(toggleHost(data, ['local'], 'local'), null)
  // a host that left the catalog is not sent back: the worker would refuse the whole selection
  assert.deepEqual(toggleHost(data, ['gone', 'local'], 'env-home'), ['local', 'env-home'])
  assert.equal(toggleHost(data, ['gone', 'local'], 'local'), null)
})

test('hosts have names even when Orca gives this computer none or two of them share one', async () => {
  assert.deepEqual(hostNames({ hosts: [{ id: 'local', name: 'local' }, home] }), {
    local: 'Cet ordinateur',
    'env-home': 'MyHome'
  })
  assert.deepEqual(
    hostNames({
      hosts: [
        { id: 'local', name: 'MyHome' },
        { id: 'aaaa-111111', name: 'MyHome' },
        { id: 'aaaa-222222', name: 'MyHome' }
      ]
    }),
    { local: 'MyHome', 'aaaa-111111': 'MyHome (111111)', 'aaaa-222222': 'MyHome (222222)' }
  )
  // ids that end alike show as much of their end as tells them apart, up to the whole id
  const twins = (...ids: string[]) =>
    Object.values(hostNames({ hosts: [srp, ...ids.map((id) => ({ id, name: 'MyHome' }))] }))
  assert.deepEqual(twins('aa-1-000000', 'aa-2-000000'), ['SRP', 'MyHome (1-000000)', 'MyHome (2-000000)'])
  assert.deepEqual(twins('000000', 'b000000'), ['SRP', 'MyHome (000000)', 'MyHome (b000000)'])
  // a server that already carries the name a short suffix would make
  const named = hostNames({
    hosts: [
      { id: 'aa-111111', name: 'MyHome' },
      { id: 'bb-222222', name: 'MyHome' },
      { id: 'cc-333333', name: 'MyHome (111111)' }
    ]
  })
  assert.equal(new Set(Object.values(named)).size, 3)
  await inLanguage('en', () =>
    assert.equal(hostNames({ hosts: [{ id: 'local', name: 'local' }] }).local, 'This computer')
  )
})

test('host names appear once a remote host is read, and bots of one name are told apart by host', () => {
  assert.equal(buildView(sample, chosen).hostNames, null)
  assert.ok(buildView(sample, chosen).bots.every((chip) => chip.host === null && !chip.shared))
  // a paired server that is not selected adds no badge
  const localOnly = multi({ selectedHosts: ['local'], items: [item({ number: 1, bot: 'CEO' })] })
  assert.equal(buildView(localOnly, chosen).hostNames, null)

  const view = buildView(multi(), chosen)
  assert.deepEqual(view.hostNames, { local: 'SRP', 'env-home': 'MyHome' })
  assert.deepEqual(
    view.bots.map((chip) => [chip.name, chip.host, chip.shared, chip.remote, chip.avatar !== null]),
    [
      ['CEO', 'MyHome', true, true, false],
      ['CEO', 'SRP', true, false, true],
      ['QA', 'MyHome', false, true, false]
    ]
  )
  const keysFor = (hostId: string, bot: string) =>
    buildView(multi(), { ...chosen, bot: JSON.stringify([hostId, bot]) }).groups.flatMap((group) =>
      group.rows.map((row) => row.key)
    )
  assert.deepEqual(keysFor('env-home', 'CEO'), ['env-home:1'])
  assert.deepEqual(keysFor('local', 'CEO'), ['1'])
  const headline = (hostId: string, bot: string) =>
    buildView(multi(), { ...chosen, bot: JSON.stringify([hostId, bot]) }).headline
  assert.equal(headline('env-home', 'CEO'), "CEO · MyHome : 1 carte t'attend")
  assert.equal(headline('env-home', 'QA'), "QA : 1 carte t'attend")
})

test('a bot without a mascot gets two letters, whatever its name is made of', () => {
  assert.deepEqual(['CEO', 'Bot Father', 'QA, PR 담당', '기획자', '🚀 Rocket', 'x', '  '].map(initials), [
    'CE',
    'BF',
    'QP',
    '기획',
    'RO',
    'X',
    ''
  ])
})

test('the host and chat-first strings exist in both languages, the French ones in the polite form', async () => {
  const texts = () => {
    const { panel, remoteReadOnly, unknownHost } = t()
    return [
      panel.chooseHosts,
      panel.thisComputer,
      panel.onHost('CEO', 'H'),
      panel.hostShow('H'),
      panel.hostHide('H'),
      panel.hostLast,
      panel.hostReading,
      panel.hostUnreachable('why'),
      panel.hostUnreachable(null),
      panel.hostsUpdating,
      panel.hostsFailed,
      panel.itemOn('H'),
      panel.itemOnRemote('H'),
      panel.readOnly,
      panel.deliveryOnly,
      panel.openingChat,
      panel.replyTip('Yes', 'CEO'),
      panel.keys.send,
      panel.botTitle('CEO', 2, 3),
      panel.botLabel('CEO', 2),
      panel.waitLine.needsYou,
      panel.botAsks,
      panel.ownAnswer,
      panel.yourAnswer,
      panel.writeOwn,
      panel.write,
      panel.you,
      t().alreadyAnswered('CEO'),
      t().questionChanged,
      t().sendFailedOpenChat('why'),
      // the name of the status itself, which these two quote, keeps its own form
      panel.sentTo('CEO').replace(t().status.needs_you, ''),
      panel.deliveredPending('CEO', '9:00').replace(t().status.needs_you, ''),
      remoteReadOnly,
      unknownHost
    ]
  }
  const french = texts()
  let english: string[] = []
  await inLanguage('en', () => {
    english = texts()
    assert.match(t().panel.deliveryOnly, /push, PR, merge.*Open chat or the Orca item/)
    assert.match(t().remoteReadOnly, /read-only.*Open chat/)
  })
  assert.ok([...french, ...english].every((text) => text.trim().length > 0))
  // only the bot and host pair reads the same in both
  assert.deepEqual(
    french.filter((text, at) => text === english[at]),
    ['CEO · H']
  )
  assert.ok(
    french.every(
      (text) =>
        !/(?<!\p{L})(?:tu|te|t['’]\p{L}+|toi|ton|ta|tes|ouvre|choisis|écris|relis|sélectionne)(?!\p{L})/iu.test(text)
    )
  )
  assert.match(t().panel.deliveryOnly, /push, PR, merge.*ouvrez le chat/)
  assert.match(t().remoteReadOnly, /lecture seule.*Ouvrez le chat/)
})
