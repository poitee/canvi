import { $, fill, api, nav, go } from './shell.js'
import { button, copyText, field, row, choice, hint } from './work.js'

const link = (id, review) => '/?work=decisions&artifact=' + id + '&review=' + review
const classifications = [['unverified', 'Unverified'], ['opinion', 'Opinion'], ['supported', 'Supported by note']]
const opinions = [['', 'Skip'], ['changed', 'Changed my choice'], ['confirmed', 'Confirmed my choice'], ['unsure', 'Hard to tell']]
const text = textContent => $('p', { className: 'review-message', textContent })

function edit(id, d, saved, review) {
  const panel = $('details', {}, $('summary', { textContent: review ? 'Save a private decision' : 'Correct or forget' }))
  const input = (key, value = '') => $('textarea', { value: d[key] ?? value, rows: 2, required: ['choice', 'why'].includes(key) })
  const second = choice('Second opinion', opinions, d.opinion)
  const minutes = $('input', { type: 'number', ariaLabel: 'Extra minutes', value: d.extraMinutes ?? '', min: 0, max: 1440, step: 1 })
  const selected = input('choice', review?.after.text), why = input('why'), alternative = input('alternative'), revisit = input('revisit')
  const classification = choice('Claim type', classifications.slice(0, d.source || review?.evidence ? 3 : 2), d.claim)
  const message = $('div', { role: 'status' })
  const submit = $('button', { textContent: review ? 'Save decision' : 'Save correction', className: 'go' })
  const remove = button('Forget decision', () => {
    if (confirm('Remove this private record and its excerpts? The board and review stay unchanged.')) write(true)
  })
  async function write(drop) {
    const payload = { choice: selected.value, why: why.value, alternative: alternative.value, revisit: revisit.value,
      opinion: second.value, extraMinutes: second.value && minutes.value !== '' ? minutes.valueAsNumber : undefined,
      claim: classification.value, version: d.version || 0, digest: review?.digest }
    submit.disabled = remove.disabled = true
    try {
      await api(drop ? 'DELETE' : 'PUT', '/a/' + id + '/decisions/' + d.review, drop ? { version: d.version } : payload)
      saved(panel, drop)
    } catch (err) {
      message.textContent = err.status === 409 ? 'This decision already exists or changed. Check Workspace → Decisions.' : err.message
      submit.disabled = remove.disabled = false
    }
  }
  panel.append(hint('Owner only. Keeps note excerpts, proposal versions and the evidence excerpt until you forget this record or delete the board. Record official decisions in Notion separately.'),
    $('form', { className: 'review-fields', onsubmit: e => { e.preventDefault(); write(false) } },
      field('Chosen option', selected), field('Why this option?', why), field('Rejected alternative', alternative),
      field('Revisit when…', revisit), field('Claim type', classification),
      $('details', {}, $('summary', { textContent: 'Did a second opinion help? (optional)' }),
        hint('Only your recorded answers count. Leave the time blank if unknown.'),
        field('Second opinion', second), field('Extra minutes', minutes)),
      message, row(submit, !review && remove)))
  return panel
}

export function saveDecision(id, review) {
  return edit(id, { review: review.id }, panel => panel.replaceWith(
    $('a', { href: link(id, review.id), textContent: 'Open saved decision', onclick: nav })), review)
}

function record(entry, refresh) {
  const { decision: d, artifact: id } = entry
  const header = row($('a', { href: '/a/' + id, onclick: nav, textContent: entry.title }),
    hint(new Date(entry.time).toLocaleString()))
  if (!d) return $('article', { className: 'work-record' }, header, text(entry.event + ' · ' + entry.by))
  const evidence = d.source ? d.source.path + ' · revision ' + d.source.revision + ' · ' + d.fact : 'No supporting note recorded.'
  const challenge = ['Challenge this decision. What single observation would change it?', d.choice, d.why, evidence, entry.status].filter(Boolean).join('\n')
  const verdict = entry.status && d.claim === 'supported' ? 'Recheck support' : classifications.find(([key]) => key === d.claim)?.[1]
  return $('article', { className: 'work-record' }, header,
    hint(d.target.path + ' · applied revision ' + d.target.revision + ' · review ' + d.review),
    entry.status && $('strong', { className: 'warning', textContent: entry.status + ' · revisit this decision' }),
    $('h3', { textContent: d.choice }), text(d.why),
    d.opinion && hint('Second opinion · ' + opinions.find(([key]) => key === d.opinion)?.[1] +
      (d.extraMinutes != null ? ' · ' + d.extraMinutes + ' extra min' : '')),
    d.alternative && text('Passed over · ' + d.alternative), d.revisit && text('Revisit when ' + d.revisit),
    $('details', {}, $('summary', { textContent: 'Evidence · ' + verdict }), text(evidence),
      hint('Recorded at the time. An unchanged source does not establish that the claim is true.'),
      hint('Original'), text(d.original), d.drafts.map((s, i) => $('div', {}, hint('Proposal ' + (i + 1)), text(s))),
      $('pre', { textContent: challenge }), copyText('Copy challenge for a second opinion', challenge)),
    edit(id, d, refresh))
}

export async function render({ body, name, folder, q }) {
  const replay = name === 'replay'
  const list = $('div'), totals = hint('')
  const filter = choice('Show decisions', [['', 'All decisions'], ['1', 'Revisit now']])
  const more = button('Show more', () => load(next))
  const status = $('p', { role: 'status' })
  let next = 0, turn = 0
  async function load(offset = 0) {
    const mine = ++turn
    const params = new URLSearchParams({ offset })
    if (folder) params.set('folder', folder)
    if (q.get('review')) params.set('review', q.get('review'))
    if (q.get('artifact')) params.set('artifact', q.get('artifact'))
    if (filter.value) params.set('attention', '1')
    if (replay) params.set('replay', '1')
    more.hidden = true
    status.textContent = 'Checking…'
    if (!offset) {
      fill(list)
      fill(totals)
    }
    try {
      const result = await api('GET', '/me/journal?' + params)
      if (mine !== turn || !body.isConnected) return
      const o = result.opinions
      if (o) {
        const n = o.changed + o.confirmed + o.unsure
        totals.textContent = 'Recorded second opinions · ' + o.changed + ' of ' + n + ' changed your choice · ' +
          o.confirmed + ' confirmed it · ' + o.unsure + ' uncertain' +
          (o.timed ? ' · ' + o.minutes + ' extra min across ' + o.timed + (o.timed === 1 ? ' timed comparison' : ' timed comparisons') : '')
      } else fill(totals)
      list.append(...result.items.map(e => record(e, () => load())))
      next = offset + result.items.length
      status.textContent = next ? '' : filter.value ? 'No recorded decisions need review.' :
        'No entries here. Save a private decision after approving a note.'
      more.hidden = !result.more
    } catch {
      if (mine === turn) status.textContent = 'Could not read your history. Refresh to retry.'
    }
  }
  filter.onchange = () => load()
  fill(body, $('h2', { textContent: replay ? 'Project replay' : 'Private decisions' }),
    hint(replay ? 'Newest first. Recorded publications, shared object revisions and saved decisions on boards you own. Past values appear only in saved excerpts. Gaps are possible.' :
      'Only you can see these records. Revisit decisions when the named note or its evidence changes.'),
    row(!replay && filter, q.get('artifact') && button('All decisions', () => go('/?work=decisions'))), status, totals, list, more)
  await load()
}
