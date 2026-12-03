import { assert, test } from 'orca/testing'
import { buildEnv, resolveCommand } from './exec'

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

test('on Windows, falls back to PATH .exe when LOCALAPPDATA install is absent, never bare or .cmd', () => {
  const files = new Set(['C:\\shims\\orca', 'C:\\shims\\orca.cmd', 'C:\\tools\\orca.exe'])
  const resolved = resolveCommand('orca', {
    platform: 'win32',
    home: 'C:\\Users\\alice',
    env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', PATH: 'C:\\shims;C:\\tools' },
    isFile: (candidate) => files.has(candidate)
  })
  assert.equal(resolved, 'C:\\tools\\orca.exe')

  const missing = resolveCommand('orca', {
    platform: 'win32',
    home: 'C:\\Users\\alice',
    env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', PATH: 'C:\\shims' },
    isFile: (candidate) => candidate === 'C:\\shims\\orca' || candidate === 'C:\\shims\\orca.cmd'
  })
  assert.equal(missing, 'orca.exe')
})

test('on Windows, honors ORCA_CLI_COMMAND only when it is an existing .exe file', () => {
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
})

test('on Windows, buildEnv updates existing Path casing without adding a duplicate PATH key', () => {
  const env = buildEnv(
    { Path: 'C:\\Windows\\System32', LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
    'win32',
    'C:\\Users\\alice'
  )
  assert.equal('PATH' in env, false)
  assert.ok(env.Path?.includes('C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin'))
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
