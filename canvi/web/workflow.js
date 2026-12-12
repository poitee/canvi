import { $, api, fill } from './shell.js'
import { button, choice, copyText, field, hint, row } from './work.js'

const kinds = ['question', 'research', 'challenge', 'compare', 'approval', 'implement', 'review', 'handoff']
const sample = [
  ['question', 'What would make the pilot safe?', []],
  ['research', 'Find the quickest safe approach', [0]],
  ['challenge', 'Make the strongest case for waiting', [0]],
  ['compare', 'Compare the tradeoffs and evidence', [1, 2]],
  ['approval', 'Decide whether to proceed', [3]],
  ['implement', 'Prepare a reversible change', [4]],
  ['review', 'Verify the result independently', [5]],
].map(([kind, title, needs]) => ({ kind, title, needs }))

function editor(steps, save, cancel) {
  const rows = $('div', { className: 'step-list' })
  function add(step = { kind: 'research', needs: [] }) {
    const kind = choice('Step type', kinds.map(x => [x, x]), step.kind)
    const title = $('input', { value: step.title || '', required: true, maxLength: 320, placeholder: 'What should happen?' })
    const deps = $('input', { value: (step.needs || []).map(n => n + 1).join(', '), placeholder: 'e.g. 1, 2' })
    const budget = $('input', { type: 'number', min: 0, max: 65536, value: step.budget || 0, required: true })
    const index = rows.children.length + 1
    const el = $('fieldset', { className: 'step-form' }, $('legend', { textContent: 'Step ' + index }),
      field('Type', kind), field('Task', title), field('Needs', deps), field('Byte limit', budget))
    el.read = () => ({ kind: kind.value, title: title.value.trim(), budget: budget.valueAsNumber,
      needs: deps.value.trim() ? deps.value.trim().split(/[ ,]+/).map(v => /^\d+$/.test(v) ? Number(v) - 1 : -1) : [] })
    rows.append(el)
  }
  steps.forEach(add)
  return $('form', { onsubmit: e => { e.preventDefault(); save([...rows.children].map(el => el.read())) } },
    hint('Use the numbers of earlier steps for dependencies. Zero uses your project limit. Implementation requires an approval step.'),
    rows, row(button('Add step', () => { if (rows.children.length < 24) add() }),
      button('Remove last', () => { if (rows.children.length > 1) rows.lastChild.remove() }),
      $('button', { textContent: 'Save plan', className: 'go' }), button('Cancel', cancel)))
}

function diagram(steps, results, selected, choose) {
  const graph = $('div', { className: 'workflow-graph', ariaLabel: 'Workflow dependencies' })
  const levels = [], lanes = [], nodes = []
  steps.forEach((step, i) => {
    const deps = step.needs || []
    const level = levels[i] = 1 + Math.max(-1, ...deps.map(n => levels[n]))
    if (!lanes[level]) {
      lanes[level] = $('div', { className: 'workflow-lane' })
      graph.append(lanes[level])
    }
    const status = results[i].state || (deps.every(n => results[n].state === 'complete') ? 'ready' : 'waiting')
    const node = nodes[i] = $('button', { type: 'button', className: 'workflow-step ' + status,
      ariaPressed: String(selected === i), onclick: () => choose(i) },
      $('span', { textContent: (i + 1) + ' · ' + step.kind + ' · ' + status }),
      $('strong', { textContent: step.title }), deps.length ?
        $('small', { textContent: 'Needs ' + deps.map(n => n + 1).join(', ') }) : null)
    lanes[level].append(node)
  })
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  graph.prepend(svg)
  const draw = () => {
    const base = graph.getBoundingClientRect()
    const boxes = nodes.map(el => el.getBoundingClientRect())
    const edges = []
    steps.forEach((step, i) => {
      for (const from of step.needs || []) {
        const a = boxes[from], b = boxes[i]
        const x = a.left + a.width / 2 - base.left, y = a.bottom - base.top
        const u = b.left + b.width / 2 - base.left, v = b.top - base.top
        const mid = (y + v) / 2, line = document.createElementNS(ns, 'path')
        line.setAttribute('d', 'M' + x + ' ' + y + ' C' + x + ' ' + mid + ' ' + u + ' ' + mid + ' ' + u + ' ' + v)
        if (i === selected || from === selected) line.setAttribute('class', 'active')
        edges.push(line)
      }
    })
    svg.replaceChildren(...edges)
  }
  const watch = new ResizeObserver(() => {
    if (graph.isConnected) draw()
    else watch.disconnect()
  })
  watch.observe(graph)
  return $('div', { className: 'workflow-scroll' }, graph)
}

