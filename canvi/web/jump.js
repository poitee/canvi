// Quick find only navigates. Typing searches names, never artifact contents,
// project context or review conversations. A full search is a separate link.
import { $, fill, api, nav } from './shell.js'

export function openFind({ folder, folders, recent, current }) {
  const dialog = $('dialog', { className: 'dialog jump', ariaLabel: 'Quick find' })
  const results = $('div', { id: 'jump-options', role: 'listbox', ariaLabel: 'Destinations' })
  const status = $('span', { className: 'dim grow', role: 'status' })
  const close = $('button', { className: 'quiet', textContent: 'Close', onclick: () => dialog.close() })
  const search = $('input', { type: 'text', role: 'combobox', ariaLabel: 'Find an item, project or tool',
    placeholder: 'Find an item, project or tool…', autocomplete: 'off', spellcheck: false,
    'aria-autocomplete': 'list', 'aria-expanded': 'true', 'aria-controls': results.id, oninput: update, onkeydown: move })
  const scope = $('select', { ariaLabel: 'Search in', onchange: () => { update(); search.focus() } },
    folder && $('option', { textContent: folder, value: folder }), $('option', { textContent: 'All projects', value: '' }))
  let timer, request, selected = 0, turn = 0
  const destination = (name, label, href) => ({ name, label, href })
  const artifact = a => destination(a.title || 'Untitled', [a.folder, a.type || 'Page'].filter(Boolean).join(' / '), '/a/' + a.id)

  function choose(index, scroll = true) {
    const links = results.children
    if (!links.length) return
    links[selected]?.setAttribute('aria-selected', 'false')
    selected = (index + links.length) % links.length
    const link = links[selected]
    search.setAttribute('aria-activedescendant', link.id)
    link.setAttribute('aria-selected', 'true')
    if (scroll) link.scrollIntoView({ block: 'nearest' })
  }

  function move(event) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      results.children[selected]?.click()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      choose(selected + (event.key === 'ArrowDown' ? 1 : -1))
    }
  }

  function draw(entries, message, preserve) {
    const previous = preserve && results.children[selected]?.getAttribute('href')
    search.removeAttribute('aria-activedescendant')
    fill(results, entries.map(({ name, label, href }, i) =>
      $('a', { id: 'jump-' + i, role: 'option', 'aria-selected': 'false', tabIndex: -1,
        href, onclick: nav, onpointermove: () => choose(i, false) },
        $('span', { textContent: name, dir: 'auto' }), $('span', { className: 'dim', textContent: label, dir: 'auto' }))))
    choose(Math.max(0, entries.findIndex(e => e.href === previous)), false)
    status.textContent = message || (entries.length === 1 ? '1 result' : entries.length + ' results')
  }

  function update() {
    clearTimeout(timer)
    request?.abort()
    const mine = ++turn
    const q = search.value.trim()
    const words = q.toLowerCase().split(/\s+/)
    const match = name => words.every(word => name.toLowerCase().includes(word))
    const project = scope.value
    const here = project ? '&folder=' + encodeURIComponent(project) : ''
    const tools = [
      destination('Needs me', 'Inbox', '/?inbox=1&attention=1' + here),
      destination('Inbox', 'All activity', '/?inbox=1' + here),
      ...[['decisions', 'Decisions'], ['workflow', 'Workflow'], ['context', 'Context & limits'],
        ['impact', 'Impact preview'], ['replay', 'Replay']].map(([id, title]) =>
        destination(title, 'Workspace', '/?work=' + id + here)),
    ]
    const projects = folders.filter(match).slice(0, 5).map(f => destination(f, 'Project', '/?folder=' + encodeURIComponent(f)))
    if (!q) {
      const recents = project ? [] : recent.filter(a => a.id !== current).slice(0, 5)
        .map(a => destination(a.title, 'Recent', '/a/' + a.id))
      draw([...tools, ...recents, ...projects], project ? 'Searching within this project' : 'Tools, recent items and projects')
      return
    }
    const local = [...tools.filter(t => match(t.name)), ...projects]
    const all = destination('Search inside items', project || 'All projects', '/?q=' + encodeURIComponent(q) + here)
    draw(local, 'Checking names…')
    timer = setTimeout(async () => {
      request = new AbortController()
      const params = new URLSearchParams({ gallery: 1, names: 1, archived: 0, limit: 8, q })
      if (project) params.set('folder', project)
      try {
        const page = await api('GET', '/a?' + params, null, null, request.signal)
        if (mine !== turn || !dialog.open) return
        const entries = [...local, ...page.items.map(artifact)]
        draw([...entries, all], entries.length ? '' : 'No name matches. Search inside items instead.', true)
      } catch {
        if (mine === turn && dialog.open) draw([...local, all], 'Names unavailable. Edit the search to retry.', true)
      }
    }, 130)
  }

  dialog.addEventListener('close', () => {
    turn++
    clearTimeout(timer)
    request?.abort()
    dialog.remove()
  }, { once: true })
  fill(dialog, $('div', { className: 'row' }, $('strong', { className: 'grow', textContent: 'Quick find' }), folder && scope, close),
    search, results, $('div', { className: 'row' }, status, $('span', { className: 'dim jump-keys', textContent: '↑ ↓ Move   ↵ Open   Esc Close' })))
  document.body.append(dialog)
  dialog.showModal()
  search.focus()
  update()
}
