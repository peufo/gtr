import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { desktopIndex } from './desktop'
import { real, worktreeOf } from './git'
import { inboxPending } from './inbox'
import { openersFor } from './open'
import { CLAUDE_DIR, TREE_DIR } from './paths'
import type { Session, SessionOrigin, Worktree } from './types'

/** How long the bridge's state file counts as fresh: its heartbeat writes every 20 s. */
const BRIDGE_FRESH_MS = 60_000
const RECENT_LIMIT = 12
const TAIL_BYTES = 512 * 1024

type Registry = {
  pid: number
  sessionId: string
  cwd: string
  name?: string
  status?: string
  kind?: string
  updatedAt?: number
  startedAt?: number
  entrypoint?: string
  hostSessionId?: string // Claude Desktop's local_… id
}

function originOf(entrypoint: string | undefined): SessionOrigin | null {
  if (entrypoint === 'cli') return 'cli'
  if (entrypoint === 'claude-desktop') return 'desktop'
  if (entrypoint === 'claude-vscode') return 'vscode'
  return null
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

export function projectDir(cwd: string): string {
  return join(CLAUDE_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
}

function readTail(path: string, bytes: number): string {
  const size = statSync(path).size
  const start = Math.max(0, size - bytes)
  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    const text = buf.toString('utf8')
    // drop the first, likely cut, line
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text
  } finally {
    closeSync(fd)
  }
}

type TranscriptInfo = { title: string | null; lastPrompt: string | null; lastReply: string | null; mtime: number }
const transcriptCache = new Map<string, { size: number; info: TranscriptInfo }>()

function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const parts = content.filter(c => c && c.type === 'text' && typeof c.text === 'string').map(c => c.text as string)
  return parts.length ? parts.join('\n') : null
}

function scanTitle(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!
    if (!l.includes('"custom-title"') && !l.includes('"agent-name"')) continue
    try {
      const d = JSON.parse(l)
      if (d.type === 'custom-title' && d.customTitle) return d.customTitle
      if (d.type === 'agent-name' && d.agentName) return d.agentName
    } catch {}
  }
  return null
}

export function readTranscript(path: string): TranscriptInfo | null {
  let st
  try {
    st = statSync(path)
  } catch {
    return null
  }
  const cached = transcriptCache.get(path)
  if (cached && cached.size === st.size) return cached.info

  const lines = readTail(path, TAIL_BYTES).split('\n')
  let lastPrompt: string | null = null
  let lastReply: string | null = null
  for (let i = lines.length - 1; i >= 0 && (lastPrompt === null || lastReply === null); i--) {
    const l = lines[i]!
    if (!l) continue
    let d
    try {
      d = JSON.parse(l)
    } catch {
      continue
    }
    if (lastPrompt === null && d.type === 'last-prompt' && d.lastPrompt) lastPrompt = d.lastPrompt
    if (lastReply === null && d.type === 'assistant') lastReply = textOf(d.message?.content)
  }
  let title = scanTitle(lines)
  if (title === null) {
    title = cached?.info.title ?? null
    if (title === null && st.size > TAIL_BYTES) title = scanTitle(readFileSync(path, 'utf8').split('\n'))
  }
  const info = { title, lastPrompt, lastReply: lastReply?.trim().slice(0, 600) ?? null, mtime: st.mtimeMs }
  transcriptCache.set(path, { size: st.size, info })
  return info
}

type BridgeState = { status?: string; waitingFor?: string; updatedAt?: number }

function bridgeState(id: string): BridgeState | null {
  const s = readJson<BridgeState>(join(TREE_DIR, 'state', `${id}.json`))
  if (!s?.updatedAt || Date.now() - s.updatedAt > BRIDGE_FRESH_MS) return null
  return s
}

function transcriptPath(cwd: string, id: string): string {
  return join(projectDir(cwd), `${id}.jsonl`)
}

/** Live sessions of the repository first, then the recent closed ones. */
export function listSessions(worktrees: Worktree[]): Session[] {
  const result: Session[] = []
  const seen = new Set<string>()
  const desktop = desktopIndex()

  const registryDir = join(CLAUDE_DIR, 'sessions')
  let files: string[] = []
  try {
    files = readdirSync(registryDir).filter(f => f.endsWith('.json'))
  } catch {}

  for (const f of files) {
    const r = readJson<Registry>(join(registryDir, f))
    if (!r?.sessionId || !r.cwd || !r.pid || !alive(r.pid)) continue
    const cwd = real(r.cwd)
    const wt = worktreeOf(worktrees, cwd)
    if (!wt) continue
    if (seen.has(r.sessionId)) continue
    seen.add(r.sessionId)
    const bridge = bridgeState(r.sessionId)
    const t = readTranscript(transcriptPath(r.cwd, r.sessionId))
    const origin = originOf(r.entrypoint)
    const known = desktop.get(r.sessionId)
    const desktopId = r.hostSessionId ?? (known && !known.archived ? known.id : null)
    result.push({
      id: r.sessionId,
      name: r.name ?? null,
      title: t?.title ?? null,
      cwd,
      worktree: wt.path,
      live: true,
      pid: r.pid,
      status: bridge?.status ?? r.status ?? 'idle',
      waitingFor: bridge?.waitingFor ?? null,
      bridge: bridge !== null,
      updatedAt: Math.max(r.updatedAt ?? 0, t?.mtime ?? 0),
      lastPrompt: t?.lastPrompt ?? null,
      lastReply: t?.lastReply ?? null,
      pending: inboxPending(r.sessionId).length,
      origin,
      desktopId,
      openers: openersFor({ live: true, pid: r.pid, origin, desktopId, desktopArchived: known?.archived }),
    })
  }

  const recent: Session[] = []
  for (const wt of worktrees) {
    const dir = projectDir(wt.path)
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue
      const id = f.slice(0, -'.jsonl'.length)
      if (seen.has(id)) continue
      const path = join(dir, f)
      let mtime = 0
      try {
        mtime = statSync(path).mtimeMs
      } catch {
        continue
      }
      recent.push({
        id,
        name: null,
        title: null,
        cwd: wt.path,
        worktree: wt.path,
        live: false,
        pid: null,
        status: 'closed',
        waitingFor: null,
        bridge: false,
        updatedAt: mtime,
        lastPrompt: null,
        lastReply: null,
        pending: 0,
        origin: null,
        desktopId: null,
        openers: [],
      })
    }
  }
  recent.sort((a, b) => b.updatedAt - a.updatedAt)
  for (const s of recent.slice(0, RECENT_LIMIT)) {
    const t = readTranscript(transcriptPath(s.cwd, s.id))
    const known = desktop.get(s.id)
    const desktopId = known && !known.archived ? known.id : null
    const origin: SessionOrigin | null = known ? 'desktop' : null
    result.push({
      ...s,
      title: t?.title ?? null,
      lastPrompt: t?.lastPrompt ?? null,
      lastReply: t?.lastReply ?? null,
      origin,
      desktopId,
      openers: openersFor({ live: false, pid: null, origin, desktopId, desktopArchived: known?.archived }),
    })
  }

  result.sort((a, b) => Number(b.live) - Number(a.live) || b.updatedAt - a.updatedAt)
  return result
}
