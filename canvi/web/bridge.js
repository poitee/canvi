// The server names its build in every answer. A different name than at first
// means this page is an old copy, and the next move loads the new one.
let build, stale = false
async function api(method, path, body, signal) {
  const res = await fetch('/api' + path, {
    method, signal, headers: { 'X-Canvi': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
  const b = res.headers.get('X-Canvi-Build')
  stale ||= !!build && !!b && b !== build
  build ??= b
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), data, { status: res.status })
  return data
}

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
const reads = (id, view, login, { role = () => 'view', pin } = {}) => {
  const version = pin ? '?v=' + pin : ''
  return {
    sys: { caps: () => view().caps || [] },
    db: {
      get: p => api('GET', at(id, 'd', p)).catch(e => (e.status === 404 ? { id: p.split('/').pop(), v: 0 } : Promise.reject(e))),
      list: p => api('GET', at(id, 'd', p) + '/'),
      set: refuse, update: refuse, delete: refuse,
    },
    artifact: {
      read: async p => {
        const r = await fetch('/api' + at(id, 'f', p) + version)
        if (!r.ok) throw { status: r.status, message: 'no such file' }
        return r.text()
      },
      info: async () => {
        const a = await api('GET', '/a/' + id + version)
        return { id, title: a.title, version: a.head, role: role(), type: a.type || 'page', files: a.files || {} }
      },
      write: refuse, rename: refuse, live: () => {},
    },
    user: { me: () => ({ id: login, name: login.split('@')[0], email: login, role: role(), isOwner: role() === 'owner', canEdit: role() === 'edit' || role() === 'owner' }) },
  }
}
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

export { api, stale, at, reads, serve }
