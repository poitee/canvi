import { $, api, fill, main, toggle, go } from './shell.js'

// Private tools are always opened explicitly. Load just the selected tool.
const tools = {
  decisions: ['Decisions', () => import('./journal.js')],
  workflow: ['Workflow', () => import('./workflow.js')],
  context: ['Context & limits', () => import('./context.js')],
  impact: ['Impact preview', () => import('./impact.js')],
  replay: ['Replay', () => import('./journal.js')],
}

export function button(textContent, onclick, className = '') {
  return $('button', { type: 'button', textContent, onclick, className })
}
export const hint = textContent => $('p', { className: 'dim', textContent })
export const field = (text, input) => $('label', {}, text, input)
export const row = (...children) => $('div', { className: 'row work-controls' }, children)
export const option = (value, textContent) => $('option', { value, textContent })
export function choice(name, pairs, value) {
  const el = $('select', { ariaLabel: name }, pairs.map(pair => option(...pair)))
  if (value != null) el.value = value
  return el
}

export { copyText } from './shell.js'

export async function work(folders) {
  const q = new URLSearchParams(location.search)
  const name = Object.hasOwn(tools, q.get('work')) ? q.get('work') : 'decisions'
  const page = $('main', { className: 'list work-page' })
  const body = $('div', { className: 'work-content inspect', textContent: 'Loading…' })
  const tool = choice('Tool', Object.entries(tools).map(([k, [title]]) => [k, title]), name)
  const scope = choice('Project', [['', 'All projects'], ...folders.map(f => [f, f])], q.get('folder'))
  function change() {
    const query = new URLSearchParams({ work: tool.value })
    if (scope.value) query.set('folder', scope.value)
    go('/?' + query)
  }
  tool.onchange = scope.onchange = change
  fill(page, $('header', {}, toggle(), $('h1', { className: 'grow', textContent: 'Workspace' })),
    row(tool, scope, button('Refresh', change)), body)
  fill(main, page)
  document.title = tools[name][0] + ' · Canvi'
  try {
    const module = await tools[name][1]()
    if (page.isConnected) await module.render({ body, name, folder: scope.value, q })
  } catch {
    fill(body, 'Could not load this view. Refresh to check access.')
  }
}

// Fetch a bounded page of only visible objects. Let the user choose whether
// another page is worth loading on a large board.
export function objects(artifact, name, match) {
  const input = choice(name, [])
  const more = button('More objects', () => load(cursor))
  const el = field(name, row(input, more))
  let seq = 0, cursor
  async function load(since) {
    const mine = ++seq
    more.hidden = true
    if (!since) fill(input, option('', 'Select…'))
    if (!artifact.value) return
    const q = new URLSearchParams({ limit: 100 })
    if (since) q.set('since', since)
    try {
      const result = await api('GET', '/a/' + artifact.value + '/summary?' + q)
      if (mine !== seq) return
      for (const o of result.objects.filter(match)) {
        input.append(option(o.id, o.id + (o.excerpt ? ' · ' + o.excerpt : '')))
      }
      cursor = result.cursor
      more.hidden = !result.more
      if (input.options.length === 1) input.options[0].textContent = result.more ? 'Load more…' : 'No matching items'
    } catch {
      if (mine === seq) fill(input, option('', 'Unavailable. Select again.'))
    }
  }
  artifact.addEventListener('change', () => load())
  load()
  return { input, el }
}

export function artifacts(folder, type, name, owner = false) {
  const input = choice(name, [])
  const more = button('More items', () => load(next))
  const el = field(name, row(input, more))
  let next = 0
  async function load(offset) {
    more.hidden = true
    if (!offset) fill(input, option('', 'Select…'))
    const q = new URLSearchParams({ type, limit: 50, gallery: 1, offset })
    if (folder) q.set('folder', folder)
    try {
      const result = await api('GET', '/a?' + q)
      for (const a of result.items) {
        if (!owner || a.owner === result.login) input.append(option(a.id, (a.folder ? a.folder + ' / ' : '') + a.title + ' · ' + a.id))
      }
      next = offset + result.items.length
      more.hidden = next >= result.total
      if (input.options.length === 1) input.options[0].textContent = more.hidden ? 'No matching items' : 'Load more…'
    } catch {
      fill(input, option('', 'Unavailable. Refresh to retry.'))
    }
  }
  load(0)
  return { input, el }
}
