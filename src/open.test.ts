import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { desktopIndex } from './desktop'
import { openersFor, openSteps, shq } from './open'

const ID = '12accb61-ba07-4bc1-8a72-1591d5691f38'
const env = { ghostty: true, shell: '/bin/zsh' }

const disabledOf = (o: ReturnType<typeof openersFor>) => Object.fromEntries(o.map(x => [x.kind, x.disabled ?? null]))

describe('openersFor', () => {
  test('a live CLI session opens nowhere else, and its terminal cannot be focused', () => {
    const d = disabledOf(openersFor({ live: true, origin: 'cli', desktopId: null, pid: 42 }))
    expect(d.terminal).toBe('tourne déjà dans un terminal (pid 42)')
    expect(d.vscode).toBe('tourne déjà dans un terminal')
    expect(d.desktop).toBe('tourne déjà dans un terminal')
  })

  test('a live Desktop session opens in Desktop only', () => {
    const d = disabledOf(openersFor({ live: true, origin: 'desktop', desktopId: 'local_abc', pid: 1 }))
    expect(d).toEqual({ desktop: null, vscode: 'tourne déjà dans Claude Desktop', terminal: 'tourne déjà dans Claude Desktop' })
  })

  test('a live VS Code session opens in VS Code only', () => {
    const d = disabledOf(openersFor({ live: true, origin: 'vscode', desktopId: null, pid: 1 }))
    expect(d.vscode).toBeNull()
    expect(d.terminal).toBe('tourne déjà dans VS Code')
  })

  test('a closed session resumes in a terminal or VS Code, in Desktop only if Desktop knows it', () => {
    expect(disabledOf(openersFor({ live: false, origin: null, desktopId: null, pid: null }))).toEqual({
      desktop: 'Claude Desktop ne connaît pas cette session',
      vscode: null,
      terminal: null,
    })
    expect(disabledOf(openersFor({ live: false, origin: 'desktop', desktopId: null, pid: null, desktopArchived: true })).desktop).toBe(
      'archivée dans Claude Desktop',
    )
    expect(disabledOf(openersFor({ live: false, origin: 'desktop', desktopId: 'local_x', pid: null })).desktop).toBeNull()
  })
})

describe('openSteps', () => {
  test('folder opens VS Code on the path', () => {
    expect(openSteps('folder', { cwd: '/a b' }, env)).toEqual([{ argv: ['open', '-a', 'Visual Studio Code', '/a b'] }])
  })

  test('desktop uses the continue link with the local id', () => {
    expect(openSteps('desktop', { cwd: '/r', sessionId: ID, desktopId: 'local_1-2' }, env)[0]!.argv).toEqual([
      'open',
      'claude://code/continue?session=local_1-2',
    ])
  })

  test('vscode opens the folder, then the extension link', () => {
    const steps = openSteps('vscode', { cwd: '/r', sessionId: ID }, env)
    expect(steps.map(s => s.argv.at(-1))).toEqual(['/r', `vscode://anthropic.claude-code/open?session=${ID}`])
    expect(steps[1]!.waitMs).toBeGreaterThan(0)
  })

  test('terminal resumes in Ghostty, in the session directory', () => {
    const argv = openSteps('terminal', { cwd: "/x/it's", sessionId: ID }, env)[0]!.argv
    expect(argv.slice(0, 7)).toEqual(['open', '-na', 'Ghostty', '--args', '-e', '/bin/zsh', '-lic'])
    expect(argv.at(-1)).toBe(`cd '/x/it'\\''s' && claude --resume ${ID}; exec '/bin/zsh' -l`)
  })

  test('terminal falls back to Terminal.app with the path quoted for the shell and AppleScript', () => {
    const argv = openSteps('terminal', { cwd: '/x/a "b" \'c\'', sessionId: ID }, { ...env, ghostty: false })[0]!.argv
    expect(argv[0]).toBe('osascript')
    // Shell quoting first ('\'' for a quote), then AppleScript escaping doubles its backslash.
    expect(argv[2]).toContain(`do script "cd '/x/a \\"b\\" '\\\\''c'\\\\''' && claude --resume ${ID}"`)
  })

  test('refuses anything that is not a session id or an absolute path', () => {
    expect(() => openSteps('terminal', { cwd: '/r', sessionId: 'x; rm -rf ~' }, env)).toThrow()
    expect(() => openSteps('desktop', { cwd: '/r', sessionId: ID, desktopId: 'local_a&b' }, env)).toThrow()
    expect(() => openSteps('folder', { cwd: 'relative' }, env)).toThrow()
  })

  test('shq quotes single quotes', () => {
    expect(shq("a'b")).toBe(`'a'\\''b'`)
  })
})

describe('desktopIndex', () => {
  test('maps CLI session ids to Desktop ids, preferring an unarchived record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gtr-desktop-'))
    const org = join(dir, 'acct', 'org')
    mkdirSync(org, { recursive: true })
    writeFileSync(join(org, 'local_old.json'), JSON.stringify({ sessionId: 'local_old', cliSessionId: ID, isArchived: true }))
    writeFileSync(join(org, 'local_new.json'), JSON.stringify({ sessionId: 'local_new', lastAssistantCliSessionId: ID }))
    writeFileSync(join(org, 'deleted_x'), 'ignored')
    expect(desktopIndex(dir).get(ID)).toEqual({ id: 'local_new', archived: false })
  })
})
