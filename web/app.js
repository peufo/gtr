// @ts-check
'use strict'

/** @import { Action, AppState, Commit, GitState, Opener, Session, Worktree } from '../src/types' */

/**
 * @typedef {{ sha: string, row: number, lane: number }} GraphNode
 * @typedef {{ from: number, fromLane: number, travel: number, to: number | null, toLane: number, parent: string }} GraphEdge
 * @typedef {{ kind: 'branch' | 'detached', name: string, worktree: Worktree | null }} Label
 * @typedef {Map<string | null, Session[]>} SessionsByWorktree
 * @typedef {{ label: string, why?: string, disabled: boolean, attrs: string }} MenuItem
 * @typedef {{ title: string, items: MenuItem[] }} MenuSection
 */

const TOKEN = /** @type {HTMLMetaElement} */ (document.querySelector('meta[name="gtr-token"]')).content
const ROW = 28
const LANE = 16
const PAD = 10
/** Closed sessions a worktree's menu offers to resume. */
const RESUME_LIMIT = 3
const LANE_COLORS = ['#3b6fc4', '#2f9e60', '#8e5bd0', '#c2410c', '#0e8a8a', '#b1488a', '#7a7a2e', '#5b6b7d']

/** Set by the first server event, before anything renders. @type {AppState} */
let state
/** @type {Element | null} */
let menuFor = null

/** @param {string} id */
const $ = id => /** @type {HTMLElement} */ (document.getElementById(id))
/** @type {Record<string, string>} */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
/** @param {unknown} s */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ENTITIES[c])
/** @param {string} p */
const base = p => p.split('/').pop() ?? p

/** @param {number} ms */
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return 'à l\'instant'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86400) return `${Math.floor(s / 3600)} h`
  return `${Math.floor(s / 86400)} j`
}

/** @param {Session} s */
function statusText(s) {
  if (!s.live) return 'fermée'
  if (s.status === 'busy') return 'occupée'
  if (s.status === 'waiting') return s.waitingFor ? `attend : ${s.waitingFor}` : 'attend'
  return 'disponible'
}
/** @param {Session} s */
const sessionName = s => s.title || s.name || s.id.slice(0, 8)

/* ---------- server ---------- */

/**
 * @param {string} path
 * @param {unknown} body
 * @returns {Promise<unknown>}
 */
async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gtr-token': TOKEN },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || res.statusText)
  return data
}

function connect() {
  const es = new EventSource('/api/events')
  es.onopen = () => $('conn').classList.add('on')
  es.onerror = () => $('conn').classList.remove('on')
  es.onmessage = ev => {
    state = JSON.parse(ev.data)
    render()
  }
}

/* ---------- graph layout ---------- */

// Lanes for a newest-first topological list: each commit takes the lane a child
// reserved for it; its first parent keeps that lane, other parents get new ones.
/**
 * @param {Commit[]} commits
 * @returns {{ nodes: GraphNode[], edges: GraphEdge[], width: number }}
 */
function layout(commits) {
  const index = new Map(commits.map((c, i) => [c.sha, i]))
  /** @type {(string | null)[]} */
  const lanes = []
  /** @type {GraphNode[]} */
  const nodes = []
  /** @type {GraphEdge[]} */
  const edges = []
  let width = 0
  /** @param {string} sha */
  const take = sha => {
    let i = lanes.indexOf(null)
    if (i === -1) i = lanes.push(null) - 1
    lanes[i] = sha
    return i
  }

  commits.forEach((c, row) => {
    let lane = lanes.indexOf(c.sha)
    if (lane === -1) lane = take(c.sha)
    // Other children that reserved this commit converge here.
    for (let j = 0; j < lanes.length; j++) if (j !== lane && lanes[j] === c.sha) lanes[j] = null
    lanes[lane] = null
    nodes.push({ sha: c.sha, row, lane })

    c.parents.forEach((p, k) => {
      const to = index.get(p)
      if (to === undefined) {
        edges.push({ from: row, fromLane: lane, travel: lane, to: null, toLane: lane, parent: p })
        return
      }
      let travel = lanes.indexOf(p)
      if (travel === -1) {
        if (k === 0 && lanes[lane] === null) {
          travel = lane
          lanes[lane] = p
        } else travel = take(p)
      }
      // toLane is known once the parent has its node, below.
      edges.push({ from: row, fromLane: lane, travel, to, toLane: travel, parent: p })
    })
    width = Math.max(width, lanes.length, lane + 1)
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
  })

  const laneOf = new Map(nodes.map(n => [n.sha, n.lane]))
  for (const e of edges) if (e.to !== null) e.toLane = laneOf.get(e.parent) ?? e.travel
  return { nodes, edges, width: Math.max(width, 1) }
}

