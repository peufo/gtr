import { realpathSync } from 'node:fs'

export type Worktree = {
  path: string
  head: string
  branch: string | null // null when detached
  isMain: boolean
  locked: boolean
  prunable: boolean
}

export type Branch = {
  name: string
  sha: string
  ahead: number // commits on the branch that the principal branch lacks
  behind: number // commits on the principal branch that the branch lacks
  worktree: string | null
}

export type Commit = {
  sha: string
  parents: string[]
  subject: string
  author: string
  time: number
}

export type GitState = {
  root: string
  worktrees: Worktree[]
  branches: Branch[]
  principal: string | null
  mainBranch: string | null
  graphRoot: string | null
  commits: Commit[]
  truncated: boolean
  dirty: Record<string, number> // worktree path -> changed files
}

const MAX_COMMITS = 400

export async function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const proc = Bun.spawn(['git', ...args], { cwd, stdout: 'pipe', stderr: 'ignore' })
  const out = await new Response(proc.stdout).text()
  const code = await proc.exited
  return { ok: code === 0, out }
}

async function gitOut(cwd: string, args: string[]): Promise<string | null> {
  const r = await git(cwd, args)
  return r.ok ? r.out.trim() : null
}

export function real(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** The top of the main worktree, from any directory inside the repository or one of its worktrees. */
export async function findRepoRoot(dir: string): Promise<string | null> {
  const common = await gitOut(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!common) return null
  const list = await listWorktrees(dir)
  return list[0]?.path ?? real(common.replace(/\/\.git$/, ''))
}

export async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const out = (await gitOut(cwd, ['worktree', 'list', '--porcelain'])) ?? ''
  const result: Worktree[] = []
  for (const block of out.split(/\n\n+/)) {
    const wt: Partial<Worktree> = { branch: null, locked: false, prunable: false }
    let bare = false
    for (const line of block.split('\n')) {
      const [key, ...rest] = line.split(' ')
      const value = rest.join(' ')
      if (key === 'worktree') wt.path = real(value)
      else if (key === 'HEAD') wt.head = value
      else if (key === 'branch') wt.branch = value.replace(/^refs\/heads\//, '')
      else if (key === 'locked') wt.locked = true
      else if (key === 'prunable') wt.prunable = true
      else if (key === 'bare') bare = true
    }
    if (!wt.path || bare) continue
    result.push({ ...(wt as Worktree), head: wt.head ?? '', isMain: result.length === 0 })
  }
  return result
}

/** The worktree that holds `dir`: the deepest one whose path contains it. */
export function worktreeOf<T extends { path: string }>(worktrees: T[], dir: string): T | null {
  const d = real(dir)
  let best: T | null = null
  for (const wt of worktrees) {
    if ((d === wt.path || d.startsWith(wt.path + '/')) && (!best || wt.path.length > best.path.length)) best = wt
  }
  return best
}

async function resolveRoot(cwd: string, base: string, depth: number): Promise<string> {
  for (let n = depth; n > 0; n--) {
    const sha = await gitOut(cwd, ['rev-parse', '--verify', '-q', `${base}~${n}^{commit}`])
    if (sha) return sha
  }
  return base
}

export async function readGit(
  root: string,
  opts: { principalCwd: string | null; depth: number; worktrees?: Worktree[] },
): Promise<GitState> {
  const worktrees = opts.worktrees ?? (await listWorktrees(root))

  const refs = (await gitOut(root, ['for-each-ref', '--format=%(refname:short)%09%(objectname)', 'refs/heads'])) ?? ''
  const tips = refs
    .split('\n')
    .filter(Boolean)
    .map(l => {
      const [name, sha] = l.split('\t')
      return { name: name!, sha: sha! }
    })
  const names = new Set(tips.map(t => t.name))

  const mainBranch = names.has('main') ? 'main' : names.has('master') ? 'master' : null
  // The principal branch is the one checked out where the main session works (often dev).
  const sessionWt = opts.principalCwd ? worktreeOf(worktrees, opts.principalCwd) : null
  const principal = sessionWt?.branch ?? worktrees[0]?.branch ?? mainBranch

  // The graph starts a few commits before the point every branch shares with main,
  // so branches that do not come from the principal branch stay in view.
  let graphRoot: string | null = null
  if (tips.length > 0) {
    let base = await gitOut(root, ['merge-base', '--octopus', ...tips.map(t => t.sha)])
    if (!base && mainBranch && principal) base = await gitOut(root, ['merge-base', mainBranch, principal])
    if (!base && mainBranch) base = tips.find(t => t.name === mainBranch)!.sha
    if (base) graphRoot = await resolveRoot(root, base, opts.depth)
  }

  // Detached worktrees count as tips too.
  const tipShas = new Set(tips.map(t => t.sha))
  for (const wt of worktrees) if (wt.head) tipShas.add(wt.head)

  const exclude: string[] = []
  if (graphRoot) {
    const parents = (await gitOut(root, ['rev-parse', `${graphRoot}^@`])) ?? ''
    for (const p of parents.split('\n').filter(Boolean)) exclude.push(`^${p}`)
  }

  const commits: Commit[] = []
  let truncated = false
  if (tipShas.size > 0) {
    const log = await gitOut(root, [
      'log',
      '--topo-order',
      `--max-count=${MAX_COMMITS + 1}`,
      '--format=%H%x1f%P%x1f%s%x1f%an%x1f%ct%x1e',
      ...tipShas,
      ...exclude,
      '--',
    ])
    for (const rec of (log ?? '').split('\x1e')) {
      const line = rec.trim()
      if (!line) continue
      const [sha, parents, subject, author, time] = line.split('\x1f')
      commits.push({
        sha: sha!,
        parents: parents ? parents.split(' ') : [],
        subject: subject ?? '',
        author: author ?? '',
        time: Number(time) * 1000,
      })
    }
    if (commits.length > MAX_COMMITS) {
      commits.length = MAX_COMMITS
      truncated = true
    }
  }

  const branches: Branch[] = await Promise.all(
    tips.map(async t => {
      let ahead = 0
      let behind = 0
      if (principal && t.name !== principal) {
        const c = await gitOut(root, ['rev-list', '--left-right', '--count', `${principal}...${t.name}`])
        if (c) [behind, ahead] = c.split(/\s+/).map(Number) as [number, number]
      }
      const wt = worktrees.find(w => w.branch === t.name)
      return { name: t.name, sha: t.sha, ahead, behind, worktree: wt?.path ?? null }
    }),
  )

  const dirty: Record<string, number> = {}
  await Promise.all(
    worktrees.map(async wt => {
      const s = await gitOut(wt.path, ['status', '--porcelain', '--untracked-files=normal'])
      dirty[wt.path] = s ? s.split('\n').filter(Boolean).length : 0
    }),
  )

  return { root, worktrees, branches, principal, mainBranch, graphRoot, commits, truncated, dirty }
}
