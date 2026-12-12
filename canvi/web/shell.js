// Canvi shell: the gallery and the viewer. It uses only the public API, and
// it is the gatekeeper between an artifact's page and that API.

const $ = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v != null && v !== false) k in el ? (el[k] = v) : el.setAttribute(k, v)
  }
  el.append(...kids.flat().filter(k => k != null && k !== false))
  return el
}

// A preview is looked at, never typed into, and nothing a person does can put
// the keyboard in one. A preview that takes it is switched off on the spot.
let typing
addEventListener('focusin', e => (typing = e.target))
const guard = () => {
  const f = document.activeElement
  if (f?.matches?.('.thumb iframe')) f.remove(), typing?.isConnected && typing.focus()
}
addEventListener('blur', guard)


// The server names its build in every answer. A different name than at first
// means this page is an old copy, and the next move loads the new one.
let build, stale = false
async function api(method, path, body, revision, signal) {
  if (revision != null && (!Number.isSafeInteger(revision) || revision < 0)) throw { status: 400, message: 'invalid document version' }
  const res = await fetch('/api' + path, {
    method, signal, headers: { 'X-Canvi': '1', ...(revision != null && { 'If-Match': String(revision) }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
  const b = res.headers.get('X-Canvi-Build')
  stale ||= !!build && !!b && b !== build
  build ??= b
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), data, { status: res.status })
  return data
}

const fill = (el, ...kids) => el.replaceChildren(...kids.flat(2).filter(k => k != null && k !== false))
const ago = t => {
  const s = (Date.now() - new Date(t)) / 1000
  return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'
}
const kind = a => a.type || 'page'
const side = $('aside', { className: 'side' }), main = $('div', { className: 'main' })
fill(document.getElementById('app'), side, main)
let me, stop = () => {}, fresh // the id of what this person just made: it opens ready to be typed in

// ---- the look, remembered by this browser: the sidebar and the picture across the top of the list

const keep = (k, v) => { try { return v === undefined ? localStorage.getItem('canvi.' + k) : localStorage.setItem('canvi.' + k, v) } catch {} }
const PICS = { clouds: '/_/clouds.webp', fresco: '/_/fresco.webp' }
const phone = () => innerWidth <= 720
// What of each picture shows: across %, down %, zoom. Set by hand in the cover's "Move".
const spot = pic => (keep('at.' + pic) || '50 42 1').split(' ').map(Number), natural = new Image()
let moving = false
let shut = phone() || keep('side') === '0'
matchMedia('(max-width: 720px)').addEventListener('change', e => e.matches && ((shut = true), paint()))
function paint() {
  const pic = keep('pic') ?? 'clouds', url = pic === 'own' ? keep('own') : PICS[pic], [x, y, z] = spot(pic)
  if (natural.getAttribute('src') !== (url || '')) natural.src = url || ''
  document.documentElement.style.setProperty('--pic', url ? `url("${url}")` : 'none')
  document.documentElement.style.setProperty('--at', `${x}% ${y}%`)
  document.documentElement.style.setProperty('--zoom', z)
  document.querySelector('.cover')?.classList.toggle('moving', moving)
  document.documentElement.dataset.pic = url ? pic : 'none'
  document.documentElement.dataset.tone = keep('tone') || 'gray'
  side.parentNode.classList.toggle('shut', shut)
}
paint()
const toggle = () => $('button', { className: 'quiet icon toggle', title: 'Sidebar', onclick: () => ((shut = !shut), phone() || keep('side', shut ? '0' : '1'), paint()),
  innerHTML: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M6 3v10"/></svg>' })
addEventListener('click', e => document.querySelectorAll('details.pop[open]').forEach(d => d.contains(e.target) || (d.open = false)))
// Keep the narrow toolbar open while navigating a submenu or entering a folder.
function closeMenu() {
  const bar = document.querySelector('.top.open')
  if (!bar) return
  bar.classList.remove('open')
  bar.querySelector('.more').ariaExpanded = 'false'
  bar.querySelectorAll('details[open]').forEach(d => d.open = false)
}
addEventListener('click', e => e.target.closest('.more, .tools select, .tools summary, .tools input') || closeMenu())
addEventListener('blur', () => document.activeElement?.matches?.('.frame') && closeMenu())

function backdrop(open) {
  const pic = keep('pic') ?? 'clouds', own = keep('own')
  const tile = (key, label, url) => $('button', { className: 'tile' + (pic === key ? ' on' : ''), title: label, style: url && `background-image: url("${url}")`, textContent: url ? '' : label, onclick: e => {
    keep('pic', key)
    paint()
    for (const t of e.currentTarget.parentNode.children) t.classList.toggle('on', t === e.currentTarget)
  } })
  // An own picture is scaled down and kept in this browser; it is never uploaded.
  const file = $('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    const img = await createImageBitmap(file.files[0]), k = Math.min(1, 1920 / img.width)
    const c = Object.assign(document.createElement('canvas'), { width: img.width * k, height: img.height * k })
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
    keep('own', c.toDataURL('image/jpeg', .82))
    keep('pic', 'own')
    paint()
    el.replaceWith(backdrop(true))
  } })
  const el = $('details', { className: 'pop up', open },
    $('summary', { textContent: 'Cover' }),
    $('div', { className: 'sheet' },
      $('div', { className: 'tiles' }, tile('none', 'None'), tile('clouds', 'Clouds', PICS.clouds), tile('fresco', 'Fresco', PICS.fresco), own && tile('own', 'Your picture', own),
        $('button', { className: 'tile', title: 'Use a picture of your own', textContent: 'Add', onclick: () => file.click() }), file),
      $('label', { className: 'check' }, $('input', { type: 'checkbox', checked: (keep('tone') || 'gray') === 'gray', onchange: e => (keep('tone', e.target.checked ? 'gray' : 'color'), paint()) }), 'Black and white'),
      $('button', { className: 'move', textContent: 'Move the picture', onclick: () => ((moving = true), (el.open = false), phone() && (shut = true), document.querySelector('.cover') ? paint() : go('/')) })))
  return el
}

// The picture across the top of the list. While it is being moved, a drag slides
// it and the wheel or two fingers scale it; where it is left is kept per picture.
function cover() {
  const pts = new Map()
  const move = (dx, dy, k = 1, cx = 0, cy = 0) => {
    const pic = document.documentElement.dataset.pic, [x, y, z] = spot(pic), box = [el.clientWidth, el.clientHeight], nat = [natural.naturalWidth, natural.naturalHeight]
    if (!nat[0]) return
    const fit = Math.max(box[0] / nat[0], box[1] / nat[1]), z2 = Math.min(5, Math.max(1, z * k))
    const to = [x, y].map((v, i) => { // each way: where the picture's edge is now, where the move puts it, and that as a share of what hangs over
      const w = nat[i] * fit, edge = -v / 100 * (w * z - box[i]), c = [cx, cy][i], over = w * z2 - box[i]
      return over > .5 ? Math.min(100, Math.max(0, (c - (c - edge) * z2 / z + [dx, dy][i]) / -over * 100)) : v
    })
    keep('at.' + pic, [...to, z2].map(n => +n.toFixed(2)).join(' '))
    paint()
  }
  const drop = e => pts.delete(e.pointerId)
  const el = $('div', { className: 'cover' + (moving ? ' moving' : ''), onpointerup: drop, onpointercancel: drop,
    onpointerdown: e => moving && !e.target.closest('button') && (el.setPointerCapture(e.pointerId), pts.set(e.pointerId, e)),
    onpointermove: e => {
      const was = pts.get(e.pointerId), o = [...pts.values()].find(p => p.pointerId !== e.pointerId), r = el.getBoundingClientRect()
      if (!was) return
      const far = p => Math.hypot(p.clientX - o.clientX, p.clientY - o.clientY), dx = e.clientX - was.clientX, dy = e.clientY - was.clientY
      o ? move(dx / 2, dy / 2, far(e) / (far(was) || 1), (e.clientX + o.clientX) / 2 - r.left, (e.clientY + o.clientY) / 2 - r.top) : move(dx, dy)
      pts.set(e.pointerId, e)
    },
    onwheel: e => {
      if (!moving) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      move(0, 0, Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top)
    } },
    $('i'),
    $('div', { className: 'bar' }, $('span', { textContent: 'Drag to move. Scroll or pinch to zoom.' }),
      $('button', { textContent: 'Reset', onclick: () => (keep('at.' + document.documentElement.dataset.pic, ''), paint()) }),
      $('button', { className: 'go', textContent: 'Done', onclick: () => ((moving = false), paint()) })))
  return el
}

// The sidebar: make something, pick a kind, a folder or the archive, jump to what changed last.
// It asks for the counts and the eight newest, never for the whole list.
let shelf = { types: [], folders: [] }, sideTurn = 0
async function drawSide(current, s, currentFolder) {
  const mine = ++sideTurn, route = navigation
  s ??= await api('GET', '/a?gallery=1&limit=0')
  if (mine !== sideTurn || route !== navigation) return
  me = { login: s.login }
  const q = new URLSearchParams(current ? '' : location.search), at = k => q.get(k) || ''
  const types = Object.keys(s.kinds).filter(k => k !== 'page').sort().map(id => ({ id, title: id[0].toUpperCase() + id.slice(1) }))
  const folder = current ? (currentFolder ?? shelf.folder ?? '') : at('folder')
  shelf = { types, folders: Object.keys(s.folders).sort((x, y) => x.localeCompare(y)),
    folder, recent: s.recent, current }
  const scope = folder ? '&folder=' + encodeURIComponent(folder) : ''
  const link = (href, on, text, count) => $('a', { href, className: on ? 'on' : '', 'aria-current': on && 'page', onclick: nav }, $('span', { textContent: text }), count != null && $('span', { className: 'dim', textContent: count }))
  fill(side,
    $('div', { className: 'brand' }, $('a', { className: 'logo', href: '/', onclick: nav }, $('i'), 'Canvi'), toggle()),
    newMenu(types, at('folder')),
    $('button', { className: 'quick-find quiet', onclick: quickFind, ariaHasPopup: 'dialog', 'aria-keyshortcuts': 'Control+k Meta+k' },
      $('span', { textContent: 'Quick find' }), $('kbd', { textContent: navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K' })),
    $('div', { className: 'scroll' },
      $('nav', { className: 'menu' }, link('/?inbox=1' + scope, !!at('inbox'), 'Inbox'),
        link('/?work=decisions' + scope, !!at('work'), 'Workspace'),
        link('/', !current && ![...q.keys()].length, 'All', Object.values(s.kinds).reduce((n, k) => n + k, 0)),
        [{ id: 'page', title: 'Pages' }, ...types].map(t => link('/?type=' + t.id, at('type') === t.id, t.title, s.kinds[t.id]))),
      shelf.folders.length > 0 && $('div', { className: 'label', textContent: 'Folders' }),
      $('nav', { className: 'menu' }, shelf.folders.map(f => link('/?folder=' + encodeURIComponent(f), at('folder') === f, f, s.folders[f])),
        (s.archived > 0 || at('archived')) && link('/?archived=1', !!at('archived'), 'Archive', s.archived)),
      s.recent.length > 0 && $('div', { className: 'label', textContent: 'Recent' }),
      $('nav', { className: 'menu' }, s.recent.map(a => link('/a/' + a.id, a.id === current, a.title)))),
    backdrop(),
    $('button', { className: 'backup-link', textContent: 'Backup', title: 'Back up the canvas across your tailnet', onclick: backups }),
    $('div', { className: 'me dim hush', textContent: me.login, title: 'Signed in through Tailscale' }))
}
// Where its owner keeps a thing: in a folder, which is only a name, or in the archive.
const DOTS = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></svg>'
function filing(a, done, label) {
  const put = async body => done(await api('PATCH', '/a/' + a.id, body))
  const name = $('input', { placeholder: 'New folder', 'aria-label': 'New folder', onkeydown: e => e.key === 'Enter' && name.value.trim() && put({ folder: name.value.trim() }) })
  return $('details', { className: 'pop filing' }, $('summary', { title: 'Move or archive', ...(label ? { textContent: label } : { innerHTML: DOTS }) }),
    $('div', { className: 'sheet' }, name, $('div', { className: 'menu' },
      shelf.folders.filter(f => f !== a.folder).map(f => $('button', { textContent: f, onclick: () => put({ folder: f }) })),
      a.folder && $('button', { textContent: 'Out of the folder', onclick: () => put({ folder: '' }) }),
      $('button', { textContent: a.archived ? 'Bring back' : 'Archive', onclick: () => put({ archived: !a.archived }) }))))
}
// What a person starts by hand: each type opens in its own editor, empty.
const FOR = { doc: 'Writing', sheet: 'Tables', slides: 'A deck', whiteboard: 'Sketching', design: 'Screens' }
const create = async (t, title = '', folder = '') => go('/a/' + (fresh = (await api('POST', '/a', { title: title.trim() || 'Untitled ' + t.title.toLowerCase(), type: t.id, folder })).artifact.id))
function newMenu(types, folder) {
  const name = $('input', { placeholder: 'Name', onkeydown: e => e.key === 'Enter' && name.nextSibling.querySelector('button')?.click() })
  return $('details', { className: 'pop new' }, $('summary', { className: 'go', textContent: 'New' }),
    $('div', { className: 'sheet' }, folder && $('span', { className: 'dim', textContent: 'New in ' + folder }),
      name, $('div', { className: 'menu' }, types.map(t => $('button', { onclick: () => create(t, name.value, folder) },
        $('span', { textContent: t.title }), $('span', { className: 'dim', textContent: FOR[t.id] }))))))
}

function nav(e) {
  if (e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  go(e.currentTarget.getAttribute('href'))
}
function go(path) {
  history.pushState(null, '', path)
  return route()
}
let styles
export function workStyle() {
  return styles ??= new Promise((resolve, reject) => {
    const link = $('link', { rel: 'stylesheet', href: '/_/work.css', onload: resolve, onerror: () => {
      link.remove()
      styles = null
      reject(new Error('Could not load workspace styles. Try again.'))
    } })
    document.head.append(link)
  })
}
let navigation = 0
async function route() {
  const mine = ++navigation
  document.querySelector('dialog.jump[open]')?.close()
  stop()
  stop = () => {}
  if (phone()) (shut = true), paint() // on a phone the sidebar lies over the page, so every move closes it
  const m = location.pathname.match(/^\/a\/([^/]+)/)
  try {
    const workspace = new URLSearchParams(location.search).has('work')
    if (!m && (workspace || new URLSearchParams(location.search).has('inbox'))) {
      const [s, module] = await Promise.all([api('GET', '/a?gallery=1&limit=0'), workspace ? import('./work.js') : import('./inbox.js'), workStyle()])
      if (mine !== navigation) return
      drawSide(null, s)
      return workspace ? await module.work(shelf.folders) : await module.inbox(shelf.folders)
    }
    if (!m) return await gallery()
    const [page, module, artifact] = await Promise.all([
      api('GET', '/a?gallery=1&limit=0'), import('./viewer.js'), api('GET', '/a/' + m[1]),
    ])
    if (mine !== navigation) return
    if (stale) return location.reload()
    drawSide(m[1], page, artifact.folder)
    await module.viewer(artifact, cleanup => { stop = cleanup })
  } catch (e) {
    if (mine !== navigation) return
    stop()
    stop = () => {}
    fill(main, $('main', { className: 'list' }, $('header', {}, toggle()),
      $('p', { className: 'empty', role: 'alert', textContent: e.status === 404 ? 'Nothing here, or it is not shared with you.' : 'Could not load this page. Check your connection or access.' }),
      $('button', { textContent: 'Try again', onclick: route }), ' ', $('a', { href: '/', textContent: 'All items', onclick: nav })))
  }
}
let finding = false
async function quickFind() {
  if (finding || document.querySelector('dialog[open]')) return
  const mine = navigation
  finding = true
  try {
    const [module] = await Promise.all([import('./jump.js'), workStyle()])
    if (mine === navigation && !document.querySelector('dialog[open]')) module.openFind(shelf)
  } catch {
    if (mine === navigation) alert('Quick find could not load. Try again or search from the gallery.')
  } finally { finding = false }
}
addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || e.repeat || !(e.ctrlKey || e.metaKey) ||
      e.key.toLowerCase() !== 'k' || e.target.isContentEditable || e.target.closest?.('dialog, textarea, input:not(.find), select')) return
  e.preventDefault()
  quickFind()
})
addEventListener('popstate', route)
addEventListener('keydown', e => e.key === '/' && !e.target.closest?.('input, textarea, select') && document.querySelector('.find') && (e.preventDefault(), document.querySelector('.find').focus()))

// ---- the bridge between a page and the API
// A page may only use what its version declared, only on its own artifact, and
// the server still checks the viewer's role on every call. A page names paths;
// they go into API URLs, so every segment must be a plain name ("..", "?", "#"
// and "%" would address something else).

const at = (id, kind, p) => {
  if (typeof p !== 'string' || !p.split('/').every(s => /^[A-Za-z0-9_~:@+-][A-Za-z0-9_.~:@+ -]*$/.test(s))) throw { status: 400, message: 'bad path' }
  return `/a/${id}/${kind}/${p}`
}
// What any framed page may do: read. Writing is refused until the viewer adds it.
const refuse = async () => { throw { status: 403, message: 'this view is read-only' } }
const reads = (id, view, role) => ({
  sys: { caps: () => view().caps || [] },
  db: {
    get: p => api('GET', at(id, 'd', p)).catch(e => (e.status === 404 ? { id: p.split('/').pop(), v: 0 } : Promise.reject(e))),
    list: p => api('GET', at(id, 'd', p) + '/'),
    set: refuse, update: refuse, delete: refuse,
  },
  artifact: {
    read: async p => {
      const r = await fetch('/api' + at(id, 'f', p))
      if (!r.ok) throw { status: r.status, message: 'no such file' }
      return r.text()
    },
    info: async () => {
      const a = await api('GET', '/a/' + id)
      return { id, title: a.title, version: a.head, role: role(), type: a.type || 'page', files: a.files || {} }
    },
    write: refuse, rename: refuse, live: () => {},
  },
  user: { me: () => ({ id: me.login, name: me.login.split('@')[0], email: me.login, role: role(), isOwner: role() === 'owner', canEdit: role() === 'edit' || role() === 'owner' }) },
})
const codes = { 409: 'conflict', 403: 'not_writer', 404: 'not_found', 400: 'invalid_content' }
// Answers the calls of the page in `frame`; anything else it says goes to `other`.
function serve(frame, bridge, other = () => {}) {
  const onMessage = async e => {
    const m = e.data
    if (e.source !== frame.contentWindow || !m) return
    if (m.canvi !== 'call') return other(m)
    const reply = r => frame.contentWindow?.postMessage({ canvi: 'reply', id: m.id, ...r }, '*')
    const fn = bridge[m.cap]?.[m.method]
    if (!fn || (m.cap !== 'sys' && !bridge.sys.caps().includes(m.cap))) return reply({ error: { code: 'not_declared', message: `this page did not declare ${m.cap}` } })
    if (m.cap === 'db' && !/^[A-Za-z0-9]/.test(String(m.args?.[0]))) return reply({ error: { code: 'read_only_path', message: 'pages cannot touch system collections' } })
    try {
      reply({ result: await fn(...[].concat(m.args)) })
    } catch (err) {
      reply({ error: { code: codes[err.status] || 'unavailable', message: err.message || String(err), head: err.head } })
    }
  }
  addEventListener('message', onMessage)
  return () => removeEventListener('message', onMessage)
}

// ---- gallery

// A pin is a personal shortcut. Store only its ID, scoped to this login and
// folder. The server resolves it against the current gallery on every visit.
const PIN = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m15 3 6 6-2 1-4 4-1 5-9-9 5-1 4-4zM9.5 14.5 3 21"/></svg>'
function project(folder) {
  const key = 'brief.' + JSON.stringify([me.login, folder])
  const panel = $('section', { className: 'overview', hidden: true, ariaLabel: 'Project overview' })
  const recent = $('h2', { textContent: 'Recent items', hidden: true })
  const pins = new Map()
  let brief = '', start = 0, turn = 0, saving = false
  async function refresh(offset = start) {
    const mine = ++turn
    const params = new URLSearchParams({ folder, limit: 0, project: 1, commentsOffset: offset })
    try {
      const r = await api('GET', '/a?' + params)
      if (turn === mine && panel.isConnected) show(r)
    } catch {
      if (turn === mine && panel.isConnected) {
        fill(panel, $('button', { textContent: 'Reload project overview', onclick: () => refresh(offset) }))
      }
    }
  }
  async function pin(id) {
    if (saving) return
    saving = true
    try {
      await api('PUT', '/me/brief', { folder, id, previous: brief })
      keep(key, '')
    } catch (e) {
      alert(e.status === 409 ? 'Your pin changed on another device. Check the latest brief and try again.' : 'Could not save the pin. ' + e.message)
    } finally {
      await refresh()
      saving = false
    }
  }
  function button(a) {
    const el = $('button', { className: 'quiet icon pin', innerHTML: PIN, title: 'Pin as brief', ariaLabel: 'Pin as brief · ' + a.title,
      onclick: () => pin(brief === a.id ? '' : a.id) })
    el.setAttribute('aria-pressed', brief === a.id)
    pins.set(a.id, el)
    return el
  }
  function reset() {
    turn++
    pins.clear()
    panel.hidden = recent.hidden = true
    panel.replaceChildren()
  }
  function show(r) {
    const data = r.project
    if (!data) return
    const { brief: b, comments, open, offset } = data
    start = offset
    brief = b?.id || ''
    for (const [id, el] of pins) el.setAttribute('aria-pressed', id === brief)
    panel.hidden = recent.hidden = !r.total
    if (!r.total) return panel.replaceChildren()
    const end = offset + comments.length
    const page = (label, n, disabled) => $('button', { className: 'quiet', textContent: label, disabled, onclick: () => refresh(n) })
    fill(panel,
      $('section', { className: 'brief' },
        $('div', { className: 'row' }, $('h2', { className: 'grow', textContent: 'Pinned brief' }),
          b && $('button', { className: 'quiet', textContent: 'Unpin', onclick: () => pin('') })),
        b ? $('a', { href: '/a/' + b.id, onclick: nav },
          $('b', { textContent: b.title }), b.excerpt && $('p', { textContent: b.excerpt }),
          $('span', { className: 'dim', textContent: 'Open ' + kind(b) + ' ↗' }))
          : $('p', {}, 'Use the ', $('span', { innerHTML: PIN, ariaLabel: 'pin' }), ' beside an item to pin it for your account across devices.'),
        !b && keep(key) && $('button', { className: 'quiet', textContent: 'Sync this browser’s previous pin', onclick: () => pin(keep(key)) })),
      $('section', { className: 'discussions' },
        $('div', { className: 'row' }, $('h2', { textContent: 'Open comments' }),
          $('span', { className: 'dim grow', textContent: open > comments.length ? (offset + 1) + '–' + end + ' of ' + open : String(open) }),
          (offset > 0 || end < open) && [page('Previous', offset - 1, !offset), page('Next', end, end >= open)]),
        !open && $('p', { textContent: 'No open comments.' }),
        comments.map(t => $('a', { href: '/a/' + t.artifact + '?comment=' + encodeURIComponent(t.thread), onclick: nav, title: t.excerpt },
          $('span', { textContent: t.excerpt }),
          $('span', { className: 'dim', textContent: [t.title, t.author, ago(t.time)].filter(Boolean).join(' · ') })))))
  }
  return { panel, recent, button, show, refresh, reset }
}

// The list comes fifty at a time: the first on arriving, the next when asked for.
// What narrows it is in the address: ?type, ?folder, ?archived or ?q, the words searched for.
function galleryPage(offset, signal) {
  const ask = new URLSearchParams(location.search)
  if (ask.get('folder')) {
    if (!ask.get('q') && !offset) {
      ask.set('project', '1')
      ask.delete('brief')
      ask.set('commentsOffset', 0)
    } else if (ask.get('q') && !ask.has('archived')) ask.set('archived', 0)
  }
  ask.set('gallery', '1')
  ask.set('limit', 50)
  ask.set('offset', offset)
  return api('GET', '/a?' + ask, null, null, signal)
}

function gallery() {
  document.title = 'Canvi'
  const page = $('main', { className: 'list' }), items = $('div', { className: 'items' }), live = new Map(), line = [], shown = new Set()
  const h1 = $('h1'), count = $('span', { className: 'dim grow' }), empty = $('p', { className: 'empty' })
  const more = $('button', { className: 'next', onclick: () => load() }), make = $('button', { onclick: () => create(type, '', folder) })
  let q = new URLSearchParams(location.search), total = 0, turn = 0, type, timer, request
  const problem = $('div', { role: 'alert' })
  const folder = q.get('folder')
  let overview
  const search = folder ? 'Search folder' : 'Search'
  const find = $('input', { className: 'find', type: 'search', placeholder: search, 'aria-label': search, value: q.get('q') || '', oninput: () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const params = new URLSearchParams()
      if (folder) params.set('folder', folder)
      if (find.value.trim()) params.set('q', find.value.trim())
      history.replaceState(null, '', params.size ? '/?' + params : '/')
      load(true)
    }, 200)
  } })
  // Each item is shown as itself: its page, small, alive, and unable to change anything.
  // A page runs only while its item is on screen or about to be, and four at most are starting at once.
  let compact = keep('gallery.layout') === 'list', guardTimer
  const layout = $('button', { type: 'button', className: 'icon gallery-layout', ariaLabel: 'List view', onclick: () => {
    compact = !compact
    keep('gallery.layout', compact ? 'list' : 'grid')
    showLayout()
  } })
  function showLayout() {
    items.classList.toggle('compact', compact)
    layout.setAttribute('aria-pressed', String(compact))
    layout.title = compact ? 'Show grid with previews' : 'Show list without previews'
    const path = compact ? 'M2 2h5v5H2z M10 2h5v5h-5z M2 10h5v5H2z M10 10h5v5h-5z' : 'M2 3h1 M6 3h9 M2 8h1 M6 8h9 M2 13h1 M6 13h9'
    layout.innerHTML = '<svg width="17" height="17" viewBox="0 0 17 17" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" aria-hidden="true"><path d="' + path + '"/></svg>'
    if (compact) clearPreviews()
    for (const card of items.children) {
      if (compact) card.querySelector('.thumb')?.remove()
      else card.resume()
    }
  }
  let starting = 0
  const next = () => { while (starting < 4 && line.length) line.shift()() }
  const eye = new IntersectionObserver(es => es.forEach(e => e.target.show(e.isIntersecting)), { root: page, rootMargin: '300px' })
  const preview = a => {
    guardTimer ??= setInterval(guard, 250)
    const thumb = $('div', { className: 'thumb' })
    thumb.show = on => {
      if (!on) return live.get(thumb)?.(), live.delete(thumb), thumb.replaceChildren()
      if (compact || !thumb.isConnected || live.has(thumb)) return
      // A queued preview needs neither a browsing context nor a message listener.
      // Discard late responses if the card left the viewport and came back.
      let timeout, unserve
      const end = () => {
        if (!timeout) return
        clearTimeout(timeout)
        timeout = null
        starting--
        next()
      }
      const controller = new AbortController()
      const cancel = () => { controller.abort(); unserve?.(); end() }
      live.set(thumb, cancel)
      const current = () => thumb.isConnected && live.get(thumb) === cancel
      line.push(async () => {
        if (!current()) return
        starting++
        timeout = setTimeout(end, 4000)
        try {
          const view = await api('GET', `/a/${a.id}/view`, null, null, controller.signal)
          if (!current()) return end()
          const frame = $('iframe', { src: view.src + '?preview', sandbox: 'allow-scripts', tabIndex: -1,
            'aria-hidden': 'true', onload: () => { frame.classList.add('in'); end() } })
          unserve = serve(frame, reads(a.id, () => view, () => 'view'))
          thumb.append(frame)
        } catch { end() }
      })
      next()
    }
    eye.observe(thumb)
    return thumb
  }
  function clearPreviews() {
    eye.disconnect()
    clearInterval(guardTimer)
    guardTimer = null
    line.length = 0
    live.forEach(cancel => cancel())
    live.clear()
  }
  stop = () => { turn++; clearTimeout(timer); request?.abort(); clearPreviews() }
  const fits = a => (q.get('archived') === '1' ? !!a.archived : !a.archived || (!folder && !!q.get('q'))) && (!q.has('folder') || a.folder === q.get('folder'))
  const inProject = () => overview && !q.get('q') && !q.has('archived') && !q.has('type')
  const item = a => {
    // Once filed elsewhere, an item stays only if it still belongs in what is shown.
    const filed = b => {
      if (!el.isConnected) return
      const thumb = el.querySelector('.thumb')
      if (thumb) { eye.unobserve(thumb); thumb.show(false) }
      if (fits(b)) el.replaceWith(item(b))
      else { el.remove(); shown.delete(a.id); total-- }
      tally()
      drawSide()
      if (inProject()) overview.refresh()
    }
    const link = $('a', { href: '/a/' + a.id, onclick: nav }, !compact && preview(a), $('b', { textContent: a.title }))
    const sharing = a.access === 'tailnet' ? 'shared with the tailnet' :
      (a.shared || Object.keys(a.grants || {}).length ? 'shared individually' : 'private')
    const el = $('div', { className: 'item' }, link,
      $('div', { className: 'row' },
        $('span', { className: 'dim grow', textContent: [kind(a), ago(a.updated), a.owner === me.login ? sharing : 'from ' + a.owner.split('@')[0], !q.has('folder') && a.folder, a.archived && !q.get('archived') && 'archived'].filter(Boolean).join(' · ') }),
        inProject() && overview.button(a),
        a.owner === me.login && filing(a, filed)),
      a.found && $('span', { className: 'found', textContent: a.found }))
    el.resume = () => link.prepend(preview(a))
    return el
  }
  const heading = () => {
    const category = q.get('type') === 'page' ? 'Pages' : type?.title || q.get('type') || 'All'
    return folder || (q.get('q') ? 'Search' : q.get('archived') ? 'Archive' : category)
  }
  const tally = () => {
    const n = items.children.length
    type = shelf.types.find(t => t.id === q.get('type'))
    h1.textContent = heading()
    count.textContent = total || ''
    Object.assign(more, { hidden: n >= total, textContent: `Show more · ${n} of ${total}` })
    Object.assign(make, { hidden: !type, textContent: 'New ' + type?.title.toLowerCase() })
    Object.assign(empty, { hidden: total > 0, textContent: q.get('q') ? 'Nothing found.' : q.get('archived') ? 'Nothing is archived.' : q.has('folder') ? 'Nothing in this folder.' : type ? 'Nothing of this kind yet.' : 'Nothing here yet. Start something with New, or have an agent publish: canvi publish page.html' })
  }
  async function load(anew) {
    const mine = ++turn
    request?.abort()
    request = new AbortController()
    more.disabled = true
    fill(problem)
    let r
    try {
      r = await galleryPage(anew ? 0 : items.children.length, request.signal)
    } catch (err) {
      if (mine !== turn || !page.isConnected) return
      // A failed search must not present the old query's results as new.
      if (anew || err.status === 401 || err.status === 403) {
        clearPreviews()
        shown.clear()
        fill(items)
        overview?.reset()
        count.textContent = ''
        make.hidden = empty.hidden = true
        anew = true
      }
      more.hidden = true
      fill(problem, $('p', {}, 'Could not load these items. Check your connection or access. ',
        $('button', { textContent: 'Try again', onclick: () => load(anew) })))
      return
    } finally {
      if (mine === turn) more.disabled = false
    }
    if (mine !== turn || !page.isConnected) return
    if (stale) return location.reload()
    if (anew) {
      drawSide(null, r)
      if (folder && !overview) {
        overview = project(folder)
        header.append(newMenu(shelf.types, folder))
        items.before(overview.panel, overview.recent)
      }
      q = new URLSearchParams(location.search)
      clearPreviews()
      shown.clear()
      items.replaceChildren()
      if (overview) { overview.reset(); overview.show(r) }
    }
    total = r.total
    items.append(...r.items.filter(a => !shown.has(a.id) && shown.add(a.id)).map(item)) // a list that moved between two askings may repeat one
    tally()
  }
  if (folder) page.classList.add('project')
  // Search is available while the server is still reading the first page.
  const header = $('header', { className: 'gallery-heading' }, toggle(), h1, count, find, layout, make)
  showLayout()
  h1.textContent = heading()
  make.hidden = more.hidden = empty.hidden = true
  fill(page, cover(), header, problem, items, more, empty)
  fill(main, page)
  return load(true)
}

