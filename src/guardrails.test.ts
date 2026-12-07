import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import ts from 'typescript'

function* files(directory: string): Generator<{ path: string; link: boolean }> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const path = join(directory, entry.name)
    if (entry.isDirectory() && !entry.isSymbolicLink()) yield* files(path)
    else yield { path, link: entry.isSymbolicLink() }
  }
}

test('plugin folders have no symlinks and npm bin links are disabled', () => {
  const hint = 'Orca refuses symlinked plugin folders; keep bin-links=false'
  assert(existsSync('.npmrc'), `.npmrc: ${hint}`)
  const settings = readFileSync('.npmrc', 'utf8').split(/\r?\n/)
  const setting = settings.filter((line) => /^\s*bin-links\s*=/.test(line)).pop()
  assert(/^\s*bin-links\s*=\s*false\s*$/.test(setting ?? ''), `.npmrc: ${hint}`)
  for (const { path, link } of files('.')) assert(!link, `${path}: ${hint}`)
})

function parse(path: string) {
  return ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest)
}

test('panel and worker interfaces belong in src/protocol.ts', () => {
  for (const { path, link } of files('src')) {
    if (link || path === join('src', 'protocol.ts') || !/\.[cm]?tsx?$/.test(path)) continue
    function visit(node: ts.Node) {
      if (ts.isInterfaceDeclaration(node) && ['PluginRequests', 'PluginPanelEvents'].includes(node.name.text))
        assert(false, `${path}: declare ${node.name.text} in src/protocol.ts`)
      ts.forEachChild(node, visit)
    }
    visit(parse(path))
  }
})

test('shared translations use type-only imports', () => {
  function visit(node: ts.Node) {
    const hint = 'i18n.ts is loaded by both worker and panel; use import type'
    if (ts.isImportDeclaration(node)) assert(node.importClause?.isTypeOnly, hint)
    if (ts.isImportEqualsDeclaration(node)) assert(node.isTypeOnly, hint)
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) assert(node.isTypeOnly, hint)
    if (ts.isCallExpression(node)) assert(node.expression.kind !== ts.SyntaxKind.ImportKeyword, hint)
    ts.forEachChild(node, visit)
  }
  visit(parse('src/i18n.ts'))
})
