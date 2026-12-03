import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

type ResolveOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  isFile?: (candidate: string) => boolean
}

function defaultIsFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

function pathKeyOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return 'PATH'
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
}

function dedupeDirs(dirs: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const dir of dirs) {
    if (!dir) continue
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    out.push(dir)
  }
  return out
}

/** Orca CLI install folders that a GUI app's PATH may not include. */
function extraPathDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'win32') {
    return dedupeDirs(
      [
        env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin') : '',
        home ? win32.join(home, 'AppData', 'Local', 'Programs', 'orca', 'resources', 'bin') : '',
        env.ProgramFiles ? win32.join(env.ProgramFiles, 'orca', 'resources', 'bin') : '',
        env['ProgramFiles(x86)'] ? win32.join(env['ProgramFiles(x86)'], 'orca', 'resources', 'bin') : ''
      ],
      platform
    )
  }
  return dedupeDirs(
    [
      '/Applications/Orca.app/Contents/Resources/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      home ? posix.join(home, '.local/bin') : ''
    ],
    platform
  )
}

/** Builds the child process environment with Orca's CLI folders on PATH without duplicating Windows Path keys. */
export function buildEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = env.HOME ?? env.USERPROFILE ?? homedir()
): NodeJS.ProcessEnv {
  const pathKey = pathKeyOf(env, platform)
  const sep = platform === 'win32' ? ';' : ':'
  const existing = (env[pathKey] ?? '').split(sep).filter(Boolean)
  const merged = dedupeDirs([...existing, ...extraPathDirs(env, platform, home)], platform).join(sep)
  return { ...env, [pathKey]: merged }
}

/**
 * Finds the executable to pass to `execFile`. On Windows, prefers native `.exe` binaries (starting
 * with Orca's own install folder for `orca`) so `.cmd` shims and POSIX scripts are never invoked
 * directly with `execFile`.
 */
export function resolveCommand(command: string, options: ResolveOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir()
  const isFile = options.isFile ?? defaultIsFile
  const sep = platform === 'win32' ? ';' : ':'
  const pathKey = pathKeyOf(env, platform)
  const pathDirs = (env[pathKey] ?? '').split(sep).filter(Boolean)
  const extraDirs = extraPathDirs(env, platform, home)

  if (platform === 'win32') {
    const isOrca = /^orca(\.exe)?$/i.test(command)
    const configured = env.ORCA_CLI_COMMAND?.trim()
    if (isOrca && configured && /\.exe$/i.test(configured) && isFile(configured)) return configured
    const exeName = /\.exe$/i.test(command) ? command : `${command}.exe`
    const searchDirs = dedupeDirs(isOrca ? [...extraDirs, ...pathDirs] : [...pathDirs, ...extraDirs], platform)
    const found = searchDirs.map((dir) => win32.join(dir, exeName)).find((candidate) => isFile(candidate))
    return found ?? exeName
  }

  const searchDirs = dedupeDirs([...pathDirs, ...extraDirs], platform)
  const found = searchDirs.map((dir) => posix.join(dir, command)).find((candidate) => isFile(candidate))
  return found ?? command
}

export class CommandError extends Error {}

/** Runs a CLI and rejects with its first stderr line, so the panel can say why. */
export function run(command: string, args: string[], input?: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveCommand(command),
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        env: buildEnv(),
        windowsHide: process.platform === 'win32'
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        const code = (error as NodeJS.ErrnoException).code
        const cause =
          code === 'ENOENT'
            ? `${command} is not installed or not on the PATH`
            : error.killed
              ? `${command} timed out after ${timeoutMs} ms`
              : (stderr
                  .trim()
                  .split('\n')
                  .find((line) => line.trim()) ?? error.message)
        reject(new CommandError(cause))
      }
    )
    if (input !== undefined) child.stdin?.end(input)
  })
}