// ---- backup and static publishing

// Copy only on a user gesture. When clipboard access is absent or denied,
// leave a keyboard-selectable version, and never claim a failed copy worked.
export function copyText(label, text) {
  let reset
  const copy = $('button', { type: 'button', textContent: label, onclick: async () => {
    const value = typeof text === 'function' ? text() : text
    try {
      await navigator.clipboard.writeText(value)
      clearTimeout(reset)
      copy.textContent = 'Copied'
      reset = setTimeout(() => { copy.textContent = label }, 1800)
    } catch {
      if (!copy.isConnected) return
      const area = $('textarea', { rows: 2, value, readOnly: true, ariaLabel: label + ' manually' })
      copy.replaceWith(area)
      area.focus()
      area.select()
    }
  } })
  return copy
}

const commandRow = (text, title) => $('div', { className: 'command-row' },
  $('code', { textContent: text, title }), copyText('Copy', text))

function backups() {
  const dlg = $('dialog', { className: 'dialog transport-dialog' })
  fill(dlg,
    $('h3', { textContent: 'Fleet backups' }),
    $('p', {}, $('strong', { textContent: 'These archives are unencrypted.' }),
      ' They include private conversations, personal data and the signing key. Check the configured destinations before making a copy.'),
    $('h4', { textContent: 'List existing copies' }), commandRow('canvi backup list', 'List copies on your configured machines'),
    $('h4', { textContent: 'Make a copy' }), commandRow('canvi backup', 'Run on a machine with your fleet configuration'),
    $('p', { className: 'dim', textContent: 'Each configured machine keeps ten recent archives. Copying a live store can miss changes. Use the separate encrypted recovery procedure for production.' }),
    $('p', { className: 'dim', textContent: 'Review ~/.config/canvi/fleet for your destinations. Restore to a separate folder with canvi backup restore MACHINE BACKUP.' }),
    $('div', { className: 'row' }, $('span', { className: 'grow' }), $('button', { className: 'go', textContent: 'Done', onclick: () => dlg.close() })))
  dlg.addEventListener('close', () => dlg.remove())
  document.body.append(dlg)
  dlg.showModal()
}

route()

// Shared with the on-demand artifact viewer.
export { $, keep, fill, main, me, fresh, api, ago, at, reads, serve, go, nav, toggle, DOTS, closeMenu, drawSide, filing, commandRow, backups }
