// This dialog belongs to the viewer. Nothing from a private review is sent
// to the artifact frame, and following a link only ever reads a review.
import { $, fill, api, me, copyText } from './shell.js'
import { saveDecision } from './journal.js'
import { comparison, scenario } from './options.js'
import { setup, discussion, compose } from './review-tools.js'

const palette = ['yellow', 'blue', 'green', 'gray', 'pink', 'white']
const note = v => v?.kind === 'note' && (v.text === undefined || typeof v.text === 'string')

function card(label, value) {
  const color = palette.includes(value?.fill) ? value.fill : 'yellow'
  return $('div', { className: 'review-card' },
    $('b', { textContent: label }),
    note(value) ? $('div', { className: 'review-paper ' + color, textContent: value.text || '(empty note)' }) :
      value === undefined ? $('p', { textContent: 'Note deleted' }) :
        $('pre', { textContent: JSON.stringify(value, null, 2) }))
}

// A proposal replaces the entire document. Surface removed properties and
// position or formatting changes even if the note still looks identical.
function differences(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  const show = (obj, k) => Object.hasOwn(obj, k) ? JSON.stringify(obj[k]) : 'Absent'
  const rows = []
  for (const k of keys) {
    const from = show(before, k), to = show(after, k)
    if (from === to) continue
    rows.push($('tr', {}, $('th', { scope: 'row', textContent: k }),
      $('td', { textContent: from }), $('td', { textContent: to })))
  }
  if (!rows.length) return null
  return $('table', {}, $('caption', { textContent: 'Changed fields' }),
    $('thead', {}, $('tr', {}, ['Field', 'Original', 'Proposed'].map(textContent => $('th', { scope: 'col', textContent })))),
    $('tbody', {}, rows))
}

