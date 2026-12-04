import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where Claude Desktop keeps one JSON record per Code session: <account>/<org>/local_<uuid>.json. */
const SESSIONS_DIR = join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions')

export type DesktopSession = { id: string; archived: boolean }

type DesktopRecord = {
  sessionId?: string
  cliSessionId?: string
  lastAssistantCliSessionId?: string
  isArchived?: boolean
}

const cache = new Map<string, { mtime: number; ids: string[]; session: DesktopSession | null }>()

/** Desktop's sessions by the CLI session ids they ran, read again only when a record changes. */
export function desktopIndex(dir = SESSIONS_DIR): Map<string, DesktopSession> {
  const index = new Map<string, DesktopSession>()
  const seen = new Set<string>()
  for (const account of list(dir)) {
    for (const org of list(join(dir, account))) {
      for (const f of list(join(dir, account, org))) {
        if (!/^local_[A-Za-z0-9-]+\.json$/.test(f)) continue
        const path = join(dir, account, org, f)
        seen.add(path)
        let mtime: number
        try {
          mtime = statSync(path).mtimeMs
        } catch {
          continue
        }
        let entry = cache.get(path)
        if (!entry || entry.mtime !== mtime) {
          entry = { mtime, ...parse(path) }
          cache.set(path, entry)
        }
        if (!entry.session) continue
        // A live, unarchived record wins over an archived one for the same CLI session.
        for (const id of entry.ids) {
          const prev = index.get(id)
          if (!prev || (prev.archived && !entry.session.archived)) index.set(id, entry.session)
        }
      }
    }
  }
  for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path)
  return index
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function parse(path: string): { ids: string[]; session: DesktopSession | null } {
  let r: DesktopRecord
  try {
    r = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return { ids: [], session: null }
  }
  if (!r.sessionId || !/^local_[A-Za-z0-9-]{1,64}$/.test(r.sessionId)) return { ids: [], session: null }
  const ids = [r.cliSessionId, r.lastAssistantCliSessionId].filter((x): x is string => !!x)
  return { ids: [...new Set(ids)], session: { id: r.sessionId, archived: !!r.isArchived } }
}
