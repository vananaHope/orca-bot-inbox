import { assert, test } from 'orca/testing'
import { buildEnv, CommandError, resolveCommand } from './exec'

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