export async function render({ body, folder }) {
  if (!folder) return fill(body, $('h2', { textContent: 'Workflow' }), hint('Select a project above to plan a supervised workflow.'))
  const path = '/me/workflow?folder=' + encodeURIComponent(folder)
  let plan = await api('GET', path), selected = 0, busy = false
  const message = $('p', { role: 'status' })
  const drafts = new Map()
  async function change(action, fields = {}) {
    if (busy) return
    busy = true
    message.textContent = 'Saving…'
    try {
      plan = await api('POST', path, { version: plan.version, action, ...fields })
      if (action === 'plan' || action === 'forget') { selected = 0; drafts.clear() }
      if (fields.step != null) drafts.delete(fields.step)
      show()
      message.textContent = action === 'saveRecipe' ? 'Recipe saved without titles, inputs, results or approvals.' : 'Saved privately.'
    } catch (e) {
      message.textContent = e.status === 409 ? 'This plan changed. Refresh before continuing.' : e.message
      message.scrollIntoView({ block: 'nearest' })
    } finally { busy = false }
  }
  function edit(steps) {
    fill(body, $('h2', { textContent: 'Plan workflow' }), editor(steps, data => {
      if (!plan.steps?.length || confirm('Replace the current plan and clear its results and approvals?')) change('plan', { steps: data })
    }, show), message)
  }
  function stepPanel(i) {
    const step = plan.steps[i], current = plan.results[i], needs = step.needs || []
    const waiting = needs.filter(n => plan.results[n].state !== 'complete')
    const box = $('textarea', { rows: 4, ariaLabel: 'Result or reason', placeholder: 'Record the result, evidence or reason…',
      value: drafts.get(i) ?? current.result ?? '', oninput: e => drafts.set(i, e.target.value) })
    const action = (label, op) => button(label, () => change(op, { step: i, result: box.value.trim() }))
    const done = ['complete', 'declined'].includes(current.state)
    const active = current.state === 'active'
    const gate = step.kind === 'approval'
    return $('div', { className: 'step-panel' },
      hint('Step ' + (i + 1) + ' · ' + step.kind + (step.budget ? ' · limit ' + step.budget + ' bytes' : '')),
      $('h3', { textContent: step.title }),
      needs.map(n => $('details', {}, $('summary', { textContent: 'Input ' + (n + 1) + ' · ' + plan.steps[n].title }),
        $('p', { className: 'review-message', textContent: plan.results[n].result || 'Awaiting input' }))),
      waiting.length ? hint('Waiting on steps ' + waiting.map(n => n + 1).join(', ')) : [
        current.bytes && hint(current.bytes + ' input bytes · ' + (current.seconds || 0) + ' s in completed work intervals'),
        done ? $('p', { className: 'review-message', textContent: current.result }) :
          gate ? $('div', {}, hint('Records your decision for this plan only. No other action is authorized.'), box,
            row(action('Approve step', 'approve'), action('Decline', 'decline'))) :
            active ? $('div', {}, $('pre', { textContent: plan.packets[i] }), copyText('Copy for T3', plan.packets[i]), box,
              row(action('Record result', 'complete'), action('Pause', 'pause'))) :
              $('div', {}, current.result && hint(current.result), action(current.state === 'paused' ? 'Resume' : 'Start step', 'start'))])
  }
  function show(focus = false) {
    const steps = plan.steps || []
    const panel = steps.length ? stepPanel(selected) : null
    fill(body, $('h2', { textContent: 'Workflow' }),
      hint('Private to you. Copy a handoff into T3 when you are ready. These controls record progress without launching agents.'),
      row(button(steps.length ? 'Edit plan' : 'Create plan', () => edit(steps.length ? steps : sample)),
        steps.length > 0 && button('Save as recipe', () => change('saveRecipe')),
        !!plan.recipe && button('Use recipe', () => edit(plan.recipe)),
        !!steps.length && button('Forget workflow', () => { if (confirm('Forget this plan, results and recipe?')) change('forget') })),
      message, steps.length > 0 && $('div', { className: 'workflow-layout' },
        diagram(steps, plan.results, selected, i => { selected = i; show(true) }), panel))
    if (panel) {
      const current = body.querySelector('[aria-pressed=true]')
      if (focus) current?.focus({ preventScroll: true })
      current?.scrollIntoView({ block: 'nearest' })
    }
  }
  show()
}
