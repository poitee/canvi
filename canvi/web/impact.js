import { $, api, fill, nav } from './shell.js'
import { artifacts, objects, button, copyText, hint, field, row, choice } from './work.js'

export async function render({ body, folder }) {
  const sheet = artifacts(folder, 'sheet', 'Sheet')
  const source = objects(sheet.input, 'Source row', o => o.id.startsWith('rows/'))
  const column = choice('Column', [...'abcdefghijklmnopqrstuvwxyz'].map(c => [c, c.toUpperCase()]))
  const board = artifacts(folder, 'whiteboard', 'Whiteboard you own', true)
  const target = objects(board.input, 'Dependent note', o => o.shape === 'note')
  const mode = choice('Reference', [['live', 'Live reference'], ['snapshot', 'Frozen snapshot']])
  const link = button('Link cell to note', () => connect(), 'go')
  const preview = $('input', { ariaLabel: 'Try a new cell value', placeholder: 'Try a new cell value', maxLength: 512 })
  const feedback = $('p', { role: 'status' }), list = $('div')
  const more = button('More links', () => load(next))
  const message = $('p', { role: 'status' })
  let next = 0, seq = 0
  async function connect() {
    if (!target.input.value || !source.input.value) {
      feedback.textContent = 'Select a row and a note in the same project.'
      return
    }
    link.disabled = true
    try {
      await api('POST', '/a/' + board.input.value + '/inputs', {
        sheet: sheet.input.value, path: source.input.value, cell: column.value,
        target: target.input.value, snapshot: mode.value === 'snapshot',
      })
      feedback.textContent = 'Linked privately. The original snapshot stays fixed.'
      load()
    } catch {
      feedback.textContent = 'Check the sheet, populated cell, project and note. Both items must be active in the same folder.'
    } finally { link.disabled = false }
  }
  function entry(item) {
    const ref = item.sheetTitle + ' / ' + item.row.path + ' / ' + item.cell.toUpperCase()
    const sample = $('pre')
    const refresh = () => {
      const nextValue = preview.value || JSON.stringify(item.current) || '(cell removed)'
      sample.textContent = 'Recheck ' + item.target + ' against ' + ref + '.\n' +
        'Original cell · ' + JSON.stringify(item.value) + '\nTry · ' + nextValue +
        '\nNote excerpt · ' + item.note + '\nPropose an update or explain why none is needed.'
    }
    refresh()
    const unpin = button('Remove link', async () => {
      if (!confirm('Remove this private link? The note and row stay unchanged.')) return
      try {
        await api('DELETE', '/a/' + item.board + '/inputs', { id: item.id })
        load()
      } catch { message.textContent = 'Could not remove the link. Refresh to check access.' }
    })
    const el = $('article', { className: 'work-record' }, hint(ref + ' · revision ' + item.row.revision),
      $('a', { href: '/a/' + item.board, textContent: item.title + ' / ' + item.target, onclick: nav }),
      item.snapshot ? hint('Frozen snapshot · ' + JSON.stringify(item.value) + ' · excluded from live changes') :
        $('div', {}, hint(item.changed ? 'Source row changed. Check the current cell.' : 'Live reference'),
          $('details', {}, $('summary', { textContent: 'Preview a suggested update' }), sample,
            hint('Check before copying. The sheet and board may have different audiences.'),
            copyText('Copy request', () => sample.textContent)),
          (item.decisions || []).map(id => $('p', {}, $('a', { href: '/?work=decisions&artifact=' + item.board + '&review=' + id, onclick: nav, textContent: 'Review decision ' + id })))),
      unpin)
    el.refreshPreview = refresh
    return el
  }
  preview.oninput = () => { for (const el of list.children) el.refreshPreview() }
  async function load(offset = 0) {
    const mine = ++seq
    if (!offset) fill(list)
    more.hidden = true
    const q = new URLSearchParams({ offset })
    if (folder) q.set('folder', folder)
    if (sheet.input.value) q.set('sheet', sheet.input.value)
    if (source.input.value) {
      q.set('path', source.input.value)
      q.set('cell', column.value)
    }
    preview.hidden = !source.input.value
    try {
      const data = await api('GET', '/me/impact?' + q)
      if (mine !== seq) return
      list.append(...data.items.map(entry))
      next = offset + data.items.length
      message.textContent = next ? '' : 'No visible references for this selection.'
      more.hidden = !data.more
    } catch { if (mine === seq) message.textContent = 'Could not load your links. Refresh to try again.' }
  }
  for (const el of [sheet.input, source.input, column]) el.addEventListener('change', () => { preview.value = ''; load() })
  fill(body, $('h2', { textContent: 'Impact preview' }),
    hint('See which board notes depend on a sheet cell. Try a value here without editing the sheet or publishing a change. Formulas appear as stored.'),
    $('div', { className: 'review-fields' }, sheet.el, source.el, field('Column', column), preview),
    $('details', {}, $('summary', { textContent: 'Add a private reference' }),
      $('div', { className: 'review-fields' }, board.el, target.el, field('Reference', mode), row(link), feedback)),
    message, list, more)
  await load()
}
