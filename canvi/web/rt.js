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
    if (m.canvi === 'pick') pick(m.kind, m.query, m.id)
    if (m.canvi === 'marks') display(m.marks, m.revision)
    if (m.canvi === 'show') show(m.anchor)
    if (m.canvi === 'save') save(m.kind, m.marks, m.revision)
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
  // A frame move may change many documents. Keep at most one read in flight
  // per subscription, with one trailing read for changes during that read.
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
  async function save(kind, marks, revision) {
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
        const draw = () => htmlToImage.toCanvas(el, { width: w, height: h, fontEmbedCSS, backgroundColor: ground(el), pixelRatio: Math.min(2, Math.sqrt(16e6 / (w * h))), style: { margin: 0, transform: 'none', ...(!all && { position: 'static' }) } })
        if (!pics.length && !/Chrom/.test(navigator.userAgent)) await draw() // Safari leaves images out of the first drawing it makes
        const canvas = await draw()
        if (marks?.length) {
          const g = canvas.getContext('2d'), r = el.getBoundingClientRect()
          g.scale(canvas.width / (all ? w : r.width), canvas.height / (all ? h : r.height))
          g.translate(-r.left, -r.top)
          invalidate()
          paint(g, marks, revision, el)
          if (!layer) invalidate()
        }
        pics.push({ blob: await new Promise(ok => canvas.toBlob(ok)), w })
      }
      parent.postMessage({ canvi: 'saved', pics }, '*')
    } catch (e) {
      parent.postMessage({ canvi: 'saved', error: String(e?.message || e) }, '*')
    }
  }

  // ---- comment anchors. Geometry belongs to the target's local bounds.
  // Prefer the application's stable identity over labels or incidental DOM ids.
  const label = el => (el.innerText || el.alt || el.getAttribute('aria-label') || '').trim().slice(0, 120)
  const key = el => el.dataset.canviId ? '@' + el.dataset.canviId : el.id ? '#' + el.id : ''
  const target = el => el.closest('[data-canvi-id]') || el.closest('[id]') || el

  // Build each index at most once per layout, even with many open threads.
  // A wrapper and its one matching child count as a single text target.
  let objects, labels
  function index(byID) {
    const matches = new Map()
    for (const el of document.querySelectorAll(byID ? '[data-canvi-id],[id]' : 'body *')) {
      const name = byID ? key(el) : label(el)
      if (!name || !el.getClientRects().length) continue
      const prev = matches.get(name)
      matches.set(name, prev === undefined || (!byID && prev?.contains(el)) ? el : null)
    }
    return matches
  }
  function locate(a, revision) {
    if (a.object === 'page') return a.revision === revision ? document.body : null
    if (a.object) return (objects ??= index(true)).get(a.object)
    return (labels ??= index(false)).get(a.text)
  }
  function invalidate() {
    objects = labels = null
    if (layer) schedule()
  }

  function paint(g, marks, revision, picture) {
    const stale = []
    for (const [i, a] of marks.entries()) {
      const el = locate(a, revision), r = el?.getBoundingClientRect()
      if (!r?.width || !r.height) { stale.push(i); continue }
      if (picture && !picture.contains(el)) continue
      const points = a.points.map(([x, y]) => [r.left + x * r.width, r.top + y * r.height])
      g.beginPath()
      if (a.kind === 'pin') {
        g.arc(...points[0], 8, 0, 2 * Math.PI)
        g.fillStyle = '#d94620'
        g.fill()
        g.strokeStyle = 'white'
        g.lineWidth = 2
      } else {
        g.moveTo(...points[0])
        for (const point of points) g.lineTo(...point)
        g.lineCap = g.lineJoin = 'round'
        g.strokeStyle = 'rgba(255, 187, 0, .55)'
        g.lineWidth = 14
      }
      g.stroke()
    }
    return stale
  }

  // Outside the body so edits, ordinary pictures and serialized pages stay clean.
  // Watch only while there are visible marks. Batch layout reads once per frame.
  let layer, visible = [], version, pendingDraw, lastStale, picking, stroke
  const changes = new MutationObserver(invalidate), sizes = new ResizeObserver(invalidate)
  function schedule() {
    if (!pendingDraw) pendingDraw = requestAnimationFrame(redraw)
  }
  function redraw() {
    pendingDraw = null
    if (!layer) return
    const g = layer.getContext('2d')
    if (layer.width !== innerWidth || layer.height !== innerHeight) {
      layer.width = innerWidth
      layer.height = innerHeight
    } else g.clearRect(0, 0, innerWidth, innerHeight)
    const stale = paint(g, visible, version)
    if (stroke) paint(g, [stroke], version)
    if (String(stale) !== lastStale) {
      lastStale = String(stale)
      parent.postMessage({ canvi: 'stale', indices: stale }, '*')
    }
  }
  function display(marks, revision) {
    invalidate()
    visible = marks
    version = revision
    lastStale = null
    if (!document.body) return // the frame load event sends the marks again
    if (!visible.length && !picking) {
      layer?.remove()
      layer = null
      changes.disconnect()
      sizes.disconnect()
      removeEventListener('scroll', schedule, true)
      removeEventListener('resize', invalidate)
      return
    }
    if (!layer) {
      layer = document.createElement('canvas')
      layer.setAttribute('aria-hidden', 'true')
      layer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:2147483647;pointer-events:none;touch-action:none;cursor:crosshair'
      document.documentElement.append(layer)
      changes.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
      sizes.observe(document.body)
      addEventListener('scroll', schedule, true)
      addEventListener('resize', invalidate)
    }
    schedule()
  }

  addEventListener('beforeprint', () => { if (layer) layer.style.display = 'none' })
  addEventListener('afterprint', () => { if (layer) layer.style.display = '' })

  function pick(kind, query, id) {
    picking?.abort()
    picking = stroke = null
    if (layer) layer.style.pointerEvents = 'none'
    if (!kind) return display(visible, version)
    const finish = (anchor, error) => {
      pick()
      parent.postMessage({ canvi: 'picked', id, anchor, error }, '*')
    }
    const make = el => {
      const text = label(el), object = key(el) || (el === document.body || !text ? 'page' : '')
      return { kind, object, text: object === 'page' ? 'Page' : text || object.slice(1), points: [], revision: version }
    }
    if (query) {
      invalidate()
      const el = locate(query.startsWith('#') ? { object: query } : { text: query })
      if (!el) return finish(null, true)
      const a = make(el.closest('[data-canvi-id]') || el)
      if (!locate(a, version)) return finish(null, true)
      a.points.push([.5, .5])
      return finish(a)
    }
    picking = new AbortController()
    display(visible, version)
    layer.style.pointerEvents = 'auto'
    const listen = (name, fn) => addEventListener(name, fn, { capture: true, signal: picking.signal })
    listen('keydown', e => { if (e.key === 'Escape') finish() })
    listen('pointercancel', () => finish())
    let bounds, pointer
    function sample(e) {
      const { left, top, width, height } = bounds
      const point = e.detail === 0 && e.type === 'click' ? [.5, .5] : [(e.clientX - left) / width, (e.clientY - top) / height]
      const pts = stroke.points
      if (pts.length >= 256) stroke.points = pts.filter((_, i) => i % 2 === 0)
      stroke.points.push(point.map(v => Math.round(v * 10000) / 10000))
      schedule()
    }
    listen(kind === 'pin' ? 'click' : 'pointerdown', e => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (stroke) return
      const el = e.target === layer ? document.elementsFromPoint(e.clientX, e.clientY).find(n => n !== layer) : e.target
      stroke = make(target(el || document.body))
      bounds = locate(stroke, version)?.getBoundingClientRect()
      if (!bounds?.width || !bounds.height) return finish(null, true)
      sample(e)
      if (kind === 'pin') return finish(stroke)
      pointer = e.pointerId
      layer.setPointerCapture(pointer)
    })
    listen('pointermove', e => { if (stroke && pointer === e.pointerId) sample(e) })
    listen('pointerup', e => {
      if (!stroke || pointer !== e.pointerId) return
      sample(e)
      finish(stroke)
    })
  }

  function show(a) {
    // Text-only anchors from the CLI and older pages used a text prefix,
    // including inside design artboards.
    function legacy(root) {
      let found
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) found = legacy(el.shadowRoot) || found
        if (el.innerText?.trim().startsWith(a.text)) found = el
      }
      return found
    }
    invalidate()
    const el = a.kind ? locate(a, version) : a.text && legacy(document.body)
    if (!layer) invalidate()
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.animate([{ outline: '3px solid #f59e0b' }, { outline: '3px solid transparent' }], 1600)
  }
})()
