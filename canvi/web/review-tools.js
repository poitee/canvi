import { $, api, fill } from './shell.js'

const button = (textContent, onclick) => $('button', { type: 'button', textContent, onclick })
const label = (text, el) => $('label', {}, text, el)
const description = textContent => $('p', { className: 'dim', textContent })
const activity = { ask: 'Question', changes: 'Changes requested', reply: 'Reply', reject: 'Rejected' }
const prose = textContent => $('p', { className: 'review-message', textContent })

export function setup(board, open, preset = {}) {
  const roles = role => Object.keys(board.grants || {}).filter(login => board.grants[login] === role && login !== preset.writer)
  const select = role => $('select', { ariaLabel: role, required: true },
    $('option', { value: '', textContent: 'Choose ' + role }), roles(role).map(textContent => $('option', { textContent })))
  const writer = select('writer'), reviewer = select('reviewer')
  const target = $('input', { required: true, placeholder: 'shapes/plan', value: preset.path || '' })
  const evidence = $('input', { placeholder: 'shapes/estimate', value: preset.evidence?.path || '' })
  const objective = $('textarea', { rows: 2, placeholder: 'What should the writer optimize for?', value: preset.id ? '' : preset.objective || '' })
  if (preset.expected) target.readOnly = true
  if (preset.id) {
    target.readOnly = evidence.readOnly = true
    reviewer.value = preset.reviewer
  }
  const options = $('datalist', { id: 'review-notes' })
  for (const el of [target, evidence]) el.setAttribute('list', options.id)
  const message = $('p', { role: 'status' })
  const submit = $('button', { className: 'go', textContent: 'Start review' })
  const form = $('form', { className: 'review-fields', onsubmit: async e => {
    e.preventDefault()
    const request = { kind: 'doc', path: target.value.trim(), evidence: evidence.value.trim(),
      writer: writer.value, reviewer: reviewer.value, objective: objective.value.trim() }
    submit.disabled = true
    try {
      const rec = await api('POST', '/a/' + board.id + '/reviews', { ...request, noteOnly: true, against: preset.id, expected: preset.expected, origin: preset.origin })
      open(rec.id)
    } catch (err) {
      message.textContent = err.status === 404 ? 'Check the target and supporting note paths.' :
        err.status === 403 ? 'Sharing changed. Reload the board and check roles.' : err.message
      submit.disabled = false
    }
  } }, label('Note to change', target), label('Supporting note (optional)', evidence), options,
    label('Writer', writer), label('Reviewer', reviewer), label('Objective', objective),
    description('Only these participants can read this review. They already have access to the board. The review expires in 30 minutes.'),
    message, submit)
  const panel = $('details', { open: !!preset.path && !preset.id }, $('summary', { textContent: preset.id ? 'Invite another writer' : 'Start a new review' }),
    roles('writer').length && roles('reviewer').length ? form :
      prose(preset.id ? 'No other writer is available. Changing sharing will cancel this review. Assign both writers before starting a new comparison.' :
        'Use Share to assign a writer and a reviewer first. Assign both writers now if you want a second opinion.'))
  async function suggest() {
    if (!panel.open || options.children.length) return
    try {
      const data = await api('GET', '/a/' + board.id + '/summary')
      fill(options, data.objects.filter(o => o.shape === 'note').map(o => $('option', { value: o.id, label: o.excerpt })))
    } catch { /* Paths can always be entered directly. */ }
  }
  panel.addEventListener('toggle', suggest)
  return panel
}

