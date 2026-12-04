#!/usr/bin/env bun
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { findRepoRoot, listWorktrees } from './git'
import { startServer } from './server'
import { listSessions } from './sessions'

const USAGE = `Usage: gtr [repo=./] [options]

Affiche les branches, les worktrees et les sessions Claude du repo dans une page web.

Options:
  --session-id <uuid>   Session principale (sinon : à choisir dans la page)
  --port <n>            Port (défaut 7420, ou un port libre)
  --depth <n>           Commits affichés sous la base commune avec main (défaut 3)
  --no-open             Ne pas ouvrir le navigateur
  -h, --help            Cette aide
`

function fail(msg: string): never {
  console.error(`gtr: ${msg}\n\n${USAGE}`)
  process.exit(1)
}

type Args = { repo: string; sessionId: string | null; port: number | null; depth: number; open: boolean }

function parseArgs(argv: string[]): Args {
  const args: Args = { repo: './', sessionId: null, port: null, depth: 3, open: true }
  let repoSet = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    const value = () => argv[++i] ?? fail(`${a} attend une valeur`)
    if (a === '-h' || a === '--help') {
      console.log(USAGE)
      process.exit(0)
    } else if (a === '--session-id') args.sessionId = value()
    else if (a.startsWith('--session-id=')) args.sessionId = a.slice('--session-id='.length)
    else if (a === '--port') args.port = Number(value())
    else if (a === '--depth') args.depth = Number(value())
    else if (a === '--no-open') args.open = false
    else if (a.startsWith('-')) fail(`option inconnue : ${a}`)
    else if (!repoSet) {
      args.repo = a.replace(/^repo=/, '')
      repoSet = true
    } else fail(`argument en trop : ${a}`)
  }
  if (args.sessionId && !/^[0-9a-f-]{36}$/i.test(args.sessionId)) fail('--session-id attend un uuid')
  if (args.port !== null && !(Number.isInteger(args.port) && args.port >= 0)) fail('--port attend un entier')
  if (!(Number.isInteger(args.depth) && args.depth >= 0)) fail('--depth attend un entier')
  return args
}

const args = parseArgs(process.argv.slice(2))
const dir = resolve(args.repo)
if (!existsSync(dir)) fail(`${dir} n'existe pas`)
const root = await findRepoRoot(dir)
if (!root) fail(`${dir} n'est pas dans un repo git`)

function start(port: number) {
  return startServer({ root: root!, port, depth: args.depth, sessionId: args.sessionId })
}

let started: ReturnType<typeof start>
try {
  started = start(args.port ?? 7420)
} catch (err) {
  if (args.port !== null) fail(`port ${args.port} indisponible : ${(err as Error).message}`)
  started = start(0)
}

const url = `http://127.0.0.1:${started.server.port}/`
console.log(`gtr  ${root}\n     ${url}`)

const sessions = listSessions(await listWorktrees(root))
if (args.sessionId) {
  const s = sessions.find(x => x.id === args.sessionId)
  if (!s) console.log(`     session ${args.sessionId} : introuvable dans ce repo`)
  else console.log(`     session principale : ${s.title ?? s.name ?? s.id} (${s.live ? s.status : 'fermée'})`)
} else {
  const live = sessions.filter(s => s.live)
  console.log(`     ${live.length} session(s) vivante(s) dans le repo : choisis la principale dans la page`)
  for (const s of live) console.log(`       ${s.id}  ${s.status.padEnd(7)}  ${s.title ?? s.name ?? ''}`)
}

if (args.open) {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'
  try {
    Bun.spawn([opener, url], { stdout: 'ignore', stderr: 'ignore' })
  } catch {}
}
