import { join } from 'node:path'

import { buildActions } from './commands'
import { listWorktrees, readGit } from './git'
import { enqueue, inboxPending } from './inbox'
import { openEnv, openSteps, runSteps } from './open'
import { listSessions } from './sessions'
import type { AppState, OpenKind, Sent } from './types'

const WEB_DIR = join(import.meta.dir, '..', 'web')
const POLL_MS = 2000
const SENT_LIMIT = 50

export type ServerOptions = {
  root: string
  port: number
  depth: number
  sessionId: string | null
}

export function startServer(opts: ServerOptions) {
  const token = crypto.randomUUID()
  let mainSessionId = opts.sessionId
  const sent: Sent[] = []

  async function buildState(): Promise<AppState> {
    // The main session's directory decides the principal branch: read sessions first.
    const worktrees = await listWorktrees(opts.root)
    const sessions = listSessions(worktrees)
    const main = sessions.find(s => s.id === mainSessionId)
    const git = await readGit(opts.root, { principalCwd: main?.cwd ?? null, depth: opts.depth, worktrees })
    const pendingBySession = new Map<string, Set<string>>()
    const messages = sent.map(m => {
      let pending = pendingBySession.get(m.sessionId)
      if (!pending) pendingBySession.set(m.sessionId, (pending = new Set(inboxPending(m.sessionId))))
      return { ...m, delivered: !pending.has(m.id) }
    })
    return {
      root: opts.root,
      mainSessionId,
      git,
      sessions,
      actions: buildActions(git, sessions, mainSessionId),
      messages,
    }
  }

  /** Only what the state lists can be opened: a known worktree, or a session's enabled opener. */
  async function resolveOpen(body: { kind?: OpenKind; path?: string; sessionId?: string }) {
    const state = await buildState()
    if (body.kind === 'folder') {
      const wt = state.git.worktrees.find(w => w.path === body.path)
      if (!wt) throw new Error('worktree inconnu')
      return openSteps('folder', { cwd: wt.path }, openEnv())
    }
    const s = state.sessions.find(x => x.id === body.sessionId)
    if (!s) throw new Error('session inconnue')
    const opener = s.openers.find(o => o.kind === body.kind)
    if (!opener) throw new Error('ouverture inconnue')
    if (opener.disabled) throw new Error(opener.disabled)
    return openSteps(opener.kind, { cwd: s.cwd, sessionId: s.id, desktopId: s.desktopId }, openEnv())
  }

  // Server-sent events: one shared poll, pushed only when something changed.
  const clients = new Set<ReadableStreamDefaultController<string>>()
  let last = ''
  let timer: ReturnType<typeof setInterval> | null = null
  let busy = false

  async function tick(force = false) {
    if (busy) return
    busy = true
    try {
      const json = JSON.stringify(await buildState())
      if (force || json !== last) {
        last = json
        for (const c of clients) {
          try {
            c.enqueue(`data: ${json}\n\n`)
          } catch {
            clients.delete(c)
          }
        }
      }
    } catch (err) {
      console.error('gtr: état illisible :', err)
    } finally {
      busy = false
    }
  }

  function ensurePolling() {
    if (timer || clients.size === 0) return
    timer = setInterval(() => {
      if (clients.size === 0) {
        clearInterval(timer!)
        timer = null
        return
      }
      void tick()
    }, POLL_MS)
  }

  function trustedRequest(req: Request): string | null {
    // Only this machine, by name: a page elsewhere cannot rebind its name onto us.
    const host = (req.headers.get('host') ?? '').replace(/:\d+$/, '')
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return 'hôte refusé'
    if (req.method !== 'GET' && req.headers.get('x-gtr-token') !== token) return 'jeton manquant'
    return null
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: opts.port,
    idleTimeout: 0,
    async fetch(req) {
      const refused = trustedRequest(req)
      if (refused) return new Response(refused, { status: 403 })
      const url = new URL(req.url)

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = (await Bun.file(join(WEB_DIR, 'index.html')).text()).replace('__GTR_TOKEN__', token)
        return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      }
      if (req.method === 'GET' && /^\/[\w.-]+\.(js|css)$/.test(url.pathname)) {
        const file = Bun.file(join(WEB_DIR, url.pathname.slice(1)))
        if (await file.exists()) return new Response(file)
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        return Response.json(await buildState())
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        let ctrl!: ReadableStreamDefaultController<string>
        const stream = new ReadableStream<string>({
          start(c) {
            ctrl = c
            clients.add(c)
            ensurePolling()
            void tick(true)
          },
          cancel() {
            clients.delete(ctrl)
          },
        })
        return new Response(stream, {
          headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' },
        })
      }
      if (req.method === 'POST' && url.pathname === '/api/main') {
        const body = (await req.json().catch(() => ({}))) as { sessionId?: string | null }
        mainSessionId = body.sessionId || null
        void tick(true)
        return Response.json({ ok: true })
      }
      if (req.method === 'POST' && url.pathname === '/api/send') {
        const body = (await req.json().catch(() => ({}))) as { sessionId?: string; text?: string; label?: string }
        const text = body.text?.trim()
        if (!body.sessionId || !text) return Response.json({ error: 'session et texte requis' }, { status: 400 })
        try {
          const msg = enqueue(body.sessionId, text)
          sent.push({ id: msg.id, sessionId: body.sessionId, label: body.label ?? 'Message', text, at: msg.at })
          if (sent.length > SENT_LIMIT) sent.splice(0, sent.length - SENT_LIMIT)
          void tick(true)
          return Response.json({ ok: true, id: msg.id })
        } catch (err) {
          return Response.json({ error: String((err as Error).message) }, { status: 400 })
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/open') {
        const body = (await req.json().catch(() => ({}))) as { kind?: OpenKind; path?: string; sessionId?: string }
        try {
          await runSteps(await resolveOpen(body))
          return Response.json({ ok: true })
        } catch (err) {
          return Response.json({ error: String((err as Error).message) }, { status: 400 })
        }
      }
      return new Response('introuvable', { status: 404 })
    },
  })

  return { server, buildState }
}
