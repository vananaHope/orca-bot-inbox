import { assert, test } from 'orca/testing'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, runWindows, buildEnv, CommandError, commandFailure, parseJsonErrorEnvelope, resolveCommand } from './exec'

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

test('Windows execution passes the timeout to execFile and kills its entire tree for timeout and abort', async () => {
  for (const abort of [false, true]) {
    const controller = new AbortController()
    const child = { pid: 4321, exitCode: null, signalCode: null, kill: () => true }
    const calls: { file: string; args: string[]; options: { timeout: number; windowsHide: boolean } }[] = []
    let ended!: (error: Error) => void
    const execute = (
      file: string,
      args: string[],
      options: { timeout: number; windowsHide: boolean },
      cb: (error: Error | null, stdout: string, stderr: string) => void
    ) => {
      calls.push({ file, args, options })
      if (calls.length === 1) ended = (error) => cb(error, '', '')
      else
        queueMicrotask(() => {
          cb(null, '', '')
          ended(Object.assign(new Error('timeout'), { killed: true }))
        })
      return child
    }
    const result = runWindows(
      'orca.exe',
      ['bot', 'list'],
      undefined,
      8000,
      controller.signal,
      execute as unknown as typeof execFile
    )
    assert.equal(calls[0]!.options.timeout, 8000)
    if (abort) controller.abort()
    else child.kill()
    await assert.rejects(result)
    assert.match(calls[1]!.file, /powershell\.exe$/i)
    assert.match(calls[1]!.args.at(-1)!, /taskkill\.exe" \/PID \$rootId \/T \/F/)
    assert.match(calls[1]!.args.at(-1)!, /WaitForExit\(\)/)
    assert.equal((calls[1]!.options as { env?: NodeJS.ProcessEnv }).env?.ORCA_INBOX_CHILD_PID, '4321')
    assert.equal(calls[1]!.options.windowsHide, true)
  }
})

test('Windows falls back to a hidden native tree kill when PowerShell is unavailable', async () => {
  const controller = new AbortController()
  const child = { pid: 901, exitCode: null, signalCode: null, kill: () => true }
  const calls: { file: string; args: string[]; options: { windowsHide: boolean } }[] = []
  let exit!: () => void
  const execute = (
    file: string,
    args: string[],
    options: { windowsHide: boolean },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ) => {
    calls.push({ file, args, options })
    if (calls.length === 1) exit = () => callback(new Error('exited'), '', '')
    else if (calls.length === 2) queueMicrotask(() => callback(new Error('PowerShell unavailable'), '', ''))
    else
      queueMicrotask(() => {
        callback(null, '', '')
        exit()
      })
    return child
  }
  const result = runWindows('orca.exe', [], undefined, 8000, controller.signal, execute as unknown as typeof execFile)
  controller.abort()
  await assert.rejects(result, (error) => error instanceof Error && error.name === 'AbortError')
  assert.match(calls[2]!.file, /taskkill\.exe$/i)
  assert.deepEqual(calls[2]!.args, ['/PID', '901', '/T', '/F'])
  assert.equal(calls[2]!.options.windowsHide, true)
})

test('a real CLI timeout and an explicit abort both reap a spawned descendant', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-inbox-tree-'))
  const marker = join(dir, 'child.pid')
  // The fixture also exits on its own if a regression leaves a process behind.
  const fixture =
    "const child=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:'ignore',windowsHide:true});require('node:fs').writeFileSync(process.argv[1],String(child.pid));setTimeout(()=>{},10000)"
  try {
    for (const abort of [false, true]) {
      const controller = new AbortController()
      const result = assert.rejects(
        run('node', ['-e', fixture, marker], undefined, abort ? 8000 : 1800, controller.signal)
      )
      let pid = 0
      const end = Date.now() + 3000
      while (!pid && Date.now() < end) {
        pid = Number(await readFile(marker, 'utf8').catch(() => ''))
        if (!pid) await new Promise((resolve) => setTimeout(resolve, 15))
      }
      assert.ok(pid > 0)
      if (abort) controller.abort()
      await result
      // A Linux container's PID 1 may leave an exited orphan in the process table as a zombie.
      const stat = process.platform === 'linux' ? await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '') : ''
      if (!/\) Z /.test(stat)) {
        assert.throws(
          () => process.kill(pid, 0),
          (error) => (error as NodeJS.ErrnoException).code === 'ESRCH'
        )
      }
      await unlink(marker)
    }
  } finally {
    await unlink(marker).catch(() => undefined)
    await rmdir(dir)
  }
})
