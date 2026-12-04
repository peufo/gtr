// The contract between the server and the page: types only, no runtime code,
// so web/app.js can import them through JSDoc without pulling in Bun or Node.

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

export type Session = {
  id: string
  name: string | null
  title: string | null
  cwd: string
  worktree: string | null // worktree path the session works in
  live: boolean
  pid: number | null
  status: string // busy | idle | waiting | closed
  waitingFor: string | null
  bridge: boolean // the gtr-bridge mod answers in this session
  updatedAt: number
  lastPrompt: string | null
  lastReply: string | null
  pending: number // messages still in its inbox
  origin: SessionOrigin | null // where it runs, or ran; null when unknown
  desktopId: string | null // Claude Desktop's local_… id, when Desktop knows the session
  openers: Opener[]
}

export type SessionOrigin = 'cli' | 'desktop' | 'vscode'

/** folder: a worktree in VS Code. The others open a session. */
export type OpenKind = 'folder' | 'desktop' | 'vscode' | 'terminal'

export type Opener = {
  kind: OpenKind
  label: string
  /** Why it cannot be opened this way. */
  disabled?: string
}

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

/** A message sent from the page, as the server keeps it. */
export type Sent = { id: string; sessionId: string; label: string; text: string; at: number }

export type SentMessage = Sent & { delivered: boolean }

/** What /api/events pushes to the page. */
export type AppState = {
  root: string
  mainSessionId: string | null
  git: GitState
  sessions: Session[]
  actions: Actions
  messages: SentMessage[]
}
