import { assert, test } from 'orca/testing'
import { commandFailure } from './server/exec'
import { loadHost, openChat, showItem } from './worker'
import { DAY, NOW, inLanguage, item } from './test-fixtures'

const envelope = (result: unknown) => JSON.stringify({ ok: true, result })

test('reads every local bot, skips paired-server bots, follows cursors, and names a bot that failed', async () => {
  const calls: string[][] = []
  const runner = async (args: string[]) => {
    calls.push(args)
    if (args[1] === 'list')
      return envelope({
        bots: [
          { name: 'Cofounder' },
          { name: 'Broken' },
          { name: 'Busy' },
          { name: 'Remote', server: { name: 'Team', on: 'Team' } },
          { name: 'Cofounder', server: { name: 'Home', on: 'Home' } }
        ]
      })
    const bot = args.find((a) => a.startsWith('--bot='))?.slice(6)
    if (bot === 'Broken') throw new Error('bot not found')
    if (bot === 'Busy') return envelope({ items: [], nextCursor: 'more' })
    if (!args.some((a) => a.startsWith('--cursor=')))
      return envelope({ items: [{ number: 1, status: 'needs_you', title: 'Un', createdAt: 1 }], nextCursor: 'c1' })
    return envelope({ items: [{ number: 2, status: 'done', title: 'Deux', createdAt: 2 }], nextCursor: null })
  }
  const board = await loadHost({ id: 'local', name: 'local' }, runner, async (names) => ({
    [names[0]]: 'data:image/svg+xml;base64,AA'
  }))
  assert.deepEqual(
    board.items.map((row) => [row.bot, row.number]),
    [['Cofounder', 1]]
  )
  assert.deepEqual(board.failures, [
    { hostId: 'local', bot: 'Broken', reason: 'bot not found' },
    { hostId: 'local', bot: 'Busy', reason: 'coupé à 500 cartes' }
  ])
  assert.deepEqual(board.avatars, { Cofounder: 'data:image/svg+xml;base64,AA' })
  assert.ok(calls.every((args) => args.at(-1) === '--json'))
  assert.ok(calls.every((args) => args.find((a) => a.startsWith('--bot='))?.slice(6) !== 'Remote'))
  assert.ok(
    calls.every((args) => ['list', 'item'].includes(args[1]) && !['set', 'done', 'cancel', 'comment'].includes(args[2]))
  )
})

test('opens the exact bot chat first via --bot, falls back when closed or missing chatId, and classifies errors', async () => {
  const calls: string[][] = []
  const opened: string[] = []
  const open = async (id: string) => void opened.push(id)

  const exactRunner = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
      assert.equal(args.find((a) => a.startsWith('--bot='))?.slice(6), '매니저')
      assert.ok(args.includes('--focus'))
      return envelope({ chatId: args[3], bot: '매니저', focused: true })
    }
    throw new Error('should not fall back to agent list when bot chats open succeeds')
  }
  assert.deepEqual(await openChat(exactRunner, open, 'chat:orca_session_id:chat-1', '매니저'), { opened: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]![3], 'chat-1')
  assert.deepEqual(opened, [])

  // Closed chat falls back to workspace and reports closed code
  const closedRunner = async (args: string[]) => {
    if (args[0] === 'bot') throw new Error('Chat is closed and cannot be reopened')
    return envelope({ agents: [{ orcaSessionId: 'closed-1', worktreeId: 'folder:mgr', workspace: '매니저' }] })
  }
  const closedWithFallback = await openChat(closedRunner, open, 'closed-1', '매니저')
  assert.equal(closedWithFallback.opened, true)
  assert.equal(closedWithFallback.code, 'closed')
  assert.deepEqual(opened, ['folder:mgr'])

  const closedGoneRunner = async (args: string[]) => {
    if (args[0] === 'bot') throw new Error('Chat is closed')
    return envelope({ agents: [] })
  }
  assert.equal((await openChat(closedGoneRunner, open, 'closed-2', '매니저')).code, 'closed')
  assert.equal((await openChat(closedGoneRunner, open, 'closed-2', '매니저')).opened, false)

  // Permission denial and generic CLI failures do not silently fall back
  const permRunner = async (args: string[]) => {
    if (args[0] === 'bot') throw new Error('permission denied: consumer_fenced')
    throw new Error('must not fall back on permission error')
  }
  assert.equal((await openChat(permRunner, open, 'chat-1', '매니저')).code, 'permission')

  const cliFailRunner = async (args: string[]) => {
    if (args[0] === 'bot') throw new Error('runtime socket timeout')
    throw new Error('must not fall back on generic CLI error')
  }
  assert.equal((await openChat(cliFailRunner, open, 'chat-1', '매니저')).code, 'cli_error')

  // Missing owner bot skips `bot chats open` (never calls it without `--bot`) and distinguishes missing_bot when not in agent list
  const missingBotCalls: string[][] = []
  const missingBotRunner = async (args: string[]) => {
    missingBotCalls.push(args)
    return envelope({ agents: [{ orcaSessionId: 'chat-1', worktreeId: 'folder:abc' }] })
  }
  assert.deepEqual(await openChat(missingBotRunner, open, 'chat-1'), { opened: true })
  assert.ok(missingBotCalls.every((args) => args[0] === 'agent'))
  const missingBotGone = await openChat(missingBotRunner, open, 'gone')
  assert.equal(missingBotGone.opened, false)
  assert.equal(missingBotGone.code, 'missing_bot')

  // Missing chatId falls back to matching workspace by bot name
  const botOnlyRunner = async () =>
    envelope({ agents: [{ orcaSessionId: 'home-1', worktreeId: 'folder:bot', workspace: '매니저' }] })
  assert.deepEqual(await openChat(botOnlyRunner, open, null, '매니저'), { opened: true })
  assert.equal(opened.at(-1), 'folder:bot')
})