// Keep drafts in this dialog only, keyed to the exact proposal. Never copy
// a draft across reviews or carry an old draft onto a new writer revision.
export function compose(r, draft, send, card) {
  if (r.writer !== draft.login || r.applied || r.rejected || r.conflict || (r.digest && !r.changes)) return
  const revise = !!r.digest
  const base = revise ? r.after : r.before
  const key = r.id + ':' + r.digest
  const saved = draft[key] ??= { text: base.text || '', why: r.rationale || '' }
  const text = $('textarea', { rows: 3, ariaLabel: 'Proposed text', value: saved.text, oninput: update })
  const why = $('textarea', { rows: 2, ariaLabel: 'Reason for the change', value: saved.why,
    placeholder: 'Explain the tradeoff or what changed…', oninput: update })
  const preview = $('div', { className: 'writer-preview' })
  const status = $('p', { className: 'dim', role: 'status' })
  const submit = $('button', { type: 'submit', className: 'go', textContent: revise ? 'Submit revision' : 'Submit proposal' })
  const form = $('form', { className: 'writer-proposal', onsubmit: e => {
    e.preventDefault()
    update()
    if (submit.disabled) return
    const payload = { base: r.base, noteText: saved.text, rationale: saved.why.trim() }
    if (revise) payload.digest = r.digest
    send(revise ? 'revise' : 'propose', payload)
  } }, $('h3', { textContent: revise ? 'Revise your proposal' : 'Propose new wording' }),
    description('Only the note text changes. Your draft stays here until you submit it or close the review. Only the owner can apply it.'),
    $('div', { className: 'writer-grid' },
      $('div', { className: 'review-fields' }, label('Proposed text', text), label('Reason (optional)', why)), preview),
    $('div', { className: 'row' }, status, submit))
  const bytes = value => new TextEncoder().encode(value).length
  function update() {
    saved.text = text.value
    saved.why = why.value
    const error = !saved.text.trim() ? 'Enter the proposed wording.' :
      bytes(saved.why.trim()) > 2048 ? 'Shorten the reason to 2,048 bytes.' :
      bytes(JSON.stringify({ ...base, text: saved.text })) > 65536 ? 'Shorten the note to fit 64 KiB.' :
      saved.text === (base.text || '') && (!revise || saved.why.trim() === (r.rationale || '')) ?
        (revise ? 'Change the wording or reason.' : 'Change the wording to propose an edit.') : ''
    submit.disabled = !!error || form.inert
    status.textContent = error || 'Private to the three participants.'
    fill(preview, card('Preview', { ...base, text: saved.text }))
  }
  update()
  return form
}

export function discussion(r, owner, send, draft) {
  const writer = !owner && r.writer === draft.login
  const messages = (r.messages || []).map(m => $('article', {},
    description(activity[m.kind] + ' · ' + m.by + ' · proposal ' + m.version), prose(m.text)))
  const interactive = r.digest && !r.applied && !r.rejected && !r.conflict
  const box = $('textarea', { ariaLabel: 'Review feedback', rows: 3,
    placeholder: writer ? 'Explain the proposal or respond to feedback…' : 'What should the writer explain or change?',
    value: draft[r.digest] || '', oninput: e => { draft[r.digest] = e.target.value } })
  const hint = $('p', { role: 'status', className: 'dim' })
  function post(kind) {
    const message = box.value.trim()
    if (!message || new TextEncoder().encode(message).length > 2048) {
      hint.textContent = 'Enter a message up to 2048 bytes.'
      return box.focus()
    }
    if (kind === 'reject' && !confirm('Reject this proposal? The board will stay unchanged.')) return
    send(kind, { digest: r.digest, message })
  }
  return $('div', { className: 'review-feedback' },
    r.objective && $('div', {}, description('Objective'), prose(r.objective)),
    r.rationale && $('div', {}, description('Writer’s explanation'), prose(r.rationale)),
    r.history?.length ? $('details', {}, $('summary', { textContent: 'Earlier proposals · ' + r.history.length }),
      r.history.map((h, i) => $('article', {}, description('Proposal ' + (i + 1)), h.rationale && prose(h.rationale),
        $('pre', { textContent: JSON.stringify(h.after, null, 2) })))) : null,
    (interactive || messages.length > 0) && $('details', { open: messages.length > 0 },
      $('summary', { textContent: 'Feedback' + (messages.length ? ' · ' + messages.length : '') }),
      messages, interactive && $('div', {}, description('Private to the owner, writer and reviewer. Feedback does not apply an edit.'), box, hint,
        $('div', { className: 'row' }, writer ? button('Reply', () => post('reply')) : [
          button('Ask why', () => post('ask')), !r.changes && button('Request changes', () => post('changes')),
          owner && button('Reject', () => post('reject')) ]),
        writer && r.changes && description('A reply keeps the change request open. Submit a revision below to address it.'))))
}
