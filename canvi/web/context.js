import { $, fill, api } from './shell.js'
import { button, field, hint, row } from './work.js'

const labels = {
  goals: 'Goals', constraints: 'Constraints', preferences: 'Preferences',
  decisions: 'Accepted decisions and Notion links', rejected: 'Rejected approaches',
  questions: 'Open questions', sources: 'Source artifact IDs, separated by spaces',
}
const split = str => [...new Set(str.trim().split(/[\s,]+/).filter(Boolean))]

export async function render({ body, folder }) {
  if (!folder) return fill(body, $('h2', { textContent: 'Context & limits' }),
    hint('Choose a project above to curate its private handoff and control agent delivery.'))
  const query = '?' + new URLSearchParams({ folder })
  const path = '/me/context' + query
  let profile = await api('GET', path), turn = 0
  const inputs = {}, checks = {}
  const fields = Object.entries(labels).map(([key, label]) => {
    const area = inputs[key] = $('textarea', { rows: 2, ariaLabel: label })
    checks[key] = $('input', { type: 'checkbox', ariaLabel: 'Include ' + key, onchange: reset })
    return $('div', {}, field(label, area), $('label', { className: 'check' }, checks[key], 'Include in handoff'))
  })
  const budget = $('input', { type: 'number', min: 0, max: 1048576, step: 1, required: true })
  const hosts = $('input', { placeholder: 'Machine names, separated by spaces' })
  const paused = $('input', { type: 'checkbox' })
  const status = $('p', { role: 'status' }), packet = $('div', { role: 'status' })
  const save = $('button', { className: 'go', textContent: 'Save privately' })
  const preview = button('Preview handoff', () => build())
  const forget = button('Forget context', () => {
    if (!confirm('Forget saved notes and sources? Saved delivery limits stay in place.')) return
    write({ version: profile.version, budget: profile.budget, paused: profile.paused, hosts: profile.hosts })
  })
  const form = $('form', { className: 'review-fields', onsubmit: e => {
    e.preventDefault()
    const data = { version: profile.version, budget: budget.valueAsNumber, hosts: split(hosts.value), paused: paused.checked }
    for (const [key, input] of Object.entries(inputs)) data[key] = key === 'sources' ? split(input.value) : input.value.trim()
    write(data)
  } }, fields, $('details', { open: true }, $('summary', { textContent: 'Delivery limits' }),
    hint('Applies to your requests from this folder. Empty machine list allows any eligible node. Pause to block machine delivery. Manual copies always stay under your control.'),
    $('div', { className: 'review-fields' },
      field('Maximum conversation input in bytes', budget), hint('0 uses the usual conversation limit. Selections and handoffs are capped at 64 KiB. Counts input JSON before the node adds its instructions.'),
      field('Allowed machines', hosts), $('label', { className: 'check' }, paused, 'Pause agent delivery'))),
    row(save, forget, preview), status, packet)
  form.addEventListener('input', e => {
    if (!Object.values(checks).includes(e.target)) {
      reset()
      preview.disabled = true
      status.textContent = 'Save edits before previewing the handoff.'
    }
  })
  function reset() { ++turn; fill(packet) }
  function show() {
    for (const [key, input] of Object.entries(inputs)) input.value = key === 'sources' ? (profile.sources || []).join(' ') : profile[key] || ''
    hosts.value = (profile.hosts || []).join(' ')
    budget.value = profile.budget
    paused.checked = profile.paused
    preview.disabled = false
    reset()
  }
  async function write(payload) {
    for (const el of form.elements) el.disabled = true
    try {
      profile = await api('PUT', path, payload)
      show()
      status.textContent = 'Saved privately.'
    } catch (e) {
      status.textContent = e.message
    } finally {
      for (const el of form.elements) el.disabled = false
    }
  }
  async function build(previous) {
    const mine = ++turn
    const q = new URLSearchParams({ folder })
    for (const [key, check] of Object.entries(checks)) if (check.checked) q.append('include', key)
    if (!q.has('include')) return fill(packet, 'Choose at least one field to include.')
    const started = performance.now()
    try {
      const r = await api('GET', '/me/handoff?' + q)
      if (turn !== mine || !body.isConnected) return
      const raw = JSON.stringify(r), bytes = new TextEncoder().encode(raw).length
      const size = bytes + ' bytes · ' + Math.round(performance.now() - started) + ' ms · ' + r.omitted + ' empty or unavailable'
      const pre = $('pre', { textContent: raw, tabIndex: 0 })
      fill(packet, hint(size), previous && previous !== raw && hint('The handoff changed. Inspect it before copying.'), pre,
        button('Copy reviewed handoff', () => build(raw)))
      if (previous === raw) {
        try {
          await navigator.clipboard.writeText(raw)
          status.textContent = 'Copied to clipboard.'
        } catch { pre.focus(); status.textContent = 'Select and copy the preview.' }
      }
    } catch (e) { if (mine === turn) fill(packet, e.message) }
  }
  show()
  fill(body, $('h2', { textContent: 'Context & limits' }), hint('Private to you. Select what a new session should see. No context is sent automatically.'), form)
}