test('openChat classifies stdout JSON error envelopes (empty stderr): has no open chat, permission, and CLI error', async () => {
  const opened: string[] = []
  const open = async (id: string) => void opened.push(id)
  const failStdout = (code: string, message: string) =>
    commandFailure(
      'orca',
      Object.assign(new Error('Command failed'), { code: '1' }),
      JSON.stringify({ ok: false, error: { code, message } }),
      '',
      20_000
    )

  // Orca 1.4.287 prints "매니저 has no open chat ..." to stdout JSON with empty stderr
  const noOpenChatRunner = async (args: string[]) => {
    if (args[0] === 'bot')
      throw failStdout(
        'invalid_argument',
        '매니저 has no open chat chat-closed. `orca bot chats --bot 매니저` lists them.'
      )
    return envelope({ agents: [{ orcaSessionId: 'home', worktreeId: 'folder:mgr', workspace: '매니저' }] })
  }
  const closedFallback = await openChat(noOpenChatRunner, open, 'chat-closed', '매니저')
  assert.equal(closedFallback.opened, true)
  assert.equal(closedFallback.code, 'closed')
  assert.deepEqual(opened, ['folder:mgr'])

  const noOpenChatGone = await openChat(
    async (args: string[]) => {
      if (args[0] === 'bot') throw failStdout('invalid_argument', '매니저 has no open chat chat-gone.')
      return envelope({ agents: [] })
    },
    open,
    'chat-gone',
    '매니저'
  )
  assert.equal(noOpenChatGone.opened, false)
  assert.equal(noOpenChatGone.code, 'closed')

  // Permission error in stdout JSON with empty stderr must NOT fall back to workspace
  const permStdout = await openChat(
    async (args: string[]) => {
      if (args[0] === 'bot') throw failStdout('consumer_fenced', 'This command runs as another session.')
      throw new Error('must not fall back on permission stdout error')
    },
    open,
    'chat-1',
    '매니저'
  )
  assert.equal(permStdout.opened, false)
  assert.equal(permStdout.code, 'permission')
  assert.match(permStdout.reason ?? '', /consumer_fenced/)

  // Generic CLI error in stdout JSON with empty stderr must NOT fall back to workspace
  const cliStdout = await openChat(
    async (args: string[]) => {
      if (args[0] === 'bot') throw failStdout('runtime_unavailable', 'Orca runtime is starting.')
      throw new Error('must not fall back on generic CLI stdout error')
    },
    open,
    'chat-1',
    '매니저'
  )
  assert.equal(cliStdout.opened, false)
  assert.equal(cliStdout.code, 'cli_error')
  assert.match(cliStdout.reason ?? '', /runtime_unavailable/)

  // Missing executable and closed transport errors must be cli_error with 0 agent-list / workspace fallbacks
  for (const failure of [
    commandFailure('orca', Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' }), '', '', 20_000),
    new Error('orca executable was not found in Orca install folders or PATH'),
    new Error('orca not found'),
    new Error('connection closed'),
    failStdout('transport_error', 'socket closed before response')
  ]) {
    const calls: string[][] = []
    const fallbackOpened: string[] = []
    const result = await openChat(
      async (args: string[]) => {
        calls.push(args)
        throw failure
      },
      async (id: string) => void fallbackOpened.push(id),
      'chat-1',
      '매니저'
    )
    assert.equal(result.opened, false)
    assert.equal(result.code, 'cli_error')
    assert.equal(calls.filter((args) => args[0] === 'agent').length, 0)
    assert.deepEqual(fallbackOpened, [])
  }
})

test("a snooze kept here holds until its date and wins over Orca's earlier one; an ended one is ignored", async () => {
  const { withSnoozes, waitingOnYou } = await import('./worker')
  const board = {
    loadedAt: NOW,
    failures: [],
    avatars: {},
    hosts: [],
    selectedHosts: ['local'],
    snoozedHere: [],
    items: [item({ number: 1 }), item({ number: 2, snoozedUntil: NOW + DAY }), item({ number: 3 })]
  }
  const snoozed = withSnoozes(board, { '1': NOW + 2 * DAY, '2': NOW + 3 * DAY, '3': NOW - 1 }, NOW)
  assert.deepEqual(
    snoozed.items.map((row) => row.snoozedUntil),
    [NOW + 2 * DAY, NOW + 3 * DAY, null]
  )
  assert.deepEqual(snoozed.snoozedHere, ['1', '2'])
  assert.deepEqual(
    waitingOnYou(snoozed, NOW).map((row) => row.number),
    [3]
  )
  // the day comes: the item waits on you again
  assert.deepEqual(
    waitingOnYou(snoozed, NOW + 2 * DAY + 1).map((row) => row.number),
    [1, 3]
  )
})

test('the first read notifies nothing; later, one arrival names its bot and several are summed up', async () => {
  const { arrivals, notificationOf, attentionLine } = await import('./worker')
  const a = item({ number: 1, bot: 'Cofounder', title: 'Choisir' })
  const b = item({ number: 2, bot: 'Release Manager' })
  assert.deepEqual(arrivals(null, [a]), [])
  assert.deepEqual(arrivals(new Map([[1, 'Cofounder']]), [a, b]), [b])
  assert.deepEqual(notificationOf([a]), { title: 'Cofounder a besoin de toi', body: '1 Choisir' })
  assert.deepEqual(notificationOf([a, b]), {
    title: "2 nouvelles cartes t'attendent",
    body: 'Cofounder, Release Manager'
  })
  assert.equal(notificationOf([]), null)
  assert.deepEqual(attentionLine([a, b]), {
    text: 'À traiter 2 · En cours 0',
    tone: 'warning',
    tooltip: "Bot Inbox : 2 cartes t'attendent chez 2 bots"
  })
  assert.equal(attentionLine([]).tone, 'neutral')
})

test('an unreadable bot keeps its items known, so its answer is no flood, and the count says it is a floor', async () => {
  const { nextKnown, arrivals, attentionLine } = await import('./worker')
  const a = item({ number: 1, bot: 'Cofounder' })
  const b = item({ number: 2, bot: 'Broken' })
  const known = nextKnown(
    new Map([
      [1, 'Cofounder'],
      [2, 'Broken']
    ]),
    [a],
    [{ hostId: 'local', bot: 'Broken', reason: 'offline' }]
  )
  assert.deepEqual([...known.keys()], [1, 2])
  assert.deepEqual(arrivals(known, [a, b]), [])
  assert.deepEqual(attentionLine([a], ['Broken']), {
    text: 'À traiter 1+ · En cours 0+',
    tone: 'warning',
    tooltip: "Bot Inbox : 1 carte t'attend\nBroken illisible"
  })
})

test('an answer goes to the chat that owns the item, only while the item still waits on you', async () => {
  const { answerItem } = await import('./worker')
  const calls: string[][] = []
  let status = 'needs_you'
  const runner = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'bot')
      return envelope({
        item: {
          number: 62,
          status,
          title: 'Jeton Sentry',
          owner: { name: 'Security Officer' },
          question: { eventId: 'e1066' }
        }
      })
    return envelope({ sent: true })
  }
  assert.deepEqual(
    await answerItem(runner, 62, [{ question: 'Tu les changes ?', reply: '  Oui\u0007 ' }], null, 'e1066', {}),
    {
      sent: true,
      question: 'e1066',
      deliveryOnly: true
    }
  )
  const send = calls.find((args) => args[0] === 'orchestration')!
  assert.deepEqual(send.slice(0, 10), [
    'orchestration',
    'send',
    '--from',
    'plugin:bot-inbox',
    '--to',
    'bot:Security Officer',
    '--type',
    'handoff',
    '--item',
    '62'
  ])
  assert.match(send[send.indexOf('--body') + 1]!, /Question : Tu les changes \?\nRéponse : Oui\n/)
  calls.length = 0
  status = 'done'
  assert.deepEqual(await answerItem(runner, 62, [{ question: 'Q', reply: 'Oui' }], null, 'e1066', {}), {
    sent: false,
    reason: "La carte n'attend plus ta réponse",
    error: "La carte n'attend plus ta réponse"
  })
  assert.ok(calls.every((args) => args[0] !== 'orchestration'))
  assert.deepEqual(await answerItem(runner, 62, [{ question: 'Q', reply: '   ' }], null, 'e1066', {}), {
    sent: false,
    reason: 'Choisis ou écris une réponse',
    error: 'Choisis ou écris une réponse'
  })
})

