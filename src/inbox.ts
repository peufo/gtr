import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { TREE_DIR } from './paths'

const INBOX_DIR = join(TREE_DIR, 'inbox')

export type InboxMessage = { id: string; text: string; at: number }

/** Queues a message for the session; the gtr-bridge mod in that session submits it. */
export function enqueue(sessionId: string, text: string): InboxMessage {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error('session id invalide')
  mkdirSync(INBOX_DIR, { recursive: true })
  const msg: InboxMessage = { id: crypto.randomUUID(), text, at: Date.now() }
  appendFileSync(join(INBOX_DIR, `${sessionId}.jsonl`), JSON.stringify(msg) + '\n', { mode: 0o600 })
  return msg
}

/** Ids of the messages the session has not picked up yet. */
export function inboxPending(sessionId: string): string[] {
  const ids: string[] = []
  for (const name of [`${sessionId}.jsonl`, `${sessionId}.processing`]) {
    let raw = ''
    try {
      raw = readFileSync(join(INBOX_DIR, name), 'utf8')
    } catch {
      continue
    }
    for (const line of raw.split('\n')) {
      try {
        const m = JSON.parse(line) as InboxMessage
        if (m.id) ids.push(m.id)
      } catch {}
    }
  }
  return ids
}