/** @param {number} lane */
const X = lane => PAD + lane * LANE
/** @param {number} row */
const Y = row => row * ROW + ROW / 2

/**
 * @param {GraphEdge} e
 * @returns {{ d: string, stub?: boolean }}
 */
function edgePath(e) {
  const x1 = X(e.fromLane)
  const y1 = Y(e.from)
  const xt = X(e.travel)
  if (e.to === null) {
    // Parent outside the graph: a short stub.
    const y2 = y1 + ROW * 0.8
    return { d: `M${x1},${y1} C${x1},${y1 + ROW / 2} ${xt},${y1 + ROW / 2} ${xt},${y2}`, stub: true }
  }
  const x2 = X(e.toLane)
  const y2 = Y(e.to)
  if (e.to === e.from + 1) return { d: `M${x1},${y1} C${x1},${y1 + ROW / 2} ${x2},${y2 - ROW / 2} ${x2},${y2}` }
  let d = `M${x1},${y1}`
  const ya = y1 + ROW
  d += xt === x1 ? ` L${xt},${ya}` : ` C${x1},${y1 + ROW / 2} ${xt},${ya - ROW / 2} ${xt},${ya}`
  const yb = y2 - ROW
  d += ` L${xt},${yb}`
  d += xt === x2 ? ` L${x2},${y2}` : ` C${xt},${yb + ROW / 2} ${x2},${y2 - ROW / 2} ${x2},${y2}`
  return { d }
}

/* ---------- render ---------- */

function render() {
  const { git, sessions } = state
  $('repo-name').textContent = state.root
  document.title = `gtr · ${base(state.root)}`
  const pill = $('principal')
  pill.hidden = !git.principal
  pill.textContent = git.principal ?? ''
  pill.title = 'Branche principale (celle de la session principale)'

  renderPicker(sessions)
  renderGraph(git, sessions)
  renderWorktrees(git, sessions)
  renderBranches(git)
  renderMessages(sessions)
}

/** @param {Session[]} sessions */
function renderPicker(sessions) {
  const sel = /** @type {HTMLSelectElement} */ ($('main-session'))
  const current = state.mainSessionId ?? ''
  const opts = ['<option value="">— aucune —</option>']
  const live = sessions.filter(s => s.live)
  const closed = sessions.filter(s => !s.live)
  /** @param {Session} s */
  const opt = s =>
    `<option value="${s.id}">${esc(sessionName(s))} · ${esc(base(s.cwd))} · ${statusText(s)}${s.live ? '' : ` · ${ago(s.updatedAt)}`}</option>`
  if (live.length) opts.push(`<optgroup label="Vivantes">${live.map(opt).join('')}</optgroup>`)
  if (closed.length) opts.push(`<optgroup label="Récentes, fermées">${closed.map(opt).join('')}</optgroup>`)
  if (current && !sessions.some(s => s.id === current)) opts.push(`<option value="${current}">${current} (introuvable)</option>`)
  const html = opts.join('')
  if (sel.dataset.html !== html) {
    sel.innerHTML = html
    sel.dataset.html = html
  }
  if (document.activeElement !== sel) sel.value = current

  const hint = $('pick-hint')
  hint.hidden = !!current
  if (!current) {
    const candidates = (live.length ? live : closed).slice(0, 6)
    $('pick-list').innerHTML = candidates.length
      ? candidates
          .map(
            s => `<button data-pick="${s.id}"><span class="dot ${s.live ? s.status : 'closed'}"></span>
              <b>${esc(sessionName(s))}</b> · ${esc(base(s.cwd))} · ${statusText(s)}</button>`,
          )
          .join('')
      : '<span class="empty">Aucune session Claude dans ce repo.</span>'
  }
}

/**
 * @param {GitState} git
 * @param {Session[]} sessions
 */