test('blocks sending and marks stale when the open question changed before submission', async () => {
  const { answerItem } = await import('./worker')
  const calls: string[][] = []
  const runner = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'bot')
      return envelope({
        item: {
          status: 'needs_you',
          title: 'T',
          owner: { name: 'Cofounder' },
          question: { eventId: 'e2000' }
        }
      })
    throw new Error('must never send on stale question')
  }
  const result = await answerItem(runner, 5, [{ question: 'Old Q', reply: 'Oui' }], null, 'e1066', {})
  assert.equal(result.sent, false)
  assert.equal(result.stale, true)
  assert.ok(result.error)
  assert.ok(calls.every((args) => args[0] !== 'orchestration'))
})

test('cached detail questionEventId prevents submitting an old detail against a newer board question', async () => {
  const { answerItem } = await import('./worker')
  const cachedDetail = await showItem(
    async () =>
      envelope({
        item: {
          description: null,
          question: {
            eventId: 'e100',
            text: 'Question A?',
            decisions: [{ question: 'Question A?', replies: [{ label: 'Yes', recommended: true }] }]
          }
        },
        events: []
      }),
    5
  )
  assert.equal(cachedDetail.questionEventId, 'e100')

  const calls: string[][] = []
  const latestRunner = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'bot')
      return envelope({
        item: {
          status: 'needs_you',
          title: 'T',
          owner: { name: 'Cofounder' },
          question: { eventId: 'e200', text: 'Question B?' }
        }
      })
    throw new Error('must never send stale cached detail')
  }
  const result = await answerItem(
    latestRunner,
    5,
    [{ question: cachedDetail.decisions[0]!.question, reply: 'Yes' }],
    null,
    cachedDetail.questionEventId,
    {}
  )
  assert.equal(result.sent, false)
  assert.equal(result.stale, true)
  assert.ok(calls.every((args) => args[0] !== 'orchestration'))
})