export function review(board, dlg, body, events, initial, showComment) {
  const owner = board.role === 'owner'
  const draft = Object.assign(Object.create(null), { login: me.login })
  let rid, path, support, origin, timer, watch, busy = false, pending = false
  const status = textContent => $('p', { role: 'status', className: 'review-status', textContent })
  const button = (textContent, onclick, className = '') => $('button', { textContent, onclick, className })
  const input = $('input', { ariaLabel: 'Review ID', placeholder: 'Review ID', autocomplete: 'off', required: true })
  const form = $('form', { className: 'row', onsubmit: e => {
    e.preventDefault()
    if (!busy) read(input.value.trim())
  } }, input, $('button', { type: 'submit', className: 'go', textContent: 'Open review' }))

  function prompt(message) {
    watch?.abort()
    path = null
    clearTimeout(timer)
    fill(body, status(message), form, owner && board.type === 'whiteboard' && setup(board, id => read(id)))
    input.focus()
  }

  function draw(r) {
    clearTimeout(timer)
    if (board.type !== 'whiteboard' || r.id !== rid || r.kind !== 'doc' || !/^shapes\/[^/]+$/.test(r.path) || !note(r.before) || (r.digest && !note(r.after))) {
      prompt('This viewer compares one whiteboard note. Use the CLI to inspect other changes.')
      if (r.id === rid) body.prepend($('pre', { textContent: 'canvi review show ' + board.id + ' ' + rid }))
      return
    }
    path = r.path
    const evidence = r.evidence
    support = evidence?.path
    origin = r.origin && '_comments/' + r.origin.id
    const expires = Date.parse(r.expires)
    if (expires <= Date.now()) return prompt('This review has expired. Ask the owner for a new review.')
    timer = setTimeout(() => prompt('This review has expired. Ask the owner for a new review.'), expires - Date.now())
    const changes = r.digest && differences(r.before, r.after)
    const state = r.undone ? 'Restored the original at revision ' + r.undone + '.' :
      r.applied ? 'Applied at revision ' + r.applied + (r.undoBlocked ? ' · Undo unavailable because the note or board changed.' : '') :
      r.rejected ? 'Proposal rejected. The board is unchanged.' :
      evidence?.changed ? 'Supporting note changed. A fresh review is required.' :
      r.conflict ? 'The note changed. Keep the current edit and open a fresh review.' :
      !r.digest && r.writer === me.login ? 'Your turn to propose new wording.' :
      !r.digest ? 'Waiting for the writer. Refresh after they submit a proposal.' :
      r.changes && r.writer === me.login ? 'Changes requested. Read the feedback and revise below.' :
      r.changes ? 'Changes requested. Waiting for the writer to revise.' :
      !changes ? 'No fields changed.' :
      owner ? 'Ready for your approval' : 'Only the board owner can approve this edit.'
    const link = new URL('/a/' + board.id, location.origin)
    link.searchParams.set('review', rid)
    const copy = button('Copy link', async () => {
      try {
        await navigator.clipboard.writeText(link.href)
        copy.textContent = 'Copied'
      } catch {
        const url = $('input', { ariaLabel: 'Review link', value: link.href, readOnly: true })
        copy.replaceWith(url)
        url.select()
      }
    })
    const notice = $('p', { role: 'status', className: 'warning' })
    const actions = $('div', { className: 'row review-actions' },
      button('Refresh', () => read(rid)), copy, copyText('Copy CLI command', 'canvi review show ' + board.id + ' ' + rid),
      owner && r.applied && !r.undone && !r.undoBlocked && button('Undo this edit', () => {
        if (confirm('Restore the original note shown above? Only this edit will be undone.')) read(rid, 'undo', { base: r.applied, approve: r.digest })
      }),
      owner && !r.applied && button('Revoke', () => {
        if (confirm('Remove this review and its proposal? The board will stay unchanged.')) read(rid, 'revoke', {})
      }),
      owner && !r.applied && !r.conflict && !r.changes && !r.rejected && changes &&
        button('Approve and apply', () => read(rid, 'apply', { approve: r.digest }), 'go'))
    fill(body,
      $('div', { className: 'review-target' }, $('strong', { textContent: board.title }), ' / ', $('code', { textContent: r.path }), ' · revision ' + r.base),
      $('p', { className: 'dim', textContent: 'Writer ' + r.writer + ' · Reviewer ' + r.reviewer }),
      status(state),
      r.origin && button('Show original comment', async () => {
        try {
          if (!await showComment(r.origin, dlg)) read(r.id)
        } catch { notice.textContent = 'Could not check the comment. Refresh to check access.' }
      }),
      r.history?.length ? $('strong', { textContent: 'Proposal ' + (r.history.length + 1) }) : null,
      $('div', { className: 'review-cards' }, card('Original', r.before),
        r.digest && card(r.applied ? 'Applied' : 'Proposed', r.after),
        r.conflict && card('Current on board', r.current)),
      evidence && $('div', {}, $('strong', { textContent: 'Supporting note · ' + support + ' · revision ' + evidence.base }),
        $('div', { className: 'review-cards' }, card('At review start', evidence.before),
          evidence.changed && (evidence.revision && evidence.current === undefined ?
            status('The updated note is too large to display.') : card('Now', evidence.current)))),
      changes,
      discussion(r, owner, (op, payload) => read(rid, op, payload), draft),
      compose(r, draft, (op, payload) => read(rid, op, payload, r), card),
      $('p', { className: 'dim', textContent: 'Review ' + rid + ' · Expires ' + new Date(expires).toLocaleTimeString() }),
      notice, actions,
      owner && !!r.applied && !r.undone && saveDecision(board.id, r),
      owner && scenario(r),
      owner && !r.applied && !r.rejected && !r.conflict && setup(board, id => read(id), r),
      owner && r.digest && !r.applied && !r.rejected && !r.changes && !r.conflict && comparison(board, r, read, card, differences))
    if (!r.applied && !r.rejected && !r.conflict && r.updated) {
      watch = new AbortController()
      changesFor(r, notice, watch.signal)
    }
  }

  // Never replace a displayed proposal with another writer revision under
  // a pending click. Stop the old actions and ask for an explicit refresh.
  async function changesFor(r, notice, signal) {
    const q = new URLSearchParams({ since: r.updated, seconds: 55, signal: 1 })
    try {
      while (dlg.open && !signal.aborted) {
        const res = await fetch('/api/a/' + board.id + '/reviews/' + r.id + '/wait?' + q, { signal })
        if (signal.aborted || !dlg.open) return
        if ([403, 404, 410].includes(res.status)) return read(r.id)
        if (!res.ok) throw new Error()
        const update = await res.json()
        if (signal.aborted || !dlg.open) return
        if (update.changed) {
          notice.textContent = 'The review has an update. Refresh to inspect it.'
          const form = body.querySelector('.writer-proposal')
          if (form) form.inert = true
          for (const b of body.querySelectorAll('button')) if (!['Refresh', 'Revoke'].includes(b.textContent)) b.disabled = true
          if (update.terminal || !update.updated) return
          // The proposal on screen stays pinned. Keep waiting for a revoke.
          q.set('since', update.updated)
        }
      }
    } catch {
      if (!signal.aborted) notice.textContent = 'Updates paused. Refresh to check the latest review.'
    }
  }

  async function read(id, op, payload, composing) {
    if (busy || !dlg.open) return
    if (!/^[a-z2-9]{12}$/.test(id)) return prompt('Enter the 12-character review ID from the owner.')
    watch?.abort()
    busy = true
    rid = id
    input.value = id
    clearTimeout(timer)
    const url = '/a/' + board.id + '/reviews/' + rid
    fill(body, status(op === 'undo' ? 'Restoring the note…' : op === 'apply' ? 'Applying edit…' : op === 'revoke' ? 'Revoking review…' : composing ? 'Submitting proposal…' : op ? 'Sending feedback…' : 'Loading review…'))
    try {
      const rec = await api(op ? 'POST' : 'GET', op ? url + '/' + op : url, payload)
      if (!dlg.open) return
      if (payload?.message) delete draft[payload.digest]
      if (composing) delete draft[id + ':' + composing.digest]
      if (op === 'revoke') prompt('Review revoked. The board is unchanged.')
      else draw(rec)
    } catch (err) {
      if (!dlg.open) return
      if (err.status === 409 && err.review) return draw(err.review)
      if (err.status === 400 && composing) {
        draw(composing)
        const field = body.querySelector('.writer-proposal')
        if (field) {
          field.prepend($('p', { role: 'alert', textContent: err.message }))
          field.querySelector('textarea').focus()
        }
        return
      }
      if (err.status === 410) return prompt('This review expired or sharing changed. Ask the owner for a new review.')
      if ([403, 404].includes(err.status)) return prompt('This review is unavailable, revoked or not shared with you.')
      prompt(op ? 'Could not confirm the result. Check the board and reopen the review before retrying.' :
        'Could not read this review. Check your connection or try the CLI.')
    } finally {
      busy = false
      if (pending && path && dlg.open) { pending = false; read(rid) }
    }
  }

  function changed(e) {
    if (!path) return
    const ev = JSON.parse(e.data)
    if (ev.type === 'meta' || (ev.type === 'doc' && ([path, support].includes(ev.data.path) || ev.data.deleted && origin === ev.data.path))) {
      if (busy) pending = true
      else read(rid)
    }
  }
  events.addEventListener('message', changed)
  dlg.addEventListener('canvi:dismiss', () => {
    clearTimeout(timer)
    watch?.abort()
    events.removeEventListener('message', changed)
  }, { once: true })
  if (initial != null) read(initial)
  else prompt('Enter the review ID for a proposed change to a note on this board.')
}
