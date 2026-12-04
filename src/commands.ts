import type { Action, Actions, GitState, Session, Worktree } from './types'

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

// Once integrated, the worktree has no more use: its Desktop sessions are archived,
// then the worktree and its branch go. Desktop may already remove the worktree
// when it archives the session that made it, hence "s'ils existent encore".
function integrateText(wt: Worktree, what: string, principal: string, sessions: Session[], mainSessionId: string | null): string {
  const ids = sessions.filter(s => s.worktree === wt.path && s.id !== mainSessionId && s.desktopId).map(s => code(s.desktopId!))
  const archive = `archive dans Claude Desktop les sessions qui travaillent dans ce worktree${ids.length ? ` (${ids.join(', ')})` : ''}`
  const remove = wt.branch
    ? `supprime le worktree ${code(wt.path)} et la branche ${code(wt.branch)} s'ils existent encore`
    : `supprime le worktree ${code(wt.path)} s'il existe encore`
  return `Intègre ${what} dans ${code(principal)} : rebase sur ${code(principal)}, vérifie, puis avance rapide. Une fois l'intégration faite, ${archive}, puis ${remove}.`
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
      toMain('integrate', `Intègre dans ${principal}`, integrateText(wt, what, principal, sessions, mainSessionId)),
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