test('surfaces sender rejection or CLI failure cleanly without crashing (including stdout JSON envelopes), and omits --from in injected sessions', async () => {
  const { answerItem } = await import('./worker')
  const calls: string[][] = []
  const failingRunner = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'bot')
      return envelope({
        item: { status: 'needs_you', title: 'T', owner: { name: 'Cofounder' }, question: { eventId: 'e1' } }
      })
    throw commandFailure(
      'orca',
      Object.assign(new Error('Command failed'), { code: '1' }),
      JSON.stringify({ ok: false, error: { code: 'consumer_fenced', message: 'Drop --from: session fenced.' } }),
      '',
      20_000
    )
  }
  const failed = await answerItem(failingRunner, 5, [{ question: 'Q', reply: 'Oui' }], null, 'e1', {})
  assert.equal(failed.sent, false)
  assert.equal(failed.stale, undefined)
  assert.match(failed.error ?? '', /consumer_fenced/)
  assert.match(failed.error ?? '', /session fenced/)

  const sessionCalls: string[][] = []
  const sessionRunner = async (args: string[]) => {
    sessionCalls.push(args)
    if (args[0] === 'bot')
      return envelope({
        item: { status: 'needs_you', title: 'T', owner: { name: 'Cofounder' }, question: { eventId: 'e1' } }
      })
    return envelope({ messageId: 'msg_1' })
  }
  const ok = await answerItem(sessionRunner, 5, [{ question: 'Q', reply: 'Oui' }], null, 'e1', {
    ORCA_AGENT_SESSION_ID: 'sess-123'
  })
  assert.equal(ok.sent, true)
  const sentArgs = sessionCalls.find((args) => args[0] === 'orchestration')!
  assert.equal(sentArgs.includes('--from'), false)
})

