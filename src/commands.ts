import type { GitState } from './git'
import type { Session } from './sessions'

export type Action = {
  key: string
  label: string
  /** The session the text goes to; null when no reachable session can take it. */
  target: string | null
  targetLabel: string
  text: string
  confirm: boolean
  /** Why the action cannot be sent, when target is null. */
  disabled?: string
}

export type Actions = {
  /** Per worktree path. */
  worktrees: Record<string, Action[]>
  /** Per branch without a worktree. */
  branches: Record<string, Action[]>
}

const code = (s: string) => `\`${s}\``

function sessionLabel(s: Session): string {
  return s.title ?? s.name ?? s.id.slice(0, 8)
}

function reachable(s: Session | undefined): string | undefined {
  if (!s) return 'aucune session principale choisie'
  if (!s.live) return 'la session principale est fermée'
  if (!s.bridge) return 'le mod gtr-bridge ne répond pas dans la session principale'
  return undefined
}

export function buildActions(git: GitState, sessions: Session[], mainSessionId: string | null): Actions {
  const main = sessions.find(s => s.id === mainSessionId)
  const mainOff = reachable(main)
  const principal = git.principal ?? 'dev'
  const toMain = (key: string, label: string, text: string, confirm = false): Action => ({
    key,
    label,
    target: mainOff ? null : main!.id,
    targetLabel: main ? sessionLabel(main) : 'session principale',
    text,
    confirm,
    disabled: mainOff,
  })

  const worktrees: Record<string, Action[]> = {}
  for (const wt of git.worktrees) {
    if (wt.isMain) continue
    const what = wt.branch ? `la branche ${code(wt.branch)} (worktree ${code(wt.path)})` : `le worktree ${code(wt.path)} (HEAD détaché ${wt.head.slice(0, 8)})`
    const list: Action[] = [
      toMain(
        'integrate',
        `Intègre dans ${principal}`,
        `Intègre ${what} dans ${code(principal)} : rebase sur ${code(principal)}, vérifie, puis avance rapide.`,
      ),
      toMain(
        'remove',
        'Supprime',
        wt.branch
          ? `Supprime le worktree ${code(wt.path)} et la branche ${code(wt.branch)}.`
          : `Supprime le worktree ${code(wt.path)}.`,
        true,
      ),
    ]
    const inside = sessions.filter(s => s.live && s.worktree === wt.path)
    for (const s of inside) {
      list.push({
        key: `rebase:${s.id}`,
        label: `Rebase sur ${principal}`,
        target: s.bridge ? s.id : null,
        targetLabel: sessionLabel(s),
        text: `Rebase ta branche${wt.branch ? ` ${code(wt.branch)}` : ''} sur ${code(principal)} et règle les conflits s'il y en a.`,
        confirm: false,
        disabled: s.bridge ? undefined : 'le mod gtr-bridge ne répond pas dans cette session',
      })
    }
    if (inside.length === 0) {
      list.push({
        key: 'rebase',
        label: `Rebase sur ${principal}`,
        target: null,
        targetLabel: 'session du worktree',
        text: '',
        confirm: false,
        disabled: 'aucune session ne travaille dans ce worktree',
      })
    }
    worktrees[wt.path] = list
  }

  const branches: Record<string, Action[]> = {}
  for (const b of git.branches) {
    if (b.worktree || b.name === principal || b.name === git.mainBranch) continue
    branches[b.name] = [
      toMain(
        'integrate',
        `Intègre dans ${principal}`,
        `Intègre la branche ${code(b.name)} dans ${code(principal)} : rebase sur ${code(principal)}, vérifie, puis avance rapide.`,
      ),
      toMain('remove', 'Supprime', `Supprime la branche ${code(b.name)}.`, true),
    ]
  }

  return { worktrees, branches }
}