function renderGraph(git, sessions) {
  const el = $('graph')
  const commits = git.commits
  if (!commits.length) {
    el.innerHTML = '<p class="empty">Aucun commit à afficher.</p>'
    return
  }
  const { nodes, edges, width } = layout(commits)
  // The principal branch's first-parent line.
  const principalTip = git.branches.find(b => b.name === git.principal)?.sha
  /** @type {Set<string>} */
  const onPrincipal = new Set()
  const bySha = new Map(commits.map(c => [c.sha, c]))
  for (let c = principalTip ? bySha.get(principalTip) : undefined; c; c = bySha.get(c.parents[0])) onPrincipal.add(c.sha)

  // Labels per commit.
  /** @type {Map<string, Label[]>} */
  const labels = new Map()
  /**
   * @param {string} sha
   * @param {Label} l
   */
  const add = (sha, l) => {
    const list = labels.get(sha)
    if (list) list.push(l)
    else labels.set(sha, [l])
  }
  const wtByPath = new Map(git.worktrees.map(w => [w.path, w]))
  for (const b of git.branches) add(b.sha, { kind: 'branch', name: b.name, worktree: b.worktree ? wtByPath.get(b.worktree) ?? null : null })
  for (const w of git.worktrees) if (!w.branch && w.head) add(w.head, { kind: 'detached', name: base(w.path), worktree: w })

  /** @type {SessionsByWorktree} */
  const sessionsByWt = new Map()
  for (const s of sessions) {
    if (!s.live) continue
    const list = sessionsByWt.get(s.worktree)
    if (list) list.push(s)
    else sessionsByWt.set(s.worktree, [s])
  }

  const gw = PAD * 2 + (width - 1) * LANE
  const h = commits.length * ROW + ROW
  let svg = `<svg width="${gw}" height="${h}">`
  for (const e of edges) {
    const p = edgePath(e)
    const child = commits[e.from].sha
    const accent = onPrincipal.has(child) && onPrincipal.has(e.parent)
    const color = accent ? 'var(--accent)' : LANE_COLORS[e.travel % LANE_COLORS.length]
    svg += `<path d="${p.d}" fill="none" stroke="${color}" stroke-width="${accent ? 3 : 1.6}"${p.stub ? ' stroke-dasharray="2 3"' : ''} opacity="${accent ? 1 : 0.75}"/>`
  }
  for (const n of nodes) {
    const accent = onPrincipal.has(n.sha)
    const color = accent ? 'var(--accent)' : LANE_COLORS[n.lane % LANE_COLORS.length]
    const isTip = labels.has(n.sha)
    svg += `<circle cx="${X(n.lane)}" cy="${Y(n.row)}" r="${isTip ? 5 : 3.5}" fill="${isTip ? color : 'var(--panel)'}" stroke="${color}" stroke-width="2"/>`
  }
  svg += '</svg>'

  const rows = commits
    .map((c, i) => {
      const ls = (labels.get(c.sha) ?? [])
        .sort((a, b) => rank(a, git) - rank(b, git))
        .map(l => labelHtml(l, git, sessionsByWt))
        .join('')
      const isRoot = c.sha === git.graphRoot
      const cls = ['row', onPrincipal.has(c.sha) && 'on-principal', ls && 'has-label', isRoot && 'root'].filter(Boolean).join(' ')
      return `<div class="${cls}" style="padding-left:${gw + 6}px" title="${esc(c.sha)}">
        ${ls}<span class="subject">${isRoot ? '… ' : ''}${esc(c.subject)}</span>
        <span class="meta sha">${c.sha.slice(0, 7)}</span><span class="meta">${esc(c.author)} · ${ago(c.time)}</span></div>`
    })
    .join('')
  const more = git.truncated ? '<p class="empty" style="padding-left:12px">… historique tronqué</p>' : ''
  el.innerHTML = svg + rows + more
}

/**
 * @param {Label} l
 * @param {GitState} git
 */
function rank(l, git) {
  if (l.name === git.principal) return 0
  if (l.name === git.mainBranch) return 1
  return l.worktree ? 2 : 3
}

/**
 * @param {Label} l
 * @param {GitState} git
 * @param {SessionsByWorktree} sessionsByWt
 */
