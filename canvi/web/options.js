import { $, api, fill } from './shell.js'

const button = (textContent, onclick) => $('button', { type: 'button', textContent, onclick })
const hint = textContent => $('p', { className: 'dim', textContent })

// This is a local experiment. The original recommendation and evidence
// stay visible, and no value is saved or sent when the controls move.
export function scenario(r) {
  const source = r.evidence || { path: r.path, before: r.before, base: r.base }
  const match = source.before?.text?.match(/^(\d{1,3})\s*(?:min(?:utes?)?\b)/i)
  const field = (name, value, type = 'number') => $('input', {
    type, min: 0, max: 999, step: 1, required: true, ariaLabel: name, value, oninput: calculate,
  })
  const budget = field('Window', 30), full = field('Full rollout', 20), pilot = field('Pilot', 10)
  const rollback = field('Rollback', match ? +match[1] : 8)
  const slider = field('Try rollback time', rollback.value, 'range')
  const result = $('div', { role: 'status', className: 'what-if-result' })
  const inputs = [budget, full, pilot, rollback]
  function calculate(e) {
    if (e?.target === slider) rollback.value = slider.value
    if (inputs.some(input => !input.validity.valid)) return fill(result, 'Use whole minutes from 0 to 999.')
    const [limit, a, b, reserve] = inputs.map(input => input.valueAsNumber)
    slider.max = Math.min(999, Math.max(30, limit + 5, reserve))
    slider.value = reserve
    const fits = [a + reserve <= limit, b + reserve <= limit]
    fill(result, $('strong', { textContent: fits.every(Boolean) ? 'Both fit' : fits[0] ? 'Only the full rollout fits' : fits[1] ? 'Only the pilot fits' : 'Neither fits' }),
      [a, b].map((work, i) => $('div', {},
        $('p', { textContent: (i ? 'Pilot' : 'Full rollout') + ' · ' + work + ' + ' + reserve + ' = ' + (work + reserve) + ' min' }),
        $('meter', { min: 0, max: Math.max(1, limit, a + reserve, b + reserve), value: work + reserve, ariaLabel: (i ? 'Pilot' : 'Full rollout') + ' minutes' }),
        hint(work <= limit ? 'Fits with up to ' + (limit - work) + ' min of rollback.' : 'Over budget before rollback.'))))
  }
  calculate()
  return $('details', { className: 'scenario' }, $('summary', { textContent: 'What if the timing changes?' }),
    hint('Local example in whole minutes. Work plus rollback must fit the window. The board stays unchanged.'),
    $('p', { textContent: 'Starting point · ' + source.path + ' · revision ' + source.base }),
    hint(match ? 'Rollback starts with the first duration in the note. Check it before relying on the result.' :
      'Example values. Replace them with your own estimates.'),
    $('div', { className: 'what-if-inputs' }, inputs.map(input => $('label', {}, input.ariaLabel, input))),
    slider, result)
}

export function comparison(board, r, read, card, differences) {
  const other = $('input', { ariaLabel: 'Alternative review ID', placeholder: 'Other review ID', required: true })
  const output = $('div', { className: 'choices', role: 'status' })
  const url = '/a/' + board.id + '/reviews/'
  let turn = 0
  const form = $('form', { className: 'row', onsubmit: async e => {
    e.preventDefault()
    const id = other.value.trim()
    if (!/^[a-z2-9]{12}$/.test(id)) return fill(output, 'Enter the other 12-character review ID.')
    const current = ++turn
    fill(output, 'Checking both proposals…')
    try {
      const pair = await api('GET', url + r.id + '/compare/' + id)
      if (!output.isConnected || current !== turn) return
      if (pair[0].digest !== r.digest) return fill(output, 'The first proposal changed. Refresh the review.')
      if (!pair.every(x => x.after?.kind === 'note' && typeof (x.after.text ?? '') === 'string')) {
        return fill(output, 'Use the CLI to compare these proposals.')
      }
      const neither = button('Choose neither', async () => {
        if (!confirm('Reject both displayed proposals? The board will stay unchanged.')) return
        neither.disabled = true
        const results = await Promise.allSettled(pair.map(x => api('POST', url + x.id + '/reject',
          { message: 'Neither alternative selected.', digest: x.digest })))
        if (results.every(x => x.status === 'fulfilled')) return read(r.id)
        fill(output, results.map((x, i) => $('p', { textContent: pair[i].id + (x.status === 'fulfilled' ? ' rejected.' : ' could not be confirmed. Refresh before retrying.') })))
      })
      fill(output, hint('Both start from revision ' + r.base + ' and the same supporting evidence. Applying one makes the other stale.'),
        $('div', { className: 'review-cards' }, pair.map((x, i) => {
          const option = card(i ? 'Option B' : 'Option A', x.after)
          const diff = differences(r.before, x.after)
          option.append(hint(x.objective || 'No objective supplied'), $('p', { textContent: x.rationale || 'No tradeoffs supplied.' }),
            $('details', {}, $('summary', { textContent: 'Changes and author' }), hint(x.writer), diff || 'No differences.'),
            button('Inspect ' + (i ? 'B' : 'A'), () => read(x.id)))
          return option
        })), neither, hint('Inspect an option to approve its exact changes. No edits are combined.'))
    } catch {
      if (current === turn) fill(output, 'Choose two pending proposals from different writers for the same note, revision and evidence.')
    }
  } }, other, $('button', { textContent: 'Compare' }))
  const suggestions = $('div', { className: 'review-alternatives' })
  const panel = $('details', { className: 'comparison' },
    $('summary', { textContent: 'Compare another proposal' }), suggestions, form, output)
  panel.addEventListener('toggle', async () => {
    if (!panel.open || suggestions.children.length) return
    try {
      const q = new URLSearchParams({ artifact: board.id, reviews: 1, attention: 1 })
      const list = await api('GET', '/me/inbox?' + q)
      if (!panel.isConnected || !panel.open) return
      const candidates = list.items.filter(x => x.review && x.writer !== r.writer &&
        x.path === r.path && ['proposed', 'answered'].includes(x.state))
      fill(suggestions, candidates.map(x => {
        const use = button([x.writer, x.objective || x.review].join(' · '), () => {
          other.value = x.review
          form.requestSubmit()
        })
        use.dataset.review = x.review
        return use
      }))
    } catch { /* The owner can always enter an ID directly. */ }
  })
  return panel
}
