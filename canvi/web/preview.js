const frame = document.querySelector('iframe')
const cfg = JSON.parse(frame.dataset.view), caps = cfg.caps
const version = '?v=' + cfg.v
const at = (kind, p) => {
  if (typeof p !== 'string' || !p.split('/').every(s => /^[A-Za-z0-9_~:@+-][A-Za-z0-9_.~:@+ -]*$/.test(s))) throw { status: 400, message: 'bad path' }
  return `/api/a/${cfg.id}/${kind}/${p}`
}
const get = async path => {
  const r = await fetch(path), d = await r.json().catch(() => ({}))
  if (!r.ok) throw { status: r.status, message: d.error || r.statusText }
  return d
}
const refuse = async () => { throw { status: 403, message: 'this view is read-only' } }
const bridge = {
  sys: { caps: () => caps },
  db: {
    get: p => get(at('d', p)).catch(e => e.status === 404 ? { id: p.split('/').pop(), v: 0 } : Promise.reject(e)),
    list: p => get(at('d', p) + '/'), set: refuse, update: refuse, delete: refuse,
  },
  artifact: {
    read: async p => {
      const r = await fetch(at('f', p) + version)
      if (!r.ok) throw { status: r.status, message: 'no such file' }
      return r.text()
    },
    info: async () => {
      const a = await get('/api/a/' + cfg.id)
      return { id: cfg.id, title: a.title, version: cfg.v, role: 'view', type: a.type || 'page', files: cfg.files || {} }
    },
    write: refuse, rename: refuse, live: () => {},
  },
  user: { me: () => ({ id: cfg.login, name: cfg.login.split('@')[0], email: cfg.login, role: 'view', isOwner: false, canEdit: false }) },
}
const codes = { 409: 'conflict', 403: 'not_writer', 404: 'not_found', 400: 'invalid_content' }
addEventListener('message', async e => {
  const m = e.data
  if (e.source !== frame.contentWindow || !m || m.canvi !== 'call') return
  const reply = r => frame.contentWindow?.postMessage({ canvi: 'reply', id: m.id, ...r }, '*')
  const fn = Object.hasOwn(bridge, m.cap) && Object.hasOwn(bridge[m.cap], m.method) ? bridge[m.cap][m.method] : null
  if (!fn || (m.cap !== 'sys' && !caps.includes(m.cap))) return reply({ error: { code: 'not_declared', message: `this page did not declare ${m.cap}` } })
  if (m.cap === 'db' && !/^[A-Za-z0-9]/.test(String(m.args?.[0]))) return reply({ error: { code: 'read_only_path', message: 'pages cannot touch system collections' } })
  try { reply({ result: await fn(...[].concat(m.args)) }) }
  catch (err) { reply({ error: { code: codes[err.status] || 'unavailable', message: err.message || String(err), head: err.head } }) }
})
frame.src = cfg.src
