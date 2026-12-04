import type { EngineInterface, Register } from 'claude-code'

// gtr-bridge: the session side of gtr.
// - the gtr server appends messages to <config>/tree/inbox/<session-id>.jsonl;
//   this mod picks them up and submits them as if the person had typed them;
// - it publishes the session's state to <config>/tree/state/<session-id>.json,
//   which the gtr page reads to show what each session is doing.

const POLL_MS = 1500
const HEARTBEAT_MS = 20_000

type Paths = { inbox: string; processing: string; state: string }

let paths: Paths | undefined
let draining = false
let lastState: { status: string; waitingFor?: string } = { status: 'idle' }

async function resolvePaths($: EngineInterface): Promise<Paths> {
  if (paths) return paths
  const id = await $.session.id()
  const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${await $.env.get('HOME')}/.claude`
  const base = `${configDir}/tree`
  paths = {
    inbox: `${base}/inbox/${id}.jsonl`,
    processing: `${base}/inbox/${id}.processing`,
    state: `${base}/state/${id}.json`,
  }
  return paths
}

async function writeState($: EngineInterface): Promise<void> {
  const p = await resolvePaths($)
  const body = {
    ...lastState,
    cwd: await $.session.cwd(),
    updatedAt: await $.clock.now(),
  }
  await $.fs.write(p.state, JSON.stringify(body))
}

async function drain($: EngineInterface): Promise<void> {
  if (draining) return
  draining = true
  try {
    const p = await resolvePaths($)
    // A .processing file left over by a reload or a crash is handled first.
    if (!(await $.fs.exists(p.processing))) {
      if (!(await $.fs.exists(p.inbox))) return
      // The rename is atomic: the server never appends to a file we are reading.
      await $.fs.rename(p.inbox, p.processing)
    }
    const raw = await $.fs.read(p.processing)
    await $.fs.remove(p.processing)

    const texts: string[] = []
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue
      try {
        const msg = JSON.parse(line) as { text?: unknown }
        if (typeof msg.text === 'string' && msg.text.trim() !== '') texts.push(msg.text)
      } catch {
        // a half-written line: skip it
      }
    }
    for (const text of texts) {
      $.ui.toast('gtr : message reçu')
      void $.prompt.submit({ text, asUser: true })
    }
  } finally {
    draining = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // No isInteractive check: the desktop app hosts its sessions through the SDK,
    // where it is false, and they need the heartbeat and the inbox too.
    void writeState($).catch(() => undefined)
    $.clock.every(POLL_MS, () => {
      void drain($).catch(() => undefined)
    })
    $.clock.every(HEARTBEAT_MS, () => {
      void writeState($).catch(() => undefined)
    })

    return started
  })

  on('session.state', async ($, e, next) => {
    const result = await next(e)
    lastState = { status: e.status, waitingFor: e.waitingFor }
    void writeState($).catch(() => undefined)
    return result
  })
}