function labelHtml(l, git, sessionsByWt) {
  const cls = ['label']
  if (l.kind === 'branch' && l.name === git.principal) cls.push('principal')
  else if (l.kind === 'branch' && l.name === git.mainBranch) cls.push('main')
  if (l.kind === 'detached') cls.push('detached')
  const wt = l.worktree
  const clickable = wt || state.actions.branches[l.name]
  if (clickable) cls.push('clickable')
  const dots = wt ? (sessionsByWt.get(wt.path) ?? []).map(s => `<span class="dot ${s.status}" title="${esc(sessionName(s))} : ${statusText(s)}"></span>`).join('') : ''
  const wtName = wt ? base(wt.path) : ''
  const wtTag = wt && !wt.isMain ? `<span class="wt" title="worktree ${esc(wt.path)}">⌂${wtName === l.name ? '' : ` ${esc(wtName)}`}</span>` : ''
  const data = wt ? `data-wt="${esc(wt.path)}"` : clickable ? `data-branch="${esc(l.name)}"` : ''
  return `<span class="${cls.join(' ')}" ${data}>${dots}${esc(l.kind === 'detached' ? 'HEAD' : l.name)}${wtTag}</span>`
}

/** @param {Session} s */
function sessionHtml(s) {
  const warn = s.live && !s.bridge ? '<span class="badge warn" title="Installe le mod gtr-bridge puis relance la session">mod absent</span>' : ''
  const pending = s.pending ? `<span class="badge">${s.pending} en attente</span>` : ''
  const isMain = s.id === state.mainSessionId ? '<span class="badge">principale</span>' : ''
  const snippet = s.lastReply || s.lastPrompt
  const who = s.lastReply ? '' : '<b>toi :</b> '
  return `<div class="session">
    <div class="session-head"><span class="dot ${s.live ? s.status : 'closed'}"></span>
      <span class="title" title="${esc(s.id)}">${esc(sessionName(s))}</span>${isMain}${warn}${pending}
      <span class="state">${statusText(s)}</span></div>
    ${snippet ? `<div class="snippet">${who}${esc(snippet)}</div>` : ''}
    ${s.live ? `<div class="actions"><button data-free="${s.id}" ${s.bridge ? '' : 'disabled'}>Message…</button><button data-menu-session="${s.id}">Ouvrir ▾</button></div>` : ''}
  </div>`
}

/**
 * The card's buttons, all but « Supprime », which removeIcon puts in the card's corner.
 * @param {Action[]} actions
 * @param {string} attr
 */
function actionButtons(actions, attr) {
  return actions
    .map((a, i) =>
      a.key === 'remove'
        ? ''
        : `<button ${attr} data-i="${i}" ${a.target ? '' : 'disabled'} title="${esc(a.disabled ?? `→ ${a.targetLabel}`)}">${esc(a.label)}</button>`,
    )
    .join('')
}

const TRASH =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 7v4M9.2 7v4"/></svg>'

/**
 * @param {Action[]} actions
 * @param {string} attr
 */
function removeIcon(actions, attr) {
  const i = actions.findIndex(a => a.key === 'remove')
  if (i === -1) return ''
  const a = actions[i]
  const why = a.disabled ? ` (${a.disabled})` : ` → ${a.targetLabel}`
  return `<button ${attr} data-i="${i}" class="icon danger" ${a.target ? '' : 'disabled'} title="${esc(a.label + why)}" aria-label="${esc(a.label)}">${TRASH}</button>`
}

/**
 * @param {GitState} git
 * @param {Session[]} sessions
 */
