// Canvi page runtime. The server puts this first in every artifact page.
// A page has no origin and no network; this is its only way out: messages to
// the shell that frames it, which checks what the page declared and what the
// viewer may do, then calls the API.
(() => {
  const off = { use: async () => null }, shot = new URL('shot.js', document.currentScript.src).href
  if (parent === window) return void (window.canvi = window.easel = window.claude = off)

  // The gallery shows each page small and read-only; a page can hide its controls there.
  if (location.search === '?preview') document.documentElement.classList.add('preview'), (document.documentElement.style.overflow = 'hidden')
  let seq = 0
  const pending = new Map(), listeners = new Set()
  const call = (cap, method, ...args) => new Promise((ok, fail) => {
    pending.set(++seq, [ok, fail])
    parent.postMessage({ canvi: 'call', id: seq, cap, method, args }, '*')
  })
  addEventListener('message', e => {
    const m = e.data
    if (e.source !== parent || !m) return
    if (m.canvi === 'reply' && pending.has(m.id)) {
      const [ok, fail] = pending.get(m.id)
      pending.delete(m.id)
      m.error ? fail(Object.assign(new Error(m.error.message), m.error)) : ok(m.result)
    }
    if (m.canvi === 'event') listeners.forEach(f => f(m.event))
    if (m.canvi === 'pick') pick()
    if (m.canvi === 'show') show(m.text)
    if (m.canvi === 'save') save(m.kind)
  })
  const on = (test, fire) => {
    const f = ev => test(ev) && fire(ev)
    listeners.add(f)
    return () => listeners.delete(f)
  }

  // ---- db: documents and collections, shaped like the claude.ai page API
  const rand = () => Math.random().toString(36).slice(2, 12)
  const snap = d => ({ id: d.id, exists: !!d.v, version: d.v || 0, data: () => d.data, metadata: { fromCache: false, hasPendingWrites: false } })
  const under = path => ev => ev.type === 'doc' && (ev.data.path === path || ev.data.path.startsWith(path + '/'))
  function watch(path, get, next) {
    let busy = false, dirty = false, closed = false
    async function refresh() {
      if (busy) { dirty = true; return }
      busy = true
      try {
        const snapshot = await get()
        if (!closed) next(snapshot)
      } finally {
        busy = false
        if (dirty && !closed) { dirty = false; refresh() }
      }
    }
    const stop = on(under(path), refresh)
    refresh()
    return () => { closed = true; stop() }
  }
  const doc = path => {
    const ref = {
      id: path.split('/').pop(), path,
      get: async () => snap(await call('db', 'get', path)),
      set: data => call('db', 'set', path, data).then(() => {}),
      update: (data, version) => call('db', 'update', path, data, version).then(() => {}),
      delete: version => call('db', 'delete', path, version).then(() => {}),
      onSnapshot: next => watch(path, ref.get, next),
      collection: sub => collection(path + '/' + sub),
    }
    return ref
  }
  const tests = {
    '==': (a, b) => a === b, eq: (a, b) => a === b, '!=': (a, b) => a !== b, ne: (a, b) => a !== b,
    '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
    in: (a, b) => b.includes(a), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b),
  }
  const collection = (path, ops = []) => {
    const q = op => collection(path, [...ops, op])
    const ref = {
      path,
      doc: id => doc(path + '/' + (id || rand())),
      add: async data => { const r = ref.doc(); await r.set(data); return r },
      where: (f, op, v) => q(docs => docs.filter(d => tests[op]?.(d.data()?.[f], v))),
      orderBy: (f, dir = 'asc') => q(docs => docs.sort((a, b) => (a.data()[f] > b.data()[f] ? 1 : -1) * (dir === 'desc' ? -1 : 1))),
      limit: n => q(docs => docs.slice(0, n)),
      get: async () => {
        const docs = ops.reduce((d, op) => op(d), (await call('db', 'list', path)).map(snap))
        return { docs, size: docs.length, empty: !docs.length, forEach: f => docs.forEach(f), docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }
      },
      onSnapshot: next => watch(path, ref.get, next),
    }
    return ref
  }

  const api = {
    db: { doc, collection },
    // artifact: the page saves itself. publish(html) replaces the page;
    // write({path: text | null}, {base}) changes files; both make a new version,
    // and are refused if the artifact moved past the version the page has seen.
    artifact: {
      publish: html => call('artifact', 'write', { 'index.html': html }, { reload: true }),
      write: (files, opts) => call('artifact', 'write', files, { base: opts?.base, reload: false }),
      read: path => call('artifact', 'read', path),
      rename: title => call('artifact', 'rename', title),
      info: () => call('artifact', 'info'),
      onVersion: fn => (call('artifact', 'live'), on(ev => ev.type === 'version', fn)),
    },
    user: {
      me: () => call('user', 'me'),
      id: () => call('user', 'me').then(u => u.id),
      name: () => call('user', 'me').then(u => u.name),
      isOwner: () => call('user', 'me').then(u => u.isOwner),
      canEdit: () => call('user', 'me').then(u => u.canEdit),
    },
  }
  api.self = api.artifact
  const caps = Promise.race([call('sys', 'caps'), new Promise(r => setTimeout(r, 10000, []))]).catch(() => [])
  window.canvi = window.easel = window.claude = { use: async name => ((await caps).includes(name) && api[name]) || null }

  // ---- links out: a page cannot navigate anywhere, so the shell offers the link to the viewer
  addEventListener('click', e => {
    const a = e.composedPath().find(n => n.tagName === 'A' && n.href)
    if (!a || e.defaultPrevented || a.isContentEditable || !/^(https?|mailto):/.test(a.href) || a.href.startsWith(location.href.replace(/[^/]*$/, ''))) return
    e.preventDefault()
    parent.postMessage({ canvi: 'open', url: a.href }, '*')
  })

  // ---- save: the shell asks for the page as pictures, or to print it. A page
  // may name what its pictures are: canvi.pictures = kind => [elements].
  async function save(kind) {
    if (kind === 'print') return print()
    try {
      window.htmlToImage || await new Promise((ok, fail) => document.head.append(Object.assign(document.createElement('script'), { src: shot, onload: ok, onerror: () => fail(new Error('the picture maker did not load')) })))
      const root = document.documentElement, pics = [], fontEmbedCSS = await htmlToImage.getFontEmbedCSS(root) // the typefaces, read once for all pictures
      // What shows through an element is the nearest colour behind it.
      const ground = el => {
        for (let n = el; n; n = n.parentElement) {
          const c = getComputedStyle(n).backgroundColor
          if (!/^rgba\(.*, 0\)$|transparent/.test(c)) return c
        }
        return '#fff'
      }
      for (const el of window.canvi.pictures?.(kind) || [document.body]) {
        const all = el === document.body, w = (all ? root.scrollWidth : el.offsetWidth) || 1, h = (all ? root.scrollHeight : el.offsetHeight) || 1
        // Twice the size of the page, less where a phone could not hold the picture.
        const draw = () => htmlToImage.toBlob(el, { width: w, height: h, fontEmbedCSS, backgroundColor: ground(el), pixelRatio: Math.min(2, Math.sqrt(16e6 / (w * h))), style: { margin: 0, transform: 'none', ...(!all && { position: 'static' }) } })
        if (!pics.length && !/Chrom/.test(navigator.userAgent)) await draw() // Safari leaves images out of the first drawing it makes
        pics.push({ blob: await draw(), w })
      }
      parent.postMessage({ canvi: 'saved', pics }, '*')
    } catch (e) {
      parent.postMessage({ canvi: 'saved', error: String(e?.message || e) }, '*')
    }
  }

  // ---- comment anchors: the shell asks for a click target, or to point at one
  const deepest = e => e.composedPath()[0]
  function pick() {
    const style = document.createElement('style')
    style.textContent = '*{cursor:crosshair!important}'
    document.head.append(style)
    addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation(); style.remove()
      const el = deepest(e)
      parent.postMessage({ canvi: 'picked', text: (el.innerText || el.textContent || el.alt || '').trim().slice(0, 120) }, '*')
    }, { capture: true, once: true })
  }
  function show(text) {
    const find = root => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
      let best = null
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (n.shadowRoot) best = find(n.shadowRoot) || best
        if ((n.innerText || '').trim().startsWith(text)) best = n
      }
      return best
    }
    const el = text && find(document.body)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const old = el.style.outline
    el.style.outline = '3px solid #f59e0b'
    setTimeout(() => (el.style.outline = old), 1600)
  }
})()
