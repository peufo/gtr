import { describe, expect, test } from 'bun:test'

import { buildActions } from './commands'
import type { GitState, Session } from './types'

const wt = (path: string, branch: string | null, isMain = false) => ({ path, head: 'abcdef0123456789', branch, isMain, locked: false, prunable: false })

const git: GitState = {
  root: '/r',
  worktrees: [wt('/r', 'dev', true), wt('/r/wt/a', 'feat-a'), wt('/r/wt/b', null)],
  branches: [],
  principal: 'dev',
  mainBranch: 'main',
  graphRoot: null,
  commits: [],
  truncated: false,
  dirty: {},
}

const session = (id: string, worktree: string, desktopId: string | null, live = true): Session => ({
  id,
  name: null,
  title: null,
  cwd: worktree,
  worktree,
  live,
  pid: live ? 1 : null,
  status: live ? 'idle' : 'closed',
  waitingFor: null,
  bridge: live,
  updatedAt: 0,
  lastPrompt: null,
  lastReply: null,
  pending: 0,
  origin: desktopId ? 'desktop' : 'cli',
  desktopId,
  openers: [],
})

const sessions = [
  session('main', '/r', 'local_main'),
  session('s1', '/r/wt/a', 'local_one'),
  session('s2', '/r/wt/a', 'local_two', false),
  session('s3', '/r/wt/a', null),
]

const integrate = (path: string) => buildActions(git, sessions, 'main').worktrees[path]!.find(a => a.key === 'integrate')!.text

describe('integrate', () => {
  test('archives the Desktop sessions of the worktree, then removes the worktree and its branch', () => {
    expect(integrate('/r/wt/a')).toBe(
      "Intègre la branche `feat-a` (worktree `/r/wt/a`) dans `dev` : rebase sur `dev`, vérifie, puis avance rapide. " +
        "Une fois l'intégration faite, archive dans Claude Desktop les sessions qui travaillent dans ce worktree (`local_one`, `local_two`), " +
        "puis supprime le worktree `/r/wt/a` et la branche `feat-a` s'ils existent encore.",
    )
  })

  test('a detached worktree with no known session only loses its worktree', () => {
    const text = integrate('/r/wt/b')
    expect(text).toContain('archive dans Claude Desktop les sessions qui travaillent dans ce worktree, puis')
    expect(text).toEndWith("supprime le worktree `/r/wt/b` s'il existe encore.")
  })
})