test('a question already answered from here is not answered twice, and a new question can be', async () => {
  const { answerItem } = await import('./worker')
  let question = 'e1066'
  const runner = async (args: string[]) =>
    args[0] === 'bot'
      ? envelope({
          item: { status: 'needs_you', title: 'T', owner: { name: 'Cofounder' }, question: { eventId: question } }
        })
      : envelope({ sent: true })
  const dup = await answerItem(runner, 5, [{ question: 'Q', reply: 'Oui' }], 'e1066', 'e1066', {})
  assert.equal(dup.sent, false)
  assert.match(dup.reason ?? '', /Cofounder/)
  question = 'e2000'
  assert.equal((await answerItem(runner, 5, [{ question: 'Q', reply: 'Oui' }], 'e1066', 'e2000', {})).sent, true)
})

test('a delivered handoff keeps the item honestly in needs_you until Orca moves it or replaces its question', async () => {
  const { withAnswers, waitingOnYou } = await import('./worker')
  const at = NOW - 60_000
  const board = {
    loadedAt: NOW,
    failures: [],
    avatars: {},
    hosts: [],
    selectedHosts: ['local'],
    snoozedHere: [],
    items: [
      item({ number: 1, questionId: 'e1' }),
      item({ number: 2, questionId: 'e9' }),
      item({ number: 3, questionId: 'e3' })
    ]
  }
  const shown = withAnswers(board, { '1': { question: 'e1', at }, '2': { question: 'e2', at } })
  assert.deepEqual(
    shown.items.map((row) => [row.number, row.status, row.answeredAt]),
    [
      [1, 'needs_you', at],
      [2, 'needs_you', null],
      [3, 'needs_you', null]
    ]
  )
  assert.deepEqual(
    waitingOnYou(shown, NOW).map((row) => row.number),
    [1, 2, 3]
  )
})

test('on an English machine the bot gets its answer in English, and the status bar and notifications speak it', async () => {
  const { answerBody, answerItem, attentionLine, notificationOf, failedLine } = await import('./worker')
  await inLanguage('en', async () => {
    assert.equal(
      answerBody(62, 'Sentry token', [{ question: 'Rotate them?', reply: 'Yes' }]),
      [
        'Answer from your owner to item 62 "Sentry token", sent from the Bot Inbox panel.',
        '',
        'Question: Rotate them?\nAnswer: Yes',
        '',
        'Carry on accordingly, then reply in this chat or update item 62 with orca bot item comment or set.'
      ].join('\n')
    )
    assert.match(
      answerBody(5, 'T', [
        { question: 'A?', reply: 'x' },
        { question: 'B?', reply: 'y' }
      ]),
      /\n- A\?\n {2}Answer: x\n- B\?\n {2}Answer: y\n/
    )
    const calls: string[][] = []
    const runner = async (args: string[]) => {
      calls.push(args)
      return args[0] === 'bot'
        ? envelope({
            item: { status: 'needs_you', title: 'T', owner: { name: 'Cofounder' }, question: { eventId: 'e1' } }
          })
        : envelope({ sent: true })
    }
    await answerItem(runner, 5, [{ question: 'Q', reply: 'Yes' }], null, 'e1', {})
    const send = calls.find((args) => args[0] === 'orchestration')!
    assert.equal(send[send.indexOf('--subject') + 1], 'Your answer to item 5')
    assert.deepEqual(await answerItem(runner, 5, [{ question: 'Q', reply: ' ' }], null, 'e1', {}), {
      sent: false,
      reason: 'Pick or write an answer',
      error: 'Pick or write an answer'
    })
    const a = item({ number: 1, bot: 'Cofounder', title: 'Pick' })
    const b = item({ number: 2, bot: 'Release Manager' })
    assert.deepEqual(attentionLine([a, b], ['Broken']), {
      text: '2+ need you · 0+ active',
      tone: 'warning',
      tooltip: 'Bot Inbox: 2 items need you across 2 bots\nBroken unreadable'
    })
    assert.equal(attentionLine([a]).tooltip, 'Bot Inbox: 1 item needs you')
    assert.equal(attentionLine([]).tooltip, 'Bot Inbox: nothing needs you')
    assert.equal(failedLine('timeout').tooltip, 'Bot Inbox: could not read the bots (timeout)')
    assert.deepEqual(notificationOf([a]), { title: 'Cofounder needs you', body: '1 Pick' })
    assert.equal(notificationOf([a, b])?.title, '2 new items need you')
  })
})
