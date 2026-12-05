import { spawnSync } from 'node:child_process'
import { t } from '../i18n'
import { test, assert } from 'orca/testing'
import { item } from '../test-fixtures'
import {
  actionPayload,
  buildWebhookSetupCommand,
  deliver,
  redactUrls,
  validateUrl,
  UnknownDelivery,
  WebhookStore
} from './webhooks'
import { pendingTracker } from './pending'

test('webhook endpoints accept HTTPS or explicit loopback HTTP only and errors mask nested causes', () => {
  for (const url of ['https://site.example/private', 'http://localhost:42/x', 'http://127.0.0.1/x', 'http://[::1]/x'])
    assert.ok(validateUrl(url))
  for (const url of [
    'http://example.org',
    'http://127.1',
    'https://user:password@site.org',
    'https://@site.org',
    'file:///tmp/no',
    'javascript:x',
    ' https://example.org',
    'https://example.org/a b',
    'http://localhost.example.org'
  ])
    assert.throws(() => validateUrl(url))
  const hidden = 'https://example.org/private'
  const failure = new AggregateError([new Error(hidden, { cause: new Error(hidden) }), new Error(hidden)], hidden, {
    cause: new Error(hidden)
  })
  const message = redactUrls(failure)
  assert.equal(message.match(/\[redacted-url\]/g)?.length, 5)
  assert.ok(!message.includes('example.org'))
})

