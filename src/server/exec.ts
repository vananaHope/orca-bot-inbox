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

function pathKeysOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') return ['PATH']
  const keys = Object.keys(env).filter((key) => key.toLowerCase() === 'path')
  return keys.length ? keys : ['PATH']
}

function pathEntriesOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const sep = platform === 'win32' ? ';' : ':'
  const entries = pathKeysOf(env, platform).flatMap((key) => (env[key] ?? '').split(sep))
  return dedupeDirs(entries, platform)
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

/** Builds the child process environment with Orca's CLI folders on PATH, merging duplicate Windows Path/PATH keys into one. */
export function buildEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = env.HOME ?? env.USERPROFILE ?? homedir()
): NodeJS.ProcessEnv {
  const keys = pathKeysOf(env, platform)
  const primaryKey = keys[0]!
  const sep = platform === 'win32' ? ';' : ':'
  const merged = dedupeDirs([...pathEntriesOf(env, platform), ...extraPathDirs(env, platform, home)], platform).join(
    sep
  )
  const next: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (platform === 'win32' && key.toLowerCase() === 'path') continue
    next[key] = value
  }
  next[primaryKey] = merged
  return next
}

/**
 * Finds the executable to pass to `execFile`. On Windows, requires a verified native `.exe` path
 * (starting with Orca's own install folder for `orca`) so `.cmd` shims, POSIX scripts, relative
 * overrides, and unverified bare fallbacks are never invoked with `execFile`.
 */
export function resolveCommand(command: string, options: ResolveOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir()
  const isFile = options.isFile ?? defaultIsFile
  const pathDirs = pathEntriesOf(env, platform)
  const extraDirs = extraPathDirs(env, platform, home)

  if (platform === 'win32') {
    const isOrca = /^orca(\.exe)?$/i.test(command)
    const configured = env.ORCA_CLI_COMMAND?.trim()
    if (isOrca && configured && win32.isAbsolute(configured) && /\.exe$/i.test(configured) && isFile(configured)) {
      return configured
    }
    const exeName = /\.exe$/i.test(command) ? command : `${command}.exe`
    const searchDirs = dedupeDirs(isOrca ? [...extraDirs, ...pathDirs] : [...pathDirs, ...extraDirs], platform)
    const found = searchDirs.map((dir) => win32.join(dir, exeName)).find((candidate) => isFile(candidate))
    if (!found) throw new CommandError(`${command} executable was not found in Orca install folders or PATH`)
    return found
  }

  const searchDirs = dedupeDirs([...pathDirs, ...extraDirs], platform)
  const found = searchDirs.map((dir) => posix.join(dir, command)).find((candidate) => isFile(candidate))
  return found ?? command
}

export type CommandErrorDetails = {
  stdout?: string
  stderr?: string
  exitCode?: number | string | null
  errorCode?: string
  errorMessage?: string
}

export class CommandError extends Error {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | string | null
  readonly errorCode?: string
  readonly errorMessage?: string

  constructor(message: string, details: CommandErrorDetails = {}) {
    super(message)
    this.name = 'CommandError'
    this.stdout = details.stdout ?? ''
    this.stderr = details.stderr ?? ''
    this.exitCode = details.exitCode ?? null
    this.errorCode = details.errorCode
    this.errorMessage = details.errorMessage
  }
}

/** Extracts `{ code, message }` from an Orca CLI `--json` error envelope printed to stdout or stderr. */
export function parseJsonErrorEnvelope(text: string): { code?: string; message?: string } | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    const parsed = JSON.parse(trimmed) as {
      ok?: unknown
      error?: unknown
      message?: unknown
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return { message: parsed.error.trim() }
    }
    if (parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)) {
      const err = parsed.error as { code?: unknown; message?: unknown }
      const code = typeof err.code === 'string' && err.code.trim() ? err.code.trim() : undefined
      const message = typeof err.message === 'string' && err.message.trim() ? err.message.trim() : undefined
      if (code || message) return { code, message }
    }
    if (parsed.ok === false && typeof parsed.message === 'string' && parsed.message.trim()) {
      return { message: parsed.message.trim() }
    }
    return null
  } catch {
    return null
  }
}

/** Builds a structured CommandError preserving both stdout and stderr (including stdout JSON error envelopes). */
export function commandFailure(
  command: string,
  error: NodeJS.ErrnoException & { killed?: boolean },
  stdout: string,
  stderr: string,
  timeoutMs: number
): CommandError {
  const code = error.code
  const envelope = parseJsonErrorEnvelope(stdout) ?? parseJsonErrorEnvelope(stderr)
  const stderrLine = stderr
    .trim()
    .split('\n')
    .find((line) => line.trim())
  const stdoutLine = stdout
    .trim()
    .split('\n')
    .find((line) => line.trim())
  const cause =
    code === 'ENOENT'
      ? `${command} is not installed or not on the PATH`
      : error.killed
        ? `${command} timed out after ${timeoutMs} ms`
        : (envelope?.message ?? stderrLine ?? stdoutLine ?? error.message)
  return new CommandError(cause, {
    stdout,
    stderr,
    exitCode: code ?? null,
    errorCode: envelope?.code,
    errorMessage: envelope?.message
  })
}

/** Runs a CLI and rejects with a structured CommandError preserving stderr and stdout JSON envelopes. */
export function run(
  command: string,
  args: string[],
  input?: string,
  timeoutMs = 20_000,
  signal?: AbortSignal
): Promise<string> {
  // execFile can retain its signal listener after a spawn error. Scope it to this invocation.
  const childAbort = signal && new AbortController()
  const abort = () => childAbort?.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  return new Promise<string>((resolve, reject) => {
    let executable: string
    try {
      executable = resolveCommand(command)
    } catch (error) {
      reject(error instanceof Error ? error : new CommandError(String(error)))
      return
    }
    const child = execFile(
      executable,
      args,
      {
        timeout: timeoutMs,
        signal: childAbort?.signal,
        maxBuffer: 16 * 1024 * 1024,
        env: buildEnv(),
        windowsHide: process.platform === 'win32'
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        reject(
          commandFailure(command, error as NodeJS.ErrnoException & { killed?: boolean }, stdout, stderr, timeoutMs)
        )
      }
    )
    if (input !== undefined) child.stdin?.end(input)
  }).finally(() => signal?.removeEventListener('abort', abort))
}
