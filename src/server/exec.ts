import { execFile, spawn } from 'node:child_process'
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
  error: Error & { code?: number | string | null; killed?: boolean },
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

const MAX_BUFFER = 16 * 1024 * 1024

// taskkill may return several seconds before a terminating Electron process is signaled.
// Hold process handles before killing the tree, so PID reuse cannot extend the wait.
const reapWindowsTree = String.raw`
$rootId = [int]$env:ORCA_INBOX_CHILD_PID
try {
  $root = [Diagnostics.Process]::GetProcessById($rootId)
  $null = $root.Handle
  if ($root.HasExited -or $root.StartTime.ToUniversalTime().Ticks -gt [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:ORCA_INBOX_CANCELLED_AT + 1).UtcDateTime.Ticks) { exit 0 }
} catch { exit 0 }
$handles = [Collections.Generic.List[Diagnostics.Process]]::new()
$parents = [Collections.Generic.Queue[Diagnostics.Process]]::new()
$visited = [Collections.Generic.HashSet[int]]::new()
$null = $visited.Add($rootId)
$parents.Enqueue($root)
$processes = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId -ErrorAction SilentlyContinue
while ($parents.Count) {
  $parent = $parents.Dequeue()
  foreach ($entry in $processes) {
    if ($entry.ParentProcessId -ne $parent.Id -or !$visited.Add($entry.ProcessId)) { continue }
    try {
      $childProcess = [Diagnostics.Process]::GetProcessById($entry.ProcessId)
      $null = $childProcess.Handle
      if ($childProcess.StartTime -lt $parent.StartTime) { $childProcess.Dispose(); continue }
      $handles.Add($childProcess)
      $parents.Enqueue($childProcess)
    } catch { }
  }
}
& "$env:SystemRoot\System32\taskkill.exe" /PID $rootId /T /F
$killStatus = $LASTEXITCODE
foreach ($childProcess in $handles) {
  try { if ($killStatus -eq 0) { $childProcess.WaitForExit() } } finally { $childProcess.Dispose() }
}
exit $killStatus
`

/** Node's execFile timeout calls child.kill(). On Windows that must kill the tree while its root PID is still live. */
export function runWindows(
  executable: string,
  args: string[],
  input: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
  execute = execFile
): Promise<string> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    let cleanup: Promise<void> | undefined
    const child = execute(
      executable,
      args,
      { timeout: timeoutMs, maxBuffer: MAX_BUFFER, env: buildEnv(), windowsHide: true },
      async (error, stdout, stderr) => {
        signal?.removeEventListener('abort', abort)
        await cleanup
        if (signal?.aborted) return reject(signal.reason)
        if (error) return reject(commandFailure(executable, error, stdout, stderr, timeoutMs))
        resolve(stdout)
      }
    )
    const killRoot = child.kill.bind(child)
    child.kill = (sig) => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return false
      cleanup ??= new Promise<void>((done) => {
        const system32 = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
        const pid = String(child.pid)
        execute(
          win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          ['-NoProfile', '-NonInteractive', '-Command', reapWindowsTree],
          {
            windowsHide: true,
            env: { ...process.env, ORCA_INBOX_CHILD_PID: pid, ORCA_INBOX_CANCELLED_AT: String(Date.now()) }
          },
          (error) => {
            if (!error || child.exitCode !== null || child.signalCode !== null) return done()
            // A host may disable PowerShell. Still request a tree kill before falling back to the launcher.
            execute(
              win32.join(system32, 'taskkill.exe'),
              ['/PID', pid, '/T', '/F'],
              { timeout: 5000, windowsHide: true },
              (failure) => {
                if (failure && child.exitCode === null && child.signalCode === null) killRoot(sig)
                done()
              }
            )
          }
        )
      })
      return true
    }
    const abort = () => {
      child.kill('SIGTERM')
    }
    signal?.addEventListener('abort', abort, { once: true })
    if (input !== undefined) child.stdin?.end(input)
  })
}

function runPosix(
  executable: string,
  args: string[],
  input: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(executable, args, { env: buildEnv(), detached: true, stdio: 'pipe' })
    let failure: Error | undefined
    let escalation: ReturnType<typeof setTimeout> | undefined
    function killGroup(sig: NodeJS.Signals) {
      if (child.pid)
        try {
          process.kill(-child.pid, sig)
        } catch {
          /* Group already exited. */
        }
    }
    const stop = (reason: Error) => {
      failure ??= reason
      killGroup('SIGTERM')
      escalation ??= setTimeout(() => killGroup('SIGKILL'), 500)
    }
    const timer = setTimeout(() => stop(new CommandError(`${executable} timed out after ${timeoutMs} ms`)), timeoutMs)
    const abort = () => stop(signal!.reason)
    signal?.addEventListener('abort', abort, { once: true })
    const capture = (stream: typeof child.stdout) => {
      const chunks: Buffer[] = []
      let bytes = 0
      stream.on('data', (data: Buffer) => {
        bytes += data.length
        if (bytes <= MAX_BUFFER) chunks.push(data)
        else if (!failure) stop(new CommandError('CLI output exceeded maxBuffer'))
      })
      return chunks
    }
    const out = capture(child.stdout),
      err = capture(child.stderr)
    child.once('error', (error) => {
      failure = error
    })
    child.once('close', (code, term) => {
      clearTimeout(timer)
      if (escalation) {
        clearTimeout(escalation)
        killGroup('SIGKILL')
      }
      signal?.removeEventListener('abort', abort)
      if (failure) return reject(failure)
      const stdout = Buffer.concat(out).toString()
      if (code === 0) return resolve(stdout)
      reject(
        commandFailure(
          executable,
          Object.assign(new Error(`Process exited with ${code ?? term}`), { code: code ?? term }),
          stdout,
          Buffer.concat(err).toString(),
          timeoutMs
        )
      )
    })
    if (input !== undefined) child.stdin.end(input)
  })
}

export async function run(
  command: string,
  args: string[],
  input?: string,
  timeoutMs = 20_000,
  signal?: AbortSignal
): Promise<string> {
  const executable = resolveCommand(command)
  return (process.platform === 'win32' ? runWindows : runPosix)(executable, args, input, timeoutMs, signal)
}
