import { $, fill, api, ago } from './shell.js'
import { button, row, field, hint } from './work.js'

export async function refresh(board, body) {
  const url = '/a/' + board.id + '/refresh'
  const input = $('input', { type: 'file', accept: 'application/json,.json', ariaLabel: 'Snapshot file' })
  const example = { source: 'Release checklist', observedAt: new Date().toISOString(), items: [board.type === 'sheet' ?
    { path: 'rows/release', values: { b: 'Ready' } } : { path: 'shapes/rollout', values: { text: 'Ready' } }] }
  const raw = $('textarea', { rows: 6, ariaLabel: 'Snapshot JSON', placeholder: JSON.stringify(example, null, 2) })
  const log = $('details', {}, $('summary', { textContent: 'Recent source observations' }))
  const status = $('p', { role: 'status' })
  const view = $('div')
  const submit = button('Preview snapshot', () => check(), 'go')
  let turn = 0
  const reset = () => { turn++; fill(view); fill(status); submit.disabled = false }
  raw.oninput = reset
  input.onchange = async () => {
    reset()
    const f = input.files[0], mine = turn
    raw.value = ''
    if (!f) return
    if (f.size >= 256 * 1024) return fill(status, 'Use a file under 256 KiB.')
    try {
      const text = await f.text()
      if (mine === turn) raw.value = text
    } catch { fill(status, 'Could not read this file.') }
  }
  async function history() {
    try {
      const records = await api('GET', url)
      fill(log, $('summary', { textContent: 'Saved observations' }),
        records.length ? records.map(rec => hint(rec.target.path + ' · ' + rec.source + ' · ' + new Date(rec.observedAt).toLocaleString() + (rec.kept ? ' · kept current' : ''))) :
          hint('No recorded observations.'))
    } catch { fill(status, 'Could not check previous imports.') }
  }
  function change(x) {
    const manual = ['manual edit', 'different source'].includes(x.state)
    const value = (title, data) => $('div', {}, $('strong', { textContent: title }), $('pre', { textContent: JSON.stringify(data, null, 2) }))
    return $('details', {}, $('summary', { textContent: x.path + ' · ' + x.state }),
      x.previous && hint('Last observation · ' + x.previous.source + ' · ' + new Date(x.previous.observedAt).toLocaleString()),
      $('div', { className: 'review-cards' }, value('Current', x.before), value('Incoming', x.after)),
      manual && hint('Keep the current edit and resume from a newer snapshot. This import will not replace it.'),
      x.digest && button(manual ? 'Keep current and reset baseline' : x.state === 'update' ? 'Apply this update' : 'Confirm current value',
        () => check(x.digest, manual ? 'keep' : 'apply')))
  }
  async function check(approve, action) {
    const mine = ++turn
    submit.disabled = true
    fill(view)
    fill(status, 'Checking snapshot…')
    try {
      if (new TextEncoder().encode(raw.value).length >= 256 * 1024) throw new Error('Use a file under 256 KiB.')
      const snapshot = JSON.parse(raw.value)
      const rows = await api('POST', url, { snapshot, approve, action })
      if (mine !== turn || !view.isConnected) return
      const time = new Date(snapshot.observedAt)
      fill(status, (approve ? 'Recorded. ' : '') + snapshot.source + ' · ' + time.toLocaleString() + ' · ' + ago(time))
      fill(view, rows.map(change))
      if (approve) history()
    } catch (e) {
      if (mine === turn) fill(status, e.status === 409 ? 'The target or snapshot changed. Preview it again.' :
        e instanceof SyntaxError ? 'Enter valid snapshot JSON.' : e.message)
    } finally { if (turn === mine) submit.disabled = false }
  }
  fill(body, hint('Use a local snapshot from an authorized source. Preview sends it to this Canvi server. Each update requires a separate decision.'),
    log, $('div', { className: 'review-fields' }, field('Read a local file', input), field('Or paste snapshot JSON', raw)),
    row(submit), status, view)
  await history()
}