function renderWorktrees(git, sessions) {
  const html = git.worktrees
    .map(wt => {
      const b = git.branches.find(x => x.name === wt.branch)
      const isPrincipal = wt.branch && wt.branch === git.principal
      const dirty = git.dirty[wt.path] ?? 0
      const stats = [
        b && !isPrincipal && b.ahead ? `<span class="ahead">↑${b.ahead}</span>` : '',
        b && !isPrincipal && b.behind ? `<span class="behind">↓${b.behind} sur ${esc(git.principal)}</span>` : '',
        b && !isPrincipal && !b.ahead && !b.behind ? '<span>à jour</span>' : '',
        dirty ? `<span class="dirty">● ${dirty} modifié(s)</span>` : '<span>propre</span>',
        wt.locked ? '<span>verrouillé</span>' : '',
        wt.prunable ? '<span class="behind">à nettoyer</span>' : '',
      ].join('')
      const ss = sessions.filter(s => s.live && s.worktree === wt.path)
      const actions = state.actions.worktrees[wt.path] ?? []
      return `<div class="card ${isPrincipal ? 'principal' : ''}" data-card="${esc(wt.path)}">
        <div class="card-head"><span class="name">${wt.isMain ? 'principal' : esc(base(wt.path))}</span>
          <span class="branch mono">${esc(wt.branch ?? `HEAD ${wt.head.slice(0, 7)}`)}</span>
          ${removeIcon(actions, `data-wt-action="${esc(wt.path)}"`)}
          <button class="open-btn" data-menu-wt="${esc(wt.path)}">Ouvrir ▾</button></div>
        <div class="path" title="${esc(wt.path)}">${esc(wt.path)}</div>
        <div class="stats">${stats}</div>
        ${actions.length ? `<div class="actions">${actionButtons(actions, `data-wt-action="${esc(wt.path)}"`)}</div>` : ''}
        ${ss.map(sessionHtml).join('')}
      </div>`
    })
    .join('')
  $('worktrees').innerHTML = html || '<p class="empty">Aucun worktree.</p>'
}

/** @param {GitState} git */
function renderBranches(git) {
  const entries = Object.entries(state.actions.branches)
  $('branches-title').hidden = entries.length === 0
  $('branches').innerHTML = entries
    .map(([name, actions]) => {
      const b = git.branches.find(x => x.name === name)
      return `<div class="card" data-card-branch="${esc(name)}">
        <div class="card-head"><span class="name mono">${esc(name)}</span>${removeIcon(actions, `data-branch-action="${esc(name)}"`)}</div>
        <div class="stats">${b?.ahead ? `<span class="ahead">↑${b.ahead}</span>` : ''}${b?.behind ? `<span class="behind">↓${b.behind} sur ${esc(git.principal)}</span>` : ''}</div>
        <div class="actions">${actionButtons(actions, `data-branch-action="${esc(name)}"`)}</div>
      </div>`
    })
    .join('')
}

/** @param {Session[]} sessions */
function renderMessages(sessions) {
  const list = [...state.messages].reverse()
  $('messages-title').hidden = list.length === 0
  const byId = new Map(sessions.map(s => [s.id, s]))
  $('messages').innerHTML = list
    .map(m => {
      const s = byId.get(m.sessionId)
      return `<li><div class="m-head"><span class="${m.delivered ? 'delivered' : 'pending'}">${m.delivered ? '✓ livré' : '⏳ en attente'}</span>
        <span>${esc(m.label)} → ${esc(s ? sessionName(s) : m.sessionId.slice(0, 8))}</span><span>${ago(m.at)}</span></div>
        <div class="m-text">${esc(m.text)}</div></li>`
    })
    .join('')
}

/* ---------- interactions ---------- */

/**
 * @param {Action[]} actions
 * @param {string} attr
 * @returns {MenuItem[]}
 */
const actionItems = (actions, attr) =>
  actions.map((a, i) => ({ label: a.label, why: a.disabled ?? `→ ${a.targetLabel}`, disabled: !a.target, attrs: `${attr} data-i="${i}"` }))

/**
 * @param {Session} s
 * @param {boolean} withDisabled
 * @returns {MenuItem[]}
 */
const openerItems = (s, withDisabled) =>
  s.openers
    .filter(o => withDisabled || !o.disabled)
    .map(/** @param {Opener} o */ o => ({ label: o.label, why: o.disabled, disabled: !!o.disabled, attrs: `data-open="${o.kind}" data-session="${s.id}"` }))

/**
 * The worktree's folder, its live sessions, then the last closed ones to resume.
 * @param {string} path
 * @returns {MenuSection[]}
 */
function openSections(path) {
  const wt = state.git.worktrees.find(w => w.path === path)
  const name = wt?.isMain ? 'principal' : base(path)
  /** @type {MenuSection[]} */
  const sections = [{ title: `Ouvrir ${name}`, items: [{ label: 'Dans VS Code', disabled: false, attrs: `data-open="folder" data-path="${esc(path)}"` }] }]
  const ofWt = state.sessions.filter(s => s.worktree === path)
  for (const s of ofWt.filter(s => s.live)) sections.push({ title: `${sessionName(s)} · ${statusText(s)}`, items: openerItems(s, true) })
  for (const s of ofWt.filter(s => !s.live).slice(0, RESUME_LIMIT)) {
    const items = openerItems(s, false)
    if (items.length) sections.push({ title: `${sessionName(s)} · fermée · ${ago(s.updatedAt)}`, items })
  }
  return sections
}

