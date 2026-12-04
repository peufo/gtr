import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import type { OpenKind, Opener, Session, SessionOrigin } from './types'

const CLI_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DESKTOP_ID = /^local_[A-Za-z0-9-]{1,64}$/
/** Time for a freshly opened VS Code window to take focus, so the extension's link lands in it. */
const VSCODE_SETTLE_MS = 1500

const WHERE: Record<SessionOrigin, string> = { cli: 'un terminal', desktop: 'Claude Desktop', vscode: 'VS Code' }

type OpenerInput = Pick<Session, 'live' | 'origin' | 'desktopId' | 'pid'> & { desktopArchived?: boolean }

/**
 * How a session can be opened. A live session only in the app it runs in: a second
 * process would write to the same transcript. A closed one resumes anywhere.
 */
export function openersFor(s: OpenerInput): Opener[] {
  const runsIn = s.live ? (s.origin ? `tourne déjà dans ${WHERE[s.origin]}` : 'tourne déjà ailleurs') : undefined
  const elsewhere = (origin: SessionOrigin) => (s.live && s.origin !== origin ? runsIn : undefined)

  let desktop = elsewhere('desktop')
  if (!desktop && !s.desktopId)
    desktop = s.desktopArchived ? 'archivée dans Claude Desktop' : 'Claude Desktop ne connaît pas cette session'

  let terminal = elsewhere('cli')
  // We cannot bring a terminal tab to the front.
  if (!terminal && s.live) terminal = `tourne déjà dans un terminal${s.pid ? ` (pid ${s.pid})` : ''}`

  return [
    { kind: 'desktop', label: 'Dans Claude Desktop', disabled: desktop },
    { kind: 'vscode', label: 'Dans VS Code', disabled: elsewhere('vscode') },
    { kind: 'terminal', label: s.live ? 'Dans un terminal' : 'Reprendre dans un terminal', disabled: terminal },
  ]
}

export type OpenTarget = { cwd: string; sessionId?: string; desktopId?: string | null }
export type OpenEnv = { ghostty: boolean; shell: string }
export type Step = { argv: string[]; waitMs?: number }

/** The commands that open the target, as argv lists: nothing goes through a shell unquoted. */
export function openSteps(kind: OpenKind, t: OpenTarget, env: OpenEnv): Step[] {
  if (!isAbsolute(t.cwd)) throw new Error('chemin non absolu')
  const folder: Step = { argv: ['open', '-a', 'Visual Studio Code', t.cwd] }
  if (kind === 'folder') return [folder]

  const id = t.sessionId ?? ''
  if (!CLI_ID.test(id)) throw new Error('id de session invalide')
  switch (kind) {
    case 'desktop':
      if (!t.desktopId || !DESKTOP_ID.test(t.desktopId)) throw new Error('id Claude Desktop invalide')
      return [{ argv: ['open', `claude://code/continue?session=${encodeURIComponent(t.desktopId)}`] }]
    case 'vscode':
      return [
        folder,
        { argv: ['open', `vscode://anthropic.claude-code/open?session=${encodeURIComponent(id)}`], waitMs: VSCODE_SETTLE_MS },
      ]
    case 'terminal': {
      const cmd = `cd ${shq(t.cwd)} && claude --resume ${id}`
      if (env.ghostty) {
        // Ghostty opened this way ignores --working-directory: the shell changes directory itself.
        // A login, interactive shell puts claude on the user's PATH, and the window stays open on
        // a prompt when claude exits.
        return [{ argv: ['open', '-na', 'Ghostty', '--args', '-e', env.shell, '-lic', `${cmd}; exec ${shq(env.shell)} -l`] }]
      }
      return [{ argv: ['osascript', '-e', `tell application "Terminal"\n  do script "${appleString(cmd)}"\n  activate\nend tell`] }]
    }
  }
}

/** Single-quotes a word for a POSIX shell. */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

function appleString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function openEnv(): OpenEnv {
  const ghostty = ['/Applications', join(homedir(), 'Applications')].some(d => existsSync(join(d, 'Ghostty.app')))
  return { ghostty, shell: process.env.SHELL || '/bin/zsh' }
}

export async function runSteps(steps: Step[]): Promise<void> {
  for (const step of steps) {
    if (step.waitMs) await Bun.sleep(step.waitMs)
    const proc = Bun.spawn(step.argv, { stdout: 'ignore', stderr: 'pipe' })
    const code = await proc.exited
    if (code !== 0) {
      const err = (await new Response(proc.stderr).text()).trim()
      throw new Error(err || `${step.argv[0]} a échoué (code ${code})`)
    }
  }
}