function keyring(rejectWrite = (_key: string) => false, rejectDelete = (_key: string) => false) {
  const secrets = new Map<string, string>(),
    storage = new Map<string, Awaited<ReturnType<import('orca/worker').OrcaWorkerApi['storage']['get']>>>(),
    logs: string[] = []
  let failed = false
  const store = new WebhookStore(
    {
      get: async (k) => {
        if (failed) throw Error('private-path')
        return secrets.get(k) ?? null
      },
      set: async (k, v) => {
        if (rejectWrite(k)) throw Error('private-path')
        secrets.set(k, v)
      },
      delete: async (k) => {
        if (rejectDelete(k)) throw Error('private-path')
        secrets.delete(k)
      }
    },
    {
      get: async (k) => storage.get(k) ?? null,
      set: async (k, v) => {
        storage.set(k, v)
      }
    },
    (m) => logs.push(m)
  )
  return {
    store,
    secrets,
    storage,
    logs,
    fail: (value: boolean) => {
      failed = value
    }
  }
}
test('parallel webhook writes merge by host and bot and never include bearer paths in metadata', async () => {
  const { store, secrets, storage } = keyring()
  const targets = ['local', 'remote'].map((hostId) => ({ hostId, bot: 'CEO' }))
  await Promise.all(targets.map(({ hostId, bot }) => store.save(hostId, bot, 'https://example.org/secret-' + hostId)))
  assert.deepEqual([...secrets.keys()], ['actionWebhook:local:CEO', 'actionWebhook:remote:CEO'])
  assert.ok(!JSON.stringify([...storage]).includes('secret-'))
  const data = await store.metadata(targets)
  assert.equal(data[1]?.isRemote, true)
  assert.ok(!JSON.stringify(data).includes('secret-'))
  await store.save('local', 'CEO', '')
  assert.equal(await store.lookup('remote', 'CEO'), 'https://example.org/secret-remote')
  assert.equal(await store.lookup('local', 'CEO'), undefined)
  const cmd = buildWebhookSetupCommand('CEO')
  assert.equal(cmd.match(/pick=([^']+)/)?.[1]?.split(',').length, 12)
  for (const part of [
    'subject-from=body.action_id',
    'body.expected_version',
    'answer_decision',
    'done',
    'cancel',
    'comment',
    'reopen',
    'Never output or store'
  ])
    assert.ok(cmd.includes(part))
})

test('action validation enforces state, required text, limits and nulls for unused fields', () => {
  const row = item({ number: 1 })
  const base = { bot: row.bot, number: row.number }
  const closed = { ...row, status: 'done' as const }
  assert.throws(() => actionPayload(row, { ...base, action: 'cancel' }))
  assert.throws(() => actionPayload(row, { ...base, action: 'reopen' }))
  assert.throws(() => actionPayload(closed, { ...base, action: 'done' }))
  assert.throws(() =>
    actionPayload(closed, { ...base, action: 'answer_decision', decisionQuestion: 'Q', replyText: 'A' })
  )
  assert.throws(() => actionPayload(row, { ...base, action: 'answer_decision', decisionQuestion: 'Q' }))
  assert.throws(() => actionPayload(row, { ...base, action: 'comment', text: 'a'.repeat(4001) }))
  assert.equal(actionPayload(closed, { ...base, action: 'comment', text: 'a'.repeat(4000) }).text?.length, 4000)
  assert.equal(actionPayload(closed, { ...base, action: 'reopen' }).note, null)
  assert.equal(actionPayload(row, { ...base, action: 'cancel', reason: 'why' }).reason, 'why')
  assert.equal(
    actionPayload(row, { ...base, action: 'answer_decision', decisionQuestion: 'Q', selectedOption: 'A' }).reply_text,
    null
  )
})
test('delivery retries transport failures and transient HTTP with identical payloads, ids and fresh 15s deadlines', async () => {
  const payload = actionPayload(item({ number: 1 }), { bot: 'CEO', number: 1, action: 'done' })
  for (const status of [0, 408, 429, 500, 503, 400, 401, 403, 404]) {
    const delays: number[] = [],
      timeouts: number[] = []
    await assert.rejects(
      deliver(
        'https://example.org/private',
        payload,
        async (_url, init) => {
          assert.equal(init?.body, JSON.stringify(payload))
          assert.equal(new Headers(init?.headers).get('x-orca-bot-inbox-action'), payload.action_id)
          assert.equal(init?.redirect, 'manual')
          if (!status) throw new Error('private-path %2Fprivate https://example.org/private')
          return new Response(null, { status })
        },
        async (ms) => {
          delays.push(ms)
        },
        (ms) => {
          timeouts.push(ms)
          return new AbortController().signal
        }
      ),
      status
        ? new RegExp(String(status))
        : (e: unknown) => e instanceof UnknownDelivery && e.message === t().webhook.uncertain
    )
    const retry = [0, 408, 429, 500, 503].includes(status)
    assert.deepEqual(delays, retry ? [600, 1800] : [])
    assert.deepEqual(timeouts, retry ? [15000, 15000, 15000] : [15000])
  }
})

for (const statuses of [
  [0, 0, 0],
  [0, 500, 503],
  [0, 403]
]) {
  test('a timed-out POST remains unconfirmed after ' + statuses.join(', '), async () => {
    const payload = actionPayload(item({ number: 1 }), { bot: 'CEO', number: 1, action: 'done' })
    let calls = 0
    let deadline: AbortController
    await assert.rejects(
      deliver(
        'https://example.org/private',
        payload,
        async (_url, init) => {
          const status = statuses[calls++]
          if (status) return new Response(null, { status })
          deadline.abort(new DOMException('timeout', 'TimeoutError'))
          throw init!.signal!.reason
        },
        async () => {},
        () => (deadline = new AbortController()).signal
      ),
      (e) => e instanceof UnknownDelivery && e.message === t().webhook.uncertain
    )
    assert.equal(calls, statuses.length)
  })
}

test('DNS and connection failures before any POST exhaust as ordinary failures', async () => {
  const payload = actionPayload(item({ number: 1 }), { bot: 'CEO', number: 1, action: 'done' })
  const refused = Object.assign(new Error(), { syscall: 'connect', code: 'ECONNREFUSED' })
  const causes = [{ code: 'ENOTFOUND' }, new AggregateError([refused, refused]), { code: 'UND_ERR_CONNECT_TIMEOUT' }]
  let calls = 0
  await assert.rejects(
    deliver(
      'https://example.org/private',
      payload,
      async () => {
        throw new TypeError('fetch failed', { cause: causes[calls++] })
      },
      async () => {}
    ),
    (e) => e instanceof Error && !(e instanceof UnknownDelivery) && e.message === t().webhook.network
  )
  assert.equal(calls, 3)
})

test('pending actions refresh on four absolute delays, time out at 120s and release timers on changes or disposal', () => {
  const timers = new Map<number, () => void>()
  let reads = 0,
    posts = 0
  const later = ((fn: () => void, ms: number) => {
    timers.set(ms, fn)
    return ms
  }) as unknown as typeof setTimeout
  const pending = pendingTracker(
    () => reads++,
    () => posts++,
    later,
    (id) => {
      timers.delete(Number(id))
    }
  )
  const row = item({ number: 1, version: 1, lastEventId: 'e1' })
  pending.start(row, 'comment', 'act_1')
  assert.deepEqual([...timers.keys()], [2000, 5000, 10000, 20000, 120000])
  for (const fn of timers.values()) fn()
  assert.equal(reads, 4)
  assert.equal(posts, 1)
  assert.equal(pending.list()[0]?.timedOut, true)
  pending.observe([{ ...row, lastEventId: 'e2' }])
  assert.equal(timers.size, 0)
  assert.equal(pending.list().length, 0)
  pending.start(row, 'comment', 'act_2')
  pending.observe([{ ...row, version: 2 }])
  assert.equal(timers.size, 0)
  pending.start(row, 'cancel', 'act_3')
  pending.observe([{ ...row, status: 'canceled' }])
  assert.equal(timers.size, 0)
  pending.start(row, 'comment', 'act_4')
  pending.remove(row.hostId)
  assert.equal(timers.size, 0)
  pending.start({ ...row, status: 'done' }, 'comment', 'act_5')
  assert.equal(pending.closedActions(row.hostId).length, 1)
  timers.get(120000)!()
  assert.equal(pending.closedActions(row.hostId).length, 0)
  pending.remove()
  assert.equal(timers.size, 0)
})

test('physical keys escape percent and colons and deletion during keyring failure preserves other registrations', async () => {
  const { store, secrets, fail, logs } = keyring()
  secrets.set(
    'actionWebhooks',
    JSON.stringify({ 'a%3Ab::c': 'https://example.org/one', broken: 3, 'a::b%3Ac': 'https://example.org/two' })
  )
  assert.equal(await store.lookup('a:b', 'c'), 'https://example.org/one')
  await store.save('a%3Ab', 'c', 'https://example.org/three')
  assert.equal(await store.lookup('a:b', 'c'), 'https://example.org/one')
  fail(true)
  await assert.rejects(store.lookup('a', 'b:c'))
  const meta = await store.metadata([
    { hostId: 'a', bot: '' },
    { hostId: 'a', bot: 'b:c' }
  ])
  assert.equal(meta.length, 1)
  assert.equal(meta[0]?.configured, true)
  assert.equal(meta[0]?.secretError, true)
  assert.ok(logs.includes(t().webhook.read))
  assert.ok(!JSON.stringify(logs).includes('private-path'))
  await store.save('a', 'b:c', '')
  for (const pair of [
    [' ', 'CEO'],
    ['local', '  ']
  ])
    for (const url of ['', 'https://example.org/new']) await assert.rejects(store.save(pair[0]!, pair[1]!, url))
  fail(false)
  assert.equal(await store.lookup('a', 'b:c'), undefined)
  assert.equal(await store.lookup('a:b', 'c'), 'https://example.org/one')
  assert.equal(await store.lookup('a%3Ab', 'c'), 'https://example.org/three')
})
test('deleting one legacy registration during unreadable migration preserves unrelated legacy entries', async () => {
  const { store, secrets, fail } = keyring()
  secrets.set('actionWebhooks', JSON.stringify({ 'local::CEO': 'https://a.org/x', 'rho::CEO': 'https://b.org/y' }))
  fail(true)
  await store.save('local', 'CEO', '')
  fail(false)
  assert.equal(await store.lookup('local', 'CEO'), undefined)
  assert.equal(await store.lookup('rho', 'CEO'), 'https://b.org/y')
})
function availableShells(candidates: string[]) {
  const installed = candidates.filter((shell) => spawnSync(shell, ['--version']).status === 0)
  assert.ok(installed.length > 0, 'At least one supported shell must execute the generated command')
  return installed
}
test('an environment without a supported shell fails the argv check', () => {
  assert.throws(() => availableShells([]), /At least one supported shell/)
})
test('supported shells round trip one trigger and literal bot names to a native command', () => {
  const bash =
    process.platform === 'win32' && spawnSync('bash', ['--version']).status !== 0
      ? 'C:/Program Files/Git/bin/bash.exe'
      : 'bash'
  for (const shell of availableShells([bash, 'zsh', 'pwsh'])) {
    for (const bot of ['CEO', "--a'b $name; 메모"]) {
      const command = buildWebhookSetupCommand(bot, shell === 'pwsh')
      const capture = command.replace(/^orca /, "node -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- ")
      const run = spawnSync(
        shell,
        shell === 'pwsh' ? ['-NoProfile', '-NonInteractive', '-Command', capture] : ['-c', capture],
        { encoding: 'utf8', timeout: 15000 }
      )
      assert.equal(run.status, 0, run.stderr)
      const args: string[] = JSON.parse(run.stdout.trim())
      assert.deepEqual(args.slice(0, 6), [
        'automations',
        'create',
        '--bot=' + bot,
        '--name',
        'Bot Inbox Actions',
        '--on'
      ])
      assert.match(args[6]!, /^webhook.call where="body.source = orca-bot-inbox" subject-from=body.action_id pick=/)
      assert.equal(args[7], '--runs-in')
      assert.match(args.at(-1)!, /DO NOT execute/)
    }
  }
})
test('a canceled backoff never issues another POST or leaks its abort reason', async () => {
  const control = new AbortController()
  let calls = 0
  const payload = actionPayload(item({ number: 1 }), { bot: 'CEO', number: 1, action: 'done' })
  const pending = deliver(
    'https://example.org/private',
    payload,
    async () => {
      calls++
      return new Response(null, { status: 429 })
    },
    undefined,
    undefined,
    control.signal
  )
  await new Promise((r) => setImmediate(r))
  control.abort('secret abort reason')
  await assert.rejects(pending, (e) => e instanceof UnknownDelivery && e.message === t().webhook.uncertain)
  assert.equal(calls, 1)
})

test('migration isolates a failed write, retries it and removes the legacy URLs after completion', async () => {
  let locked = true
  const { store, secrets, storage } = keyring((key) => locked && key.endsWith(':A'))
  secrets.set(
    'actionWebhooks',
    JSON.stringify({ 'local::A': 'https://a.example/old', 'local::B': 'https://b.example/old' })
  )
  assert.equal(await store.lookup('local', 'unconfigured'), undefined)
  await assert.rejects(store.lookup('local', 'A'))
  assert.equal(await store.lookup('local', 'B'), 'https://b.example/old')
  assert.ok(secrets.has('actionWebhooks'))
  locked = false
  assert.equal(await store.lookup('local', 'A'), 'https://a.example/old')
  assert.equal(secrets.has('actionWebhooks'), false)
  await store.save('local', 'A', '')
  await store.save('local', 'B', 'https://b.example/new')
  storage.clear()
  assert.equal(await store.lookup('local', 'A'), undefined)
  assert.notEqual(await store.lookup('local', 'B'), 'https://b.example/old')
})
test('a failed rotation leaves the old physical secret unusable until replacement succeeds', async () => {
  let locked = false
  const { store } = keyring(() => locked)
  await store.save('local', 'A', 'https://a.example/old')
  locked = true
  await assert.rejects(store.save('local', 'A', 'https://a.example/new'))
  await assert.rejects(store.lookup('local', 'A'))
  locked = false
  await store.save('local', 'A', 'https://a.example/new')
  assert.equal(await store.lookup('local', 'A'), 'https://a.example/new')
})
test('cancellation during backoff after a request timeout reports unknown delivery', async () => {
  const control = new AbortController()
  let attempts = 0
  await assert.rejects(
    deliver(
      'https://example.org/test',
      actionPayload(item({ number: 1 }), { bot: 'CEO', number: 1, action: 'done' }),
      async () => {
        attempts++
        throw Error('timeout')
      },
      async () => {
        control.abort()
        throw Error()
      },
      () => AbortSignal.abort(),
      control.signal
    ),
    (e) => e instanceof UnknownDelivery
  )
  assert.equal(attempts, 1)
})

test('existing migrated indexes retry legacy cleanup after a keyring outage', async () => {
  let locked = true
  const { store, storage, secrets, logs } = keyring(undefined, () => locked)
  storage.set('actionWebhookIndex', { bots: {}, removed: [], migrated: true })
  secrets.set('actionWebhooks', JSON.stringify({ 'local::Deleted': 'https://a.example/old' }))
  assert.equal(await store.lookup('local', 'Deleted'), undefined)
  assert.equal(await store.lookup('local', 'Deleted'), undefined)
  assert.equal(logs.length, 1)
  locked = false
  assert.equal(await store.lookup('local', 'Deleted'), undefined)
  assert.ok(!secrets.has('actionWebhooks'))
  storage.clear()
  assert.equal(await store.lookup('local', 'Deleted'), undefined)
})

test('a migration write that keeps the value but throws stays blocked until it is written again', async () => {
  let leaky = true
  const secrets = new Map<string, string>()
  const storage = new Map<string, unknown>()
  const store = new WebhookStore(
    {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => {
        secrets.set(k, v)
        if (leaky && k.endsWith(':A')) throw Error('private-path')
      },
      delete: async (k) => {
        secrets.delete(k)
      }
    },
    {
      get: async (k) => (storage.get(k) ?? null) as never,
      set: async (k, v) => {
        storage.set(k, v)
      }
    },
    () => undefined
  )
  secrets.set('actionWebhooks', JSON.stringify({ 'local::A': 'https://a.example/old' }))
  await assert.rejects(store.lookup('local', 'A'))
  assert.equal(secrets.get('actionWebhook:local:A'), 'https://a.example/old')
  await assert.rejects(store.lookup('local', 'A'))
  leaky = false
  assert.equal(await store.lookup('local', 'A'), 'https://a.example/old')
})

test('an unreadable legacy key is reported until it can be read again', async () => {
  let locked = true
  const secrets = new Map<string, string>([['actionWebhooks', JSON.stringify({ 'local::A': 'https://a.example/x' })]])
  const store = new WebhookStore(
    {
      get: async (k) => {
        if (locked && k === 'actionWebhooks') throw Error('private-path')
        return secrets.get(k) ?? null
      },
      set: async (k, v) => {
        secrets.set(k, v)
      },
      delete: async (k) => {
        secrets.delete(k)
      }
    },
    { get: async () => null, set: async () => undefined },
    () => undefined
  )
  assert.equal(store.legacyUnreadable, false)
  assert.equal(await store.lookup('local', 'A'), undefined)
  assert.equal(store.legacyUnreadable, true)
  locked = false
  assert.equal(await store.lookup('local', 'A'), 'https://a.example/x')
  assert.equal(store.legacyUnreadable, false)
})