/**
 * @param {Element} anchor
 * @param {MenuSection[]} sections
 */
function openMenu(anchor, sections) {
  const menu = $('menu')
  menu.innerHTML = sections
    .filter(sec => sec.items.length)
    .map(
      sec =>
        `<div class="menu-title">${esc(sec.title)}</div>` +
        sec.items
          .map(it => `<button ${it.attrs} ${it.disabled ? 'disabled' : ''}>${esc(it.label)}${it.why ? `<span class="why">${esc(it.why)}</span>` : ''}</button>`)
          .join(''),
    )
    .join('')
  const r = anchor.getBoundingClientRect()
  menu.hidden = false
  menu.style.left = `${Math.min(r.left, innerWidth - menu.offsetWidth - 8)}px`
  menu.style.top = `${Math.min(r.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`
  menuFor = anchor
}
function closeMenu() {
  $('menu').hidden = true
  menuFor = null
}

/** @param {{ title: string, target: string, targetLabel: string, text: string, confirm: boolean }} opts */
function compose({ title, target, targetLabel, text, confirm }) {
  const dlg = /** @type {HTMLDialogElement} */ ($('compose'))
  const textarea = /** @type {HTMLTextAreaElement} */ ($('compose-text'))
  $('compose-title').textContent = title
  $('compose-target').textContent = targetLabel
  textarea.value = text
  const warn = $('compose-warn')
  warn.hidden = !confirm
  warn.textContent = confirm ? 'Action destructive : relis avant d\'envoyer.' : ''
  $('compose-send').textContent = confirm ? 'Confirmer et envoyer' : 'Envoyer'
  dlg.returnValue = ''
  dlg.onclose = async () => {
    if (dlg.returnValue !== 'send') return
    const value = textarea.value.trim()
    if (!value) return
    try {
      await post('/api/send', { sessionId: target, text: value, label: title })
    } catch (err) {
      alert(`Envoi impossible : ${errorMessage(err)}`)
    }
  }
  dlg.showModal()
  textarea.focus()
}

/** @param {Action | undefined} a */
function runAction(a) {
  closeMenu()
  if (!a?.target) return
  compose({ title: a.label, target: a.target, targetLabel: a.targetLabel, text: a.text, confirm: a.confirm })
}

/**
 * @param {string} kind
 * @param {string | undefined} path
 * @param {string | undefined} sessionId
 */
async function openIn(kind, path, sessionId) {
  closeMenu()
  try {
    await post('/api/open', { kind, path, sessionId })
  } catch (err) {
    alert(`Ouverture impossible : ${errorMessage(err)}`)
  }
}

/** @param {unknown} err */
const errorMessage = err => (err instanceof Error ? err.message : String(err))

