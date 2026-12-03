// Each bot's mascot, as Orca's own bot list draws it. A bot's folder holds `bot.json` with
// `"avatar": "mascot:N1"`, and the Orca app ships the drawings; both are read from disk, so the panel
// gets them as data URLs and never touches the network.
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'

const BOTS_DIR = join(homedir(), '.orca', 'bots')
const MASCOT = /^mascot:([A-Z]\d)$/

type AssetDirOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
}

/** Candidate folders where the installed Orca desktop app unpacks its renderer mascot SVGs. */
export function appAssetDirs(options: AssetDirOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  if (platform === 'win32') {
    const raw = [
      env.LOCALAPPDATA
        ? win32.join(
            env.LOCALAPPDATA,
            'Programs',
            'orca',
            'resources',
            'app.asar.unpacked',
            'out',
            'renderer',
            'assets'
          )
        : '',
      home
        ? win32.join(
            home,
            'AppData',
            'Local',
            'Programs',
            'orca',
            'resources',
            'app.asar.unpacked',
            'out',
            'renderer',
            'assets'
          )
        : '',
      env.ProgramFiles
        ? win32.join(env.ProgramFiles, 'orca', 'resources', 'app.asar.unpacked', 'out', 'renderer', 'assets')
        : '',
      env['ProgramFiles(x86)']
        ? win32.join(env['ProgramFiles(x86)'], 'orca', 'resources', 'app.asar.unpacked', 'out', 'renderer', 'assets')
        : ''
    ]
    const seen = new Set<string>()
    return raw.filter((dir) => {
      if (!dir) return false
      const key = dir.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
  return ['/Applications/Orca.app', posix.join(home, 'Applications', 'Orca.app')].map((app) =>
    posix.join(app, 'Contents/Resources/app.asar.unpacked/out/renderer/assets')
  )
}

const APP_ASSETS = appAssetDirs()

/** The mascot id each bot named in its folder wears, keyed by bot name. */
export async function mascotsByBot(botsDir = BOTS_DIR): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  const folders = await readdir(botsDir).catch(() => [] as string[])
  await Promise.all(
    folders.map(async (folder) => {
      try {
        const bot = JSON.parse(await readFile(join(botsDir, folder, 'bot.json'), 'utf8')) as {
          name?: unknown
          avatar?: unknown
        }
        const mascot = typeof bot.avatar === 'string' ? MASCOT.exec(bot.avatar)?.[1] : undefined
        if (typeof bot.name === 'string' && mascot) found.set(bot.name, mascot)
      } catch {
        // a folder without a readable bot.json is not a bot
      }
    })
  )
  return found
}

/** `N1-<hash>.svg` in Orca's renderer assets: the tile with its background, as the bot list shows it. */
export function mascotFile(files: readonly string[], mascot: string): string | undefined {
  return files.find((file) => new RegExp(`^${mascot}-[A-Za-z0-9_-]+\\.svg$`).test(file))
}

const cache = new Map<string, string>()

export async function botAvatars(
  names: readonly string[],
  options: { botsDir?: string; assetDirs?: readonly string[] } = {}
): Promise<Record<string, string>> {
  const mascots = await mascotsByBot(options.botsDir)
  const avatars: Record<string, string> = {}
  const remaining = new Set(names.filter((name) => mascots.has(name)))
  if (!remaining.size) return avatars
  for (const dir of options.assetDirs ?? APP_ASSETS) {
    const files = await readdir(dir).catch(() => null)
    if (!files) continue
    for (const name of [...remaining]) {
      const mascot = mascots.get(name)
      const file = mascot && mascotFile(files, mascot)
      if (!file) continue
      const fullPath = join(dir, file)
      if (!cache.has(fullPath)) {
        const svg = await readFile(fullPath)
        cache.set(fullPath, `data:image/svg+xml;base64,${svg.toString('base64')}`)
      }
      avatars[name] = cache.get(fullPath)!
      remaining.delete(name)
    }
    if (!remaining.size) break
  }
  return avatars
}
