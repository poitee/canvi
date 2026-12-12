import { $, api, fill, go, nav } from './shell.js'
import { button, field, hint, row } from './work.js'

export function experiment(a, dlg, body) {
  const path = '/a/' + a.id + '/experiment'
  const title = $('input', { value: a.title + ' · Experiment', ariaLabel: 'Experiment title' })
  const message = $('p', { role: 'status' }), changes = $('div')
  const create = button('Create private copy', async () => {
    create.disabled = true
    try {
      const next = await api('POST', path, { action: 'create', title: title.value })
      if (!dlg.open) return
      dlg.close()
      go('/a/' + next.id)
    } catch (e) {
      message.textContent = e.message
      create.disabled = false
    }
  }, 'go')
  const form = $('div', { className: 'review-fields' }, hint('Copy the latest saved files and shared objects. The original stays unchanged. Sharing, private data, comments and agent routes are excluded.'),
    field('Experiment title', title), create)
  const value = (name, x) => $('div', {}, $('strong', { textContent: name }),
    $('pre', { textContent: x === undefined ? 'Absent' : typeof x === 'string' ? x : JSON.stringify(x, null, 2) }))
  function entry(x) {
    const undo = x.action === 'restore'
    const result = $('p', { role: 'status' })
    const accept = button(undo ? 'Restore original' : 'Apply to original', async () => {
      if (!confirm((undo ? 'Restore ' : 'Apply ') + x.key + ' on the original? Everyone with access to the original can see the result.')) return
      accept.disabled = true
      try {
        await api('POST', path, { key: x.key, action: x.action, approve: x.digest })
        if (dlg.open) await load(0, undo ? 'Original restored.' : 'Applied one change. You can restore it while the source is unchanged.')
      } catch (e) {
        result.textContent = e.status === 409 ? 'The selection changed. Refresh before applying.' : e.message
      }
    })
    return $('details', {}, $('summary', { textContent: x.key + (x.blocked ? ' · blocked' : undo ? ' · applied' : '') }),
      x.blocked && hint(x.blocked),
      (Object.hasOwn(x, 'current') || Object.hasOwn(x, 'proposed') || Object.hasOwn(x, 'base')) &&
        $('div', { className: 'review-cards' }, value('Current on original', x.current), value(undo ? 'Restore to' : 'Experiment', undo ? x.base : x.proposed)),
      !x.blocked && accept, result)
  }
  async function load(offset = 0, status = '') {
    try {
      const data = await api('GET', path + '?offset=' + offset)
      if (!dlg.open) return
      message.textContent = status
      fill(changes, $('a', { href: '/a/' + data.origin, textContent: data.title + ' · copied from v' + data.head,
        onclick: e => { dlg.close(); nav(e) } }),
      hint('Select a single change. New or deleted files, deleted objects and large or binary values stay in the copy.'),
      data.changes.length ? data.changes.map(entry) : hint('No differences in saved content. Edit the experiment, then reopen this view.'),
      row(offset > 0 && button('Previous', () => load(offset - 8)), button('Refresh', () => load()), data.more && button('Next', () => load(offset + 8))))
      fill(body, message, changes, $('details', {}, $('summary', { textContent: 'Create another copy' }), form))
    } catch (err) {
      if (err.status === 404) fill(body, form, hint('To compare a copy, keep both items active in the same folder and open Experiments on the copy.'), message)
      else message.textContent = err.message
    }
  }
  fill(body, message)
  load()
}
