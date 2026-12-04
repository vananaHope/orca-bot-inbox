import { assert, test } from 'orca/testing'
import childProcess from 'node:child_process'
import { getEventListeners } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import { loadHost } from '../worker'
import { buildEnv, CommandError, commandFailure, parseJsonErrorEnvelope, resolveCommand, run } from './exec'

test('on Windows, prefers LOCALAPPDATA orca.exe and skips POSIX scripts and .cmd shims', () => {
  const files = new Set([
    'C:\\shims\\orca',
    'C:\\shims\\orca.cmd',
    'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.cmd',
    'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  ])
  const resolved = resolveCommand('orca', {
    platform: 'win32',
    home: 'C:\\Users\\alice',
    env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', Path: 'C:\\shims' },
    isFile: (candidate) => files.has(candidate)
  })
  assert.equal(resolved, 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe')
})

test('on Windows, falls back to PATH .exe when LOCALAPPDATA install is absent, and throws explicitly if none exist', () => {
  const files = new Set(['C:\\shims\\orca', 'C:\\shims\\orca.cmd', 'C:\\tools\\orca.exe'])
  const resolved = resolveCommand('orca', {
    platform: 'win32',
    home: 'C:\\Users\\alice',
    env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', PATH: 'C:\\shims;C:\\tools' },
    isFile: (candidate) => files.has(candidate)
  })
  assert.equal(resolved, 'C:\\tools\\orca.exe')

  assert.throws(
    () =>
      resolveCommand('orca', {
        platform: 'win32',
        home: 'C:\\Users\\alice',
        env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', PATH: 'C:\\shims' },
        isFile: (candidate) => candidate === 'C:\\shims\\orca' || candidate === 'C:\\shims\\orca.cmd'
      }),
    (error) => error instanceof CommandError
  )
})

test('on Windows, honors ORCA_CLI_COMMAND only when it is an absolute existing .exe file', () => {
  const exe = 'D:\\CustomOrca\\resources\\bin\\orca.exe'
  assert.equal(
    resolveCommand('orca', {
      platform: 'win32',
      home: 'C:\\Users\\alice',
      env: { ORCA_CLI_COMMAND: exe, LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      isFile: (candidate) => candidate === exe
    }),
    exe
  )
  const fallback = 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  assert.equal(
    resolveCommand('orca', {
      platform: 'win32',
      home: 'C:\\Users\\alice',
      env: {
        ORCA_CLI_COMMAND: 'C:\\shims\\orca.cmd',
        LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local'
      },
      isFile: (candidate) => candidate === 'C:\\shims\\orca.cmd' || candidate === fallback
    }),
    fallback
  )
  // Relative ORCA_CLI_COMMAND must be ignored even if isFile reports true for it
  assert.equal(
    resolveCommand('orca', {
      platform: 'win32',
      home: 'C:\\Users\\alice',
      env: {
        ORCA_CLI_COMMAND: 'relative\\orca.exe',
        LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local'
      },
      isFile: (candidate) => candidate === 'relative\\orca.exe' || candidate === fallback
    }),
    fallback
  )
})

test('on Windows, buildEnv merges simultaneous Path and PATH keys into a single key', () => {
  const single = buildEnv(
    { Path: 'C:\\Windows\\System32', LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
    'win32',
    'C:\\Users\\alice'
  )
  assert.equal('PATH' in single, false)
  assert.ok(single.Path?.includes('C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin'))

  const both = buildEnv(
    {
      Path: 'C:\\Windows\\System32',
      PATH: 'C:\\Tools;C:\\windows\\system32',
      LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local'
    },
    'win32',
    'C:\\Users\\alice'
  )
  const pathKeys = Object.keys(both).filter((key) => key.toLowerCase() === 'path')
  assert.deepEqual(pathKeys, ['Path'])
  assert.deepEqual(both.Path?.split(';'), [
    'C:\\Windows\\System32',
    'C:\\Tools',
    'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin'
  ])
})

test('on macOS and Linux, keeps PATH and Orca.app binary lookup without .exe', () => {
  const macOrca = '/Applications/Orca.app/Contents/Resources/bin/orca'
  assert.equal(
    resolveCommand('orca', {
      platform: 'darwin',
      home: '/Users/alice',
      env: { PATH: '/usr/bin' },
      isFile: (candidate) => candidate === macOrca
    }),
    macOrca
  )
  assert.equal(
    resolveCommand('orca', {
      platform: 'linux',
      home: '/home/alice',
      env: { PATH: '/usr/bin' },
      isFile: (candidate) => candidate === '/home/alice/.local/bin/orca'
    }),
    '/home/alice/.local/bin/orca'
  )
})

test('commandFailure preserves stdout JSON error envelopes when stderr is empty', () => {
  const closedStdout = JSON.stringify({
    ok: false,
    error: {
      code: 'invalid_argument',
      message: '매니저 has no open chat chat-999. `orca bot chats --bot 매니저` lists them.'
    }
  })
  const err = commandFailure(
    'orca',
    Object.assign(new Error('Command failed'), { code: '1' }),
    closedStdout,
    '',
    20_000
  )
  assert.ok(err instanceof CommandError)
  assert.equal(err.errorCode, 'invalid_argument')
  assert.equal(err.errorMessage, '매니저 has no open chat chat-999. `orca bot chats --bot 매니저` lists them.')
  assert.equal(err.message, err.errorMessage)
  assert.equal(err.stdout, closedStdout)
  assert.equal(err.stderr, '')

  const fencedStdout = JSON.stringify({
    ok: false,
    error: { code: 'consumer_fenced', message: 'Drop --from: this session already acts as itself.' }
  })
  const fenced = commandFailure(
    'orca',
    Object.assign(new Error('Command failed'), { code: '1' }),
    fencedStdout,
    '',
    20_000
  )
  assert.equal(fenced.errorCode, 'consumer_fenced')
  assert.equal(fenced.message, 'Drop --from: this session already acts as itself.')

  assert.deepEqual(parseJsonErrorEnvelope('{"error":"plain failure"}'), { message: 'plain failure' })
  assert.equal(parseJsonErrorEnvelope('not json'), null)
})

type ExecCallback = (error: childProcess.ExecFileException | null, stdout: string, stderr: string) => void

test('the default local and remote Orca runners pass the polling signal and timeout to execFile', async () => {
  const calls: { args: string[]; timeout: number; signal: AbortSignal }[] = []
  let finish!: ExecCallback
  const configured = process.env.ORCA_CLI_COMMAND
  process.env.ORCA_CLI_COMMAND = process.execPath
  const exec = mock.method(
    childProcess,
    'execFile',
    (_exe: string, args: string[], options: { timeout: number; signal: AbortSignal }, callback: ExecCallback) => {
      calls.push({ args, ...options })
      finish = callback
      return {}
    }
  )
  syncBuiltinESMExports()
  try {
    for (const id of ['local', 'rho']) {
      const parent = new AbortController()
      const reading = loadHost({ id, name: id }, undefined, async () => ({}), 14000, parent.signal)
      const call = calls.at(-1)!
      assert.ok(call.args.includes('--json'))
      assert.equal(call.timeout, id === 'local' ? 20000 : 8000)
      assert.equal(call.signal.aborted, false)
      parent.abort()
      assert.equal(call.signal.aborted, true)
      finish(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }), '', '')
      await assert.rejects(reading, /aborted/)
    }
  } finally {
    exec.mock.restore()
    syncBuiltinESMExports()
    if (configured === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = configured
  }
})

test('execFile errors retain ENOENT installation guidance and EMFILE details', async () => {
  for (const code of ['ENOENT', 'EMFILE']) {
    const exec = mock.method(
      childProcess,
      'execFile',
      (_exe: string, _args: string[], _options: unknown, callback: ExecCallback) => {
        callback(Object.assign(new Error(code), { code }), '', '')
        return {}
      }
    )
    syncBuiltinESMExports()
    try {
      await assert.rejects(
        run('node', []),
        (error) =>
          error instanceof CommandError &&
          error.exitCode === code &&
          (code === 'ENOENT' ? /not installed or not on the PATH/.test(error.message) : error.message === code)
      )
    } finally {
      exec.mock.restore()
      syncBuiltinESMExports()
    }
  }
})

test('repeated spawn failures release the polling generation abort listener', async () => {
  const parent = new AbortController()
  const nativeExec = childProcess.execFile
  const exec = mock.method(
    childProcess,
    'execFile',
    (_file: string, args: string[], options: { signal: AbortSignal }, callback: ExecCallback) =>
      nativeExec(process.execPath + '.missing-orca-inbox', args, { ...options, encoding: 'utf8' }, callback)
  )
  syncBuiltinESMExports()
  try {
    for (let i = 0; i < 12; i++) {
      await assert.rejects(run('node', [], undefined, 20000, parent.signal), /not installed/)
      assert.equal(getEventListeners(parent.signal, 'abort').length, 0)
    }
  } finally {
    exec.mock.restore()
    syncBuiltinESMExports()
  }
})