document.addEventListener('click', ev => {
  const target = /** @type {Element} */ (ev.target)
  const t = /** @type {HTMLElement | null} */ (target.closest('button, .label.clickable'))
  if (!t) {
    if (!target.closest('#menu')) closeMenu()
    return
  }
  const d = t.dataset
  const i = Number(d.i)
  if (d.pick !== undefined) return void selectMain(d.pick)
  if (d.open !== undefined) return void openIn(d.open, d.path, d.session)
  if (d.menuWt !== undefined) {
    if (menuFor === t) return closeMenu()
    return openMenu(t, openSections(d.menuWt))
  }
  if (d.menuSession !== undefined) {
    if (menuFor === t) return closeMenu()
    const s = state.sessions.find(x => x.id === d.menuSession)
    return s && openMenu(t, [{ title: `Ouvrir ${sessionName(s)}`, items: openerItems(s, true) }])
  }
  if (d.wtAction !== undefined) return void runAction(state.actions.worktrees[d.wtAction]?.[i])
  if (d.branchAction !== undefined) return void runAction(state.actions.branches[d.branchAction]?.[i])
  if (d.free !== undefined) {
    const s = state.sessions.find(x => x.id === d.free)
    if (!s) return
    return void compose({ title: 'Message', target: s.id, targetLabel: sessionName(s), text: '', confirm: false })
  }
  if (d.wt !== undefined && t.classList.contains('label')) {
    if (menuFor === t) return closeMenu()
    const card = document.querySelector(`[data-card="${CSS.escape(d.wt)}"]`)
    card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    card?.classList.remove('flash')
    void (/** @type {HTMLElement | null} */ (card)?.offsetWidth)
    card?.classList.add('flash')
    const orders = actionItems(state.actions.worktrees[d.wt] ?? [], `data-wt-action="${esc(d.wt)}"`)
    return openMenu(t, [...openSections(d.wt), { title: 'Ordres', items: orders }])
  }
  if (d.branch !== undefined && t.classList.contains('label')) {
    if (menuFor === t) return closeMenu()
    return openMenu(t, [{ title: `Branche ${d.branch}`, items: actionItems(state.actions.branches[d.branch] ?? [], `data-branch-action="${esc(d.branch)}"`) }])
  }
})
document.addEventListener('keydown', ev => ev.key === 'Escape' && closeMenu())
// A long menu scrolls itself: only scrolling elsewhere closes it.
addEventListener('scroll', ev => ev.target !== $('menu') && closeMenu(), true)
// Cmd+Enter (Ctrl+Enter elsewhere) sends the message, through the form so `required` still applies.
$('compose-text').addEventListener('keydown', ev => {
  if (ev.key !== 'Enter' || !(ev.metaKey || ev.ctrlKey) || ev.isComposing) return
  ev.preventDefault()
  const form = /** @type {HTMLFormElement} */ ($('compose-form'))
  form.requestSubmit(/** @type {HTMLButtonElement} */ ($('compose-send')))
})

/** @param {string} id */
async function selectMain(id) {
  try {
    await post('/api/main', { sessionId: id || null })
  } catch (err) {
    alert(errorMessage(err))
  }
}
$('main-session').addEventListener('change', ev => selectMain(/** @type {HTMLSelectElement} */ (ev.target).value))

// The right panel's width: dragged from its left edge, kept in localStorage, reset by a double click.
{
  const ASIDE_KEY = 'gtr.asideWidth'
  const ASIDE_MIN = 260
  const mainEl = /** @type {HTMLElement} */ (document.querySelector('main'))
  const resizer = $('resizer')
  /** Clamps so the graph keeps at least 320 px. @param {number} w */
  const clamp = w => Math.round(Math.min(Math.max(w, ASIDE_MIN), Math.max(ASIDE_MIN, innerWidth - 320)))
  /** @param {number | null} w */
  const setWidth = w => {
    if (w === null) mainEl.style.removeProperty('--aside-w')
    else mainEl.style.setProperty('--aside-w', `${clamp(w)}px`)
  }
  /** @param {string | null} v */
  const store = v => {
    try {
      if (v === null) localStorage.removeItem(ASIDE_KEY)
      else localStorage.setItem(ASIDE_KEY, v)
    } catch {}
  }
  try {
    const saved = Number(localStorage.getItem(ASIDE_KEY))
    if (saved > 0) setWidth(saved)
  } catch {}

  resizer.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return
    ev.preventDefault()
    resizer.setPointerCapture(ev.pointerId)
    resizer.classList.add('dragging')
    document.body.classList.add('resizing')
    closeMenu()
  })
  resizer.addEventListener('pointermove', ev => {
    if (resizer.hasPointerCapture(ev.pointerId)) setWidth(mainEl.getBoundingClientRect().right - ev.clientX)
  })
  /** @param {PointerEvent} ev */
  const end = ev => {
    if (!resizer.classList.contains('dragging')) return
    resizer.releasePointerCapture(ev.pointerId)
    resizer.classList.remove('dragging')
    document.body.classList.remove('resizing')
    const w = mainEl.style.getPropertyValue('--aside-w')
    if (w) store(String(parseInt(w)))
  }
  resizer.addEventListener('pointerup', end)
  resizer.addEventListener('pointercancel', end)
  resizer.addEventListener('dblclick', () => {
    setWidth(null)
    store(null)
  })
  addEventListener('resize', () => {
    const w = mainEl.style.getPropertyValue('--aside-w')
    if (w) setWidth(parseInt(w))
  })
}

connect()
