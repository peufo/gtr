import type { Action, Actions, GitState, Session } from './types'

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
    const inside = sessions.filter(s => s.live && s.worktree === wt.path)
    // One action per session working in the worktree, or a disabled one when none does.
    const toWorktree = (key: string, label: string, text: string): Action[] =>
      inside.length
        ? inside.map(s => ({
            key: `${key}:${s.id}`,
            label,
            target: s.bridge ? s.id : null,
            targetLabel: sessionLabel(s),
            text,
            confirm: false,
            disabled: s.bridge ? undefined : 'le mod gtr-bridge ne répond pas dans cette session',
          }))
        : [
            {
              key,
              label,
              target: null,
              targetLabel: 'session du worktree',
              text: '',
              confirm: false,
              disabled: 'aucune session ne travaille dans ce worktree',
            },
          ]
    const list: Action[] = [
      ...(git.dirty[wt.path] ? toWorktree('commit', 'Commit', 'Commite les changements en cours.') : []),
      toMain(
        'integrate',
        `Intègre dans ${principal}`,
        `Intègre ${what} dans ${code(principal)} : rebase sur ${code(principal)}, vérifie, puis avance rapide.`,
      ),
      ...toWorktree(
        'rebase',
        `Rebase sur ${principal}`,
        `Rebase ta branche${wt.branch ? ` ${code(wt.branch)}` : ''} sur ${code(principal)} et règle les conflits s'il y en a.`,
      ),
      ...toWorktree('simplify', 'Simplify', '/simplify'),
      ...toWorktree('review', 'Review', '/code-review'),
      toMain(
        'remove',
        'Supprime',
        wt.branch
          ? `Supprime le worktree ${code(wt.path)} et la branche ${code(wt.branch)}.`
          : `Supprime le worktree ${code(wt.path)}.`,
        true,
      ),
    ]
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
