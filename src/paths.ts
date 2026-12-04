import { homedir } from 'node:os'
import { join } from 'node:path'

export const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
/** Shared with the gtr-bridge mod: inbox/<session-id>.jsonl and state/<session-id>.json. */
export const TREE_DIR = join(CLAUDE_DIR, 'tree')
