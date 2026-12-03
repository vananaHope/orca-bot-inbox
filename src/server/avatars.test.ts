import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { appAssetDirs, botAvatars, mascotFile, mascotsByBot } from './avatars'

test("reads each bot's mascot from its folder and skips what is not a bot", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bots-'))
  const bot = async (folder: string, json: string) => {
    await mkdir(join(dir, folder))
    await writeFile(join(dir, folder, 'bot.json'), json)
  }
  await bot('release-manager', '{"name":"Release Manager","avatar":"mascot:L2"}')
  await bot('custom', '{"name":"Custom","avatar":"file:me.png"}')
  await bot('broken', '{')
  await mkdir(join(dir, 'empty'))
  assert.deepEqual([...(await mascotsByBot(dir))], [['Release Manager', 'L2']])
})

test('picks the tile drawing, never the cut-out or rim variants', () => {
  const files = ['L2-Cj9bbzLy.webp', 'L2-cut-Xx.webp', 'L2-DQuNyW1r.svg', 'L22-Ab.svg']
  assert.equal(mascotFile(files, 'L2'), 'L2-DQuNyW1r.svg')
  assert.equal(mascotFile(files, 'K2'), undefined)
})

test('locates unpacked renderer assets on Windows and macOS', () => {
  assert.deepEqual(
    appAssetDirs({
      platform: 'win32',
      home: 'C:\\Users\\alice',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', ProgramFiles: 'C:\\Program Files' }
    }),
    [
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\app.asar.unpacked\\out\\renderer\\assets',
      'C:\\Program Files\\orca\\resources\\app.asar.unpacked\\out\\renderer\\assets'
    ]
  )
  assert.deepEqual(appAssetDirs({ platform: 'darwin', home: '/Users/alice', env: {} }), [
    '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets',
    '/Users/alice/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets'
  ])
})

test('encodes matched mascot SVGs as data URLs and falls through to later asset directories for missing mascots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avatars-'))
  const botsDir = join(root, 'bots')
  const firstAssets = join(root, 'assets-1')
  const secondAssets = join(root, 'assets-2')
  await mkdir(join(botsDir, 'manager'), { recursive: true })
  await mkdir(join(botsDir, 'intake'), { recursive: true })
  await mkdir(firstAssets, { recursive: true })
  await mkdir(secondAssets, { recursive: true })
  await writeFile(join(botsDir, 'manager', 'bot.json'), '{"name":"매니저","avatar":"mascot:B1"}')
  await writeFile(join(botsDir, 'intake', 'bot.json'), '{"name":"접수원","avatar":"mascot:F1"}')
  await writeFile(join(firstAssets, 'B1-DVAXFugz.svg'), '<svg id="first-b1"/>')
  await writeFile(join(secondAssets, 'B1-OTHER.svg'), '<svg id="second-b1"/>')
  await writeFile(join(secondAssets, 'F1-DGD_4jPz.svg'), '<svg id="second-f1"/>')

  const avatars = await botAvatars(['매니저', '접수원', 'Unknown'], {
    botsDir,
    assetDirs: [join(root, 'missing'), firstAssets, secondAssets]
  })
  assert.deepEqual(avatars, {
    매니저: `data:image/svg+xml;base64,${Buffer.from('<svg id="first-b1"/>').toString('base64')}`,
    접수원: `data:image/svg+xml;base64,${Buffer.from('<svg id="second-f1"/>').toString('base64')}`
  })
})
