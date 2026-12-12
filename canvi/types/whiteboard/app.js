(async () => {
  const $ = id => document.getElementById(id)
  const [db, user] = await Promise.all(['db', 'user'].map(n => claude.use(n)))
  if (!db) return void document.body.append('Open this whiteboard in Canvi.')
  const view = $('view'), world = $('world'), col = db.collection('shapes')
  const can = ['interact', 'edit', 'owner'].includes((await user.me()).role)
  const shapes = new Map(), versions = new Map(), els = new Map()
  const colors = { yellow: '#fde68a', blue: '#bfdbfe', green: '#bbf7d0', pink: '#fbcfe8', gray: '#e7e5e4', white: '#fff' }
  const hints = {
    select: matchMedia('(pointer: coarse), (max-width: 600px)').matches
      ? 'Pinch to zoom, drag to move, double-tap to write.'
      : 'Drag to move, double-click to write, drag a corner to resize.',
    pen: 'Draw with one finger. Pinch with two to zoom.',
    eraser: 'Tap or drag across ink to erase whole strokes.',
    frame: 'Drag a rectangle around the shapes you want to move together.',
  }
  let zoom = 1, px = 40, py = 40, sel, from, gesture, mode = 'select'
  const warn = () => { draw(); $('hint').textContent = 'Some changes could not be saved. Check the board and retry.' }
  const update = (id, patch, v = versions.get(id)) => col.doc(id).update(patch, v).catch(warn)
  const svg = (name, attrs = {}) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    return el
  }
  const place = (el, s) => Object.assign(el.style, {
    left: s.x + 'px', top: s.y + 'px', width: (s.w || 180) + 'px', height: s.h ? s.h + 'px' : '',
  })
  function ink(el, points, fill) {
    let root = el.firstElementChild
    if (!root) {
      root = svg('svg')
      root.append(svg('polyline'), svg('polyline', { class: 'hit' }))
      el.replaceChildren(root)
    }
    root.style.color = Object.hasOwn(colors, fill) ? colors[fill] : colors.white
    const coords = (points.length === 1 ? points.concat(points) : points).join(' ')
    if (root.firstChild.getAttribute('points') !== coords) {
      for (const path of root.children) path.setAttribute('points', coords)
    }
  }
  function draw() {
    for (const [id, el] of els) {
      if (!shapes.has(id) || shapes.get(id).kind === 'arrow') { el.remove(); els.delete(id) }
    }
    for (const [id, s] of shapes) {
      if (s.kind === 'arrow') continue
      let el = els.get(id)
      if (!el) {
        el = document.createElement('div')
        el.dataset.canviId = id
        world.append(el)
        els.set(id, el)
      }
      if (el.isContentEditable || gesture?.moving?.has(id)) continue
      const bg = Object.hasOwn(colors, s.fill) ? s.fill : s.kind === 'box' ? 'white' : 'yellow'
      el.className = 'shape ' + s.kind + (['box', 'note'].includes(s.kind) ? ' ' + bg : '')
      place(el, s)
      if (s.kind === 'stroke') {
        ink(el, s.points, s.fill)
        if (gesture?.erased?.has(id)) el.classList.add('erasing')
      } else if (el.firstElementChild || el.textContent !== (s.text || '')) el.textContent = s.text || ''
    }
    arrows()
    if (!shapes.has(sel)) sel = null
    if (!shapes.has(from)) from = null
    highlight()
  }
  const box = id => {
    const e = els.get(id)
    return e && { x: e.offsetLeft, y: e.offsetTop, w: e.offsetWidth, h: e.offsetHeight }
  }
  function arrows() {
    const mid = b => [b.x + b.w / 2, b.y + b.h / 2]
    const edge = (b, [tx, ty]) => {
      const [cx, cy] = mid(b), dx = tx - cx, dy = ty - cy, k = Math.min(b.w / 2 / Math.abs(dx || 1e-9), b.h / 2 / Math.abs(dy || 1e-9))
      return [cx + dx * k, cy + dy * k]
    }
    const lines = []
    for (const [id, s] of shapes) {
      if (s.kind !== 'arrow') continue
      const a = box(s.from), b = box(s.to)
      if (!a || !b) continue
      const [x1, y1] = edge(a, mid(b)), [x2, y2] = edge(b, mid(a))
      const g = svg('g', { 'data-canvi-id': id, class: id === sel ? 'sel' : '' })
      g.append(svg('line', { x1, y1, x2, y2 }), svg('path', { d: 'M' + x1 + ' ' + y1 + 'L' + x2 + ' ' + y2 }))
      if (s.text) {
        const label = svg('text', { x: (x1 + x2) / 2, y: (y1 + y2) / 2 })
        label.textContent = s.text
        g.append(label)
      }
      lines.push(g)
    }
    $('lines').replaceChildren(...lines)
  }
  function highlight() {
    for (const e of world.querySelectorAll('[data-canvi-id]')) {
      e.classList.toggle('sel', e.dataset.canviId === sel)
      e.classList.toggle('from', e.dataset.canviId === from)
    }
    $('label').hidden = !['frame', 'arrow'].includes(shapes.get(sel)?.kind)
    $('del').disabled = !sel
    $('arrow').setAttribute('aria-pressed', !!from)
  }
  function select(id, tool = 'select') {
    sel = id
    mode = view.dataset.tool = tool
    from = null
    $('editor').hidden = true
    for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === mode)
    $('hint').textContent = can ? hints[mode] : 'View only'
    highlight()
  }
  function edit(id) {
    const s = shapes.get(id), v = versions.get(id)
    if (!can || mode !== 'select' || !s || s.kind === 'stroke') return
    if (s.kind === 'frame' || s.kind === 'arrow') {
      $('editor').hidden = false
      $('name').value = s.text || ''
      $('name').select()
      $('editor').onsubmit = e => {
        e.preventDefault()
        $('editor').hidden = true
        update(id, { text: $('name').value.trim() }, v)
      }
      return
    }
    const el = els.get(id)
    el.contentEditable = 'plaintext-only'
    el.focus()
    el.onblur = () => {
      el.removeAttribute('contenteditable')
      const text = el.innerText.trim()
      if (text !== (s.text || '')) update(id, { text }, v)
      else draw()
    }
  }
  async function remove(ids) {
    const connections = [], removed = new Set()
    for (const [id, s] of shapes) {
      if (s.kind === 'arrow' && !ids.has(id) && (ids.has(s.from) || ids.has(s.to))) {
        connections.push({ id, from: s.from, to: s.to, version: versions.get(id) })
      }
    }
    await Promise.all([...ids].map(async ([id, version]) => {
      try {
        await col.doc(id).delete(version)
        removed.add(id)
      } catch { warn() }
    }))
    for (const edge of connections) {
      if (removed.has(edge.from) || removed.has(edge.to)) col.doc(edge.id).delete(edge.version).catch(warn)
    }
  }
  const deleteSelected = () => {
    if (!can || !sel) return
    remove(new Map([[sel, versions.get(sel)]]))
    select(null)
  }
  $('tools').hidden = !can
  for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => select(null, b.dataset.mode)
  for (const b of document.querySelectorAll('[data-add]')) b.onclick = () => {
    select(null)
    col.add({
      kind: b.dataset.add, text: b.dataset.add === 'text' ? 'Text' : '', fill: b.dataset.add === 'note' ? $('fill').value : 'white',
      x: Math.round((view.clientWidth / 2 - px) / zoom - 90 + shapes.size % 5 * 24), y: Math.round((view.clientHeight / 2 - py) / zoom - 50 + shapes.size % 5 * 24), w: 180,
    }).catch(warn)
  }
  $('arrow').onclick = () => {
    from = els.has(sel) && sel
    $('hint').textContent = from ? 'Choose the shape the arrow points to.' : 'Select a shape first, then press Arrow.'
    highlight()
  }
  $('fill').onchange = e => ['stroke', 'box', 'note'].includes(shapes.get(sel)?.kind) && update(sel, { fill: e.target.value })
  $('del').onclick = deleteSelected
  $('fit').onclick = fit
  $('label').onclick = () => edit(sel)
  view.ondblclick = e => edit(e.target.closest('[data-canvi-id]')?.dataset.canviId)
  addEventListener('keydown', e => {
    if (e.target.isContentEditable) return void (e.key === 'Escape' && e.target.blur())
    if (e.key === 'Escape') { cancel(); select(null); return }
    if (e.target.closest?.('input, select, button')) return
    if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected()
    if (e.key === 'Enter') edit(sel)
  })

  function point(e) {
    const r = view.getBoundingClientRect()
    return [Math.round((e.clientX - r.left - px) / zoom), Math.round((e.clientY - r.top - py) / zoom)]
  }
  function rectangle(points) {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1])
    const x = Math.min(...xs), y = Math.min(...ys)
    return { x, y, w: Math.max(1, Math.max(...xs) - x), h: Math.max(1, Math.max(...ys) - y) }
  }
  function dropShallowestBend(points) {
    let best = Infinity, drop = 1
    for (let i = 1; i < points.length - 1; i++) {
      const [x, y] = points[i], [a, b] = points[i - 1], [c, d] = points[i + 1]
      const area = Math.abs((a - x) * (d - y) - (b - y) * (c - x))
      if (area < best) { best = area; drop = i }
    }
    points.splice(drop, 1)
  }
  function sketch(e) {
    const start = point(e), frame = mode === 'frame', fill = $('fill').value
    const points = [start]
    const draft = document.createElement('div')
    draft.className = frame ? 'shape frame draft' : 'draft'
    world.append(draft)
    const move = m => {
      const next = point(m)
      if (frame) return place(draft, rectangle([start, next]))
      const last = points.at(-1)
      if (last[0] !== next[0] || last[1] !== next[1]) {
        if (points.length === 256) dropShallowestBend(points)
        points.push(next)
      }
      ink(draft, points, fill)
    }
    move(e)
    return { move, cancel: () => draft.remove(), finish(m) {
      move(m)
      draft.remove()
      if (frame) {
        const b = rectangle([start, point(m)])
        if (b.w < 60 || b.h < 40) return
        select(null)
        col.add({ kind: 'frame', ...b, text: 'Frame' }).catch(warn)
      } else {
        const b = rectangle(points)
        col.add({ kind: 'stroke', ...b, fill, points: points.map(([x, y]) => [x - b.x, y - b.y]) }).catch(warn)
      }
    } }
  }
  function erase(e) {
    const erased = new Map()
    let x = e.clientX, y = e.clientY
    const move = m => {
      const dx = m.clientX - x, dy = m.clientY - y
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 5))
      for (let i = 1; i <= steps; i++) {
        for (const hit of document.elementsFromPoint(x + dx * i / steps, y + dy * i / steps)) {
          const el = hit.closest('.stroke'), id = el?.dataset.canviId
          if (!id || erased.has(id) || shapes.get(id)?.kind !== 'stroke') continue
          erased.set(id, versions.get(id))
          el.classList.add('erasing')
        }
      }
      x = m.clientX
      y = m.clientY
    }
    move(e)
    return { erased, move, finish(m) { move(m); remove(erased) } }
  }
  function drag(e, id) {
    const b = box(id), s = shapes.get(id)
    const r = els.get(id)?.getBoundingClientRect()
    const corner = r && id === sel && s.kind !== 'stroke' && e.clientX > r.right - 16 && e.clientY > r.bottom - 16
    const moving = new Map()
    const include = key => moving.set(key, { ...box(key), version: versions.get(key) })
    if (b) include(id)
    if (s.kind === 'frame' && !corner) {
      for (const key of els.keys()) {
        if (shapes.get(key).kind === 'frame') continue
        const item = box(key)
        if (item.x >= b.x && item.y >= b.y && item.x + item.w <= b.x + b.w && item.y + item.h <= b.y + b.h) include(key)
      }
    }
    let moved = false
    return { moving, move(m) {
      const dx = (m.clientX - e.clientX) / zoom, dy = (m.clientY - e.clientY) / zoom
      if (!b || (!moved && Math.hypot(dx, dy) * zoom < 4)) return
      moved = true
      for (const [key, start] of moving) {
        const el = els.get(key)
        if (!el) continue
        if (corner) {
          start.patch = { w: Math.max(60, Math.round(b.w + dx)), h: Math.max(30, Math.round(b.h + dy)) }
          place(el, { ...b, ...start.patch })
        } else {
          start.patch = { x: Math.round(start.x + dx), y: Math.round(start.y + dy) }
          el.style.left = start.patch.x + 'px'
          el.style.top = start.patch.y + 'px'
        }
      }
      arrows()
    }, finish() {
      if (moved) {
        for (const [key, start] of moving) if (start.patch) update(key, start.patch, start.version)
      } else if (from && from !== id && b) col.add({ kind: 'arrow', from, to: id }).catch(warn)
      if ([...moving].some(([key, start]) => start.version !== versions.get(key))) draw()
      select(shapes.has(id) ? id : null)
    } }
  }

  function transform() { world.style.transform = 'translate(' + px + 'px,' + py + 'px) scale(' + zoom + ')' }
  function fit() {
    const bs = [...els.values()].map(e => [e.offsetLeft, e.offsetTop, e.offsetLeft + e.offsetWidth, e.offsetTop + e.offsetHeight])
    if (!bs.length) return
    const x0 = Math.min(...bs.map(b => b[0])), y0 = Math.min(...bs.map(b => b[1])), x1 = Math.max(...bs.map(b => b[2])), y1 = Math.max(...bs.map(b => b[3]))
    zoom = Math.min(1, (view.clientWidth - 80) / (x1 - x0), (view.clientHeight - 80) / (y1 - y0))
    px = (view.clientWidth - (x1 - x0) * zoom) / 2 - x0 * zoom
    py = (view.clientHeight - (y1 - y0) * zoom) / 2 - y0 * zoom
    transform()
  }
  const zoomBy = (k, cx, cy) => {
    const z = Math.min(4, Math.max(0.1, zoom * k))
    px = cx - (cx - px) * (z / zoom)
    py = cy - (cy - py) * (z / zoom)
    zoom = z
    transform()
  }
  view.addEventListener('wheel', e => {
    e.preventDefault()
    if (gesture) return
    const r = view.getBoundingClientRect()
    if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top)
    else { px -= e.deltaX; py -= e.deltaY; transform() }
  }, { passive: false })
  function pan(e) {
    const x0 = e.clientX - px, y0 = e.clientY - py
    select(null)
    return { move(m) { px = m.clientX - x0; py = m.clientY - y0; transform() } }
  }
  const fingers = new Map()
  function grip() {
    const [a, b] = [...fingers.values()], r = view.getBoundingClientRect()
    return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top }
  }
  function cancel() {
    gesture?.cancel?.()
    gesture = null
    draw()
  }
  view.onpointerdown = e => {
    if (e.button !== 0 || e.target.isContentEditable) return
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, e)
      if (fingers.size > 1) return cancel()
    }
    if (gesture) return
    if (e.isTrusted) (mode === 'select' ? e.target : view).setPointerCapture(e.pointerId)
    const id = e.target.closest('[data-canvi-id]')?.dataset.canviId
    if (!can) gesture = pan(e)
    else if (mode === 'eraser') gesture = erase(e)
    else if (mode !== 'select') gesture = sketch(e)
    else gesture = shapes.has(id) ? drag(e, id) : pan(e)
    gesture.pointer = e.pointerId
  }
  addEventListener('pointermove', e => {
    if (fingers.has(e.pointerId)) {
      const before = fingers.size === 2 && grip()
      fingers.set(e.pointerId, e)
      if (before) {
        const now = grip()
        px += now.x - before.x
        py += now.y - before.y
        zoomBy(now.d / before.d, now.x, now.y)
      }
    }
    if (gesture?.pointer === e.pointerId) gesture.move(e)
  })
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, e => {
    fingers.delete(e.pointerId)
    if (gesture?.pointer !== e.pointerId) return
    if (t === 'pointercancel') return cancel()
    const done = gesture
    gesture = null
    done.finish?.(e)
  })
  canvi.pictures = () => [view]
  select(null)
  transform()
  let first = true
  col.onSnapshot(snapshot => {
    shapes.clear()
    versions.clear()
    for (const d of snapshot.docs) {
      const s = d.data()
      if (!s || typeof s !== 'object' || Array.isArray(s)) continue
      if (s.kind === 'stroke' && (!Array.isArray(s.points) || !s.points.length || s.points.length > 256 ||
          !s.points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))) continue
      const known = ['note', 'box', 'text', 'frame', 'stroke', 'arrow'].includes(s.kind)
      shapes.set(d.id, known ? s : { ...s, kind: 'note' })
      versions.set(d.id, d.version)
    }
    draw()
    if (first && shapes.size) fit()
    first = false
  })
})()
