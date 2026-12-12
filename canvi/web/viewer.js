import { $, fill, main, me, fresh, api, ago, at, reads, serve, go, nav, workStyle, toggle, DOTS, closeMenu, drawSide, filing, commandRow, backups, copyText } from './shell.js'

// A PDF with one JPEG to a page, at the size the page had on screen (96 to the inch).
function pdf(pages) {
  const out = [], at = []
  let pos = 0
  const put = (...xs) => xs.forEach(x => (out.push(x), (pos += x.size ?? x.length)))
  const obj = (n, dict, ...stream) => ((at[n] = pos), put(`${n} 0 obj\n${dict}\n`, ...stream, 'endobj\n'))
  put('%PDF-1.4\n')
  obj(1, '<</Type/Catalog/Pages 2 0 R>>')
  obj(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => 3 + 3 * i + ' 0 R').join(' ')}]>>`)
  pages.forEach((p, i) => {
    const n = 3 + 3 * i, k = Math.min(.75, 14400 / p.w, 14400 / (p.w * p.py / p.px)) // no side of a PDF page may pass 200 inches
    const W = (p.w * k).toFixed(2), H = (p.w * p.py / p.px * k).toFixed(2), draw = `q ${W} 0 0 ${H} 0 0 cm /I Do Q`
    obj(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Contents ${n + 1} 0 R/Resources<</XObject<</I ${n + 2} 0 R>>>>>>`)
    obj(n + 1, `<</Length ${draw.length}>>`, `stream\n${draw}\nendstream\n`)
    obj(n + 2, `<</Type/XObject/Subtype/Image/Width ${p.px}/Height ${p.py}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${p.blob.size}>>`, 'stream\n', p.blob, '\nendstream\n')
  })
  const xref = pos
  put(`xref\n0 ${at.length}\n0000000000 65535 f \n${at.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size ${at.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`)
  return new Blob(out, { type: 'application/pdf' })
}

// ---- viewer

export async function viewer(a, onLeave) {
  const id = a.id
  const params = new URLSearchParams(location.search)
  let target = params.get('comment')
  const dialogs = new Set()
  let view, versions = [], threads = [], seen = 0, live = false, railOpen = !!target, railMode = 'comments', anchor, picking, pickID = 0, here = [], link = '', saving
  let machines = [], chats = [], chatSession = null, chatUnread = 0
  const own = new Set() // versions this page wrote without asking for a reload
  const canEdit = () => a.role === 'edit' || a.role === 'owner'
  const frame = $('iframe', { className: 'frame', sandbox: 'allow-scripts allow-forms allow-modals allow-downloads', allow: 'fullscreen', title: a.title, onload: () => frame.src && fresh === id && (frame.blur(), frame.focus()) }) // once its page is in it, not while it is still blank
  // The title is built once so that a redraw of the bar never interrupts typing in it.
  const title = $('input', { className: 'title', 'aria-label': 'Title', onchange: async () => {
    if (title.value.trim()) await api('PATCH', '/a/' + id, { title: title.value.trim() })
    title.blur()
    drawSide(id)
  } })
  const tools = $('span', { className: 'tools' }), note = $('span'), rail = $('aside', { className: 'rail' })
  const more = $('button', { className: 'quiet icon more', title: 'Menu', ariaExpanded: 'false', innerHTML: DOTS, onclick: () => {
    if (more.ariaExpanded === 'true') return closeMenu()
    more.parentNode.classList.add('open')
    more.ariaExpanded = 'true'
  } })
  const escape = e => {
    if (e.key !== 'Escape') return
    const pop = tools.querySelector('details[open]')
    if (pop) {
      pop.open = false
      pop.querySelector('summary').focus()
    } else if (more.ariaExpanded === 'true') {
      closeMenu()
      more.focus()
    }
  }
  fill(main, $('header', { className: 'top', onkeydown: escape }, toggle(), title, more, tools, note), $('div', { className: 'stage' }, frame, rail))

  const load = async v => {
    view = await api('GET', `/a/${id}/view` + (v ? '?v=' + v : ''))
    if (picking) pick()
    seen = view.v
    live = false
    frame.src = view.src
    versions = await api('GET', `/a/${id}/v`)
    drawBar()
  }
  const loadThreads = async () => {
    threads = (await api('GET', `/a/${id}/d/_comments/`)).filter(x => Array.isArray(x.data?.msgs)).sort((x, y) => x.data.resolved - y.data.resolved || (x.time < y.time ? 1 : -1))
    drawBar()
    drawRail()
  }
  const post = msg => frame.contentWindow?.postMessage(msg, '*')

  // Only the geometry and a locator cross into the page, never a thread or
  // its messages. Treat a page's pick and a stored anchor as untrusted alike.
  function mark(a) {
    if (!['pin', 'highlight'].includes(a?.kind) || !Number.isSafeInteger(a.revision) || a.revision < 1 ||
        typeof a.object !== 'string' || a.object.length > 256 || typeof a.text !== 'string' || a.text.length > 120 ||
        !Array.isArray(a.points) || !a.points.length || a.points.length > 256 ||
        !Array.from(a.points).every(p => Array.isArray(p) && p.length === 2 && [p[0], p[1]].every(v => Number.isFinite(v) && Math.abs(v) <= 10000))) return
    return { kind: a.kind, revision: a.revision, object: a.object, text: a.text, points: a.points.map(([x, y]) => [x, y]) }
  }
  // No need to give a page the original caption when a stable key suffices.
  const locator = a => a.object ? { ...a, text: '' } : a
  const openMarks = () => threads.filter(t => !t.data.resolved).map(t => mark(t.data.anchor)).filter(Boolean).map(locator)
  function syncMarks() {
    const show = railOpen && railMode === 'comments'
    if (!show && picking) { picking = null; hint.textContent = ''; post({ canvi: 'pick' }) }
    post({ canvi: 'marks', revision: view?.v, marks: show ? [...(anchor ? [locator(anchor)] : []), ...openMarks()] : [] })
  }
  frame.addEventListener('load', syncMarks)
  const box = $('textarea', { placeholder: 'Add a comment…', rows: 2 })
  const hint = $('span', { className: 'dim', role: 'status' })
  function pick(kind, query) {
    picking = kind
    hint.textContent = kind === 'highlight' ? 'Drag over the page to highlight.' : kind ? 'Select a spot on the page.' : ''
    post({ canvi: 'pick', kind, query, id: ++pickID })
    drawRail()
  }

  rail.addEventListener('keydown', e => { if (picking && e.key === 'Escape') pick() })

  // In the viewer the page may also write, as far as the viewer's own role allows.
  const bridge = reads(id, () => view, () => a.role)
  Object.assign(bridge.db, {
    set: (p, data) => api('PUT', at(id, 'd', p), data),
    update: (p, data, version) => api('PATCH', at(id, 'd', p), data, version),
    delete: (p, version) => api('DELETE', at(id, 'd', p), null, version),
  })
  Object.assign(bridge.artifact, {
    write: async (files, opt = {}) => {
      const r = await api('POST', `/a/${id}/v?base=${opt.base ?? seen}`, { files })
      seen = r.version.n
      if (!opt.reload) own.add(seen)
      return { version: seen, files: r.version.files }
    },
    rename: async title => void (await api('PATCH', '/a/' + id, { title: String(title).trim().slice(0, 200) || a.title })),
    live: () => void (live = true),
  })
  const unserve = serve(frame, bridge, m => {
    if (m.canvi === 'open' && /^(https?|mailto):/.test(m.url)) return (link = String(m.url).slice(0, 2000)), drawBar()
    if (m.canvi === 'saved') return saved(m)
    if (m.canvi === 'stale' && Array.isArray(m.indices)) {
      const warnings = rail.querySelectorAll('.stale')
      const missing = new Set(m.indices.slice(0, warnings.length))
      warnings.forEach((el, i) => { el.hidden = !missing.has(i) })
    }
    if (m.canvi === 'picked' && picking && m.id === pickID) {
      const result = mark(m.anchor)
      const valid = result?.kind === picking && result.revision === view.v
      if (valid) anchor = result
      hint.textContent = m.error || (m.anchor && !valid) ? 'No unique target. Try the exact text or a unique #id.' : ''
      picking = null
      drawRail()
      box.focus()
    }
  })

  const events = new EventSource(`/api/events?a=${id}&here`)
  events.onmessage = async e => {
    const ev = JSON.parse(e.data)
    if (ev.type === 'delete') return go('/')
    if (ev.type === 'here') return (here = ev.data.filter(l => l !== me.login)), drawBar()
    if (ev.type === 'doc' && ev.data.path.startsWith('_comments/')) return loadThreads()
    if (ev.type === 'doc' && ev.data.path.startsWith('_chats/')) {
      if (!(railOpen && railMode === 'chat')) { chatUnread++; drawBar() }
      return loadChat(false)
    }
    if (ev.type === 'doc') return post({ canvi: 'event', event: ev })
    const was = a.title
    a = await api('GET', '/a/' + id)
    if (!frame.isConnected) return
    if (a.title !== was || ev.type === 'meta') drawSide(id, null, a.folder) // renamed, from here or by its own page
    if (ev.type !== 'version') return drawBar()
    versions = await api('GET', `/a/${id}/v`)
    drawBar()
    if (view.v !== view.head) return // looking at an old version: leave it alone
    view.head = view.v = a.head
    syncMarks()
    if (live) post({ canvi: 'event', event: ev })
    else if (!own.has(a.head)) load()
  }
  onLeave(() => {
    for (const dlg of dialogs) dlg.close()
    events.close()
    unserve()
  })

  function drawBar() {
    if (!view) return // an event can arrive before the first load has finished
    const old = view.v !== a.head
    document.title = a.title + ' · Canvi'
    const last = versions[0]?.actor?.host
    if (document.activeElement !== title) Object.assign(title, { value: a.title, size: Math.max(4, a.title.length), readOnly: !canEdit() })
    fill(tools,
      $('select', { title: 'Versions', onchange: e => load(+e.target.value === a.head ? 0 : +e.target.value) },
        versions.map(v => $('option', { value: v.n, selected: v.n === view.v, textContent: `v${v.n} · ${ago(v.time)} · ${v.actor?.host || String(v.by).split('@')[0]}${v.msg ? ' · ' + v.msg : ''}` }))),
      old && canEdit() && $('button', { textContent: 'Restore this version', onclick: async () => {
        await api('POST', `/a/${id}/v?base=${a.head}&from=${view.v}&msg=${encodeURIComponent('Restored v' + view.v)}`)
        load()
      } }),
      $('span', { className: 'grow' }),
      here.map(l => $('span', { className: 'who', title: l + ' is here', textContent: l[0].toUpperCase() })),
      last && $('span', { className: 'dim', textContent: 'last published from ' + last }),
      $('details', { className: 'pop' }, $('summary', { textContent: saving ? 'Saving…' : 'Save' }),
        $('div', { className: 'sheet menu' }, ['PNG', 'PDF', 'Print'].map(k => $('button', { textContent: k, disabled: !!saving, onclick: () => saveAs(k.toLowerCase()) })),
          threads.some(t => !t.data.resolved && mark(t.data.anchor)) && $('button', { textContent: 'PNG with annotations', disabled: !!saving, onclick: () => saveAs('annotated') }),
          !a.type && $('a', { href: `/api/a/${id}/f/index.html?v=${view.v}`, download: fileName() + '.html', textContent: 'HTML' }))),
      a.role === 'owner' && filing(a, b => ((a = b), drawBar(), drawSide(id, null, b.folder)), a.archived ? 'Archived' : a.folder || 'Move'),
      $('details', { className: 'pop transport' }, $('summary', { textContent: 'Export' }),
        $('div', { className: 'sheet menu' },
          ['doc', 'sheet', 'whiteboard'].includes(a.type) && $('button', { textContent: 'Portable copy', disabled: old, title: old ? 'Open the current version first' : 'Review current content', onclick: portable }),
          a.role === 'owner' && !a.archived && $('button', { textContent: 'Experiments', disabled: old, onclick: () => dataTool('Experiments') }),
          a.role === 'owner' && !a.archived && ['whiteboard', 'sheet'].includes(a.type) && $('button', { textContent: 'Refresh from data', disabled: old, onclick: () => dataTool('Refresh from data') }),
          $('button', { textContent: 'Tailnet backup', onclick: backups }),
          (!a.type || ['doc', 'sheet'].includes(a.type)) && $('button', { textContent: 'Static site publishing', onclick: publishSite }))),
      $('button', { textContent: 'Backlinks', onclick: backlinks }),
      a.type === 'whiteboard' && ['owner', 'writer', 'reviewer'].includes(a.role) &&
        $('button', { textContent: 'Review', ariaHasPopup: 'dialog', onclick: () => reviewNote() }),
        $('button', { className: railOpen && railMode === 'chat' ? 'on' : '', textContent: `Chat ${chatUnread || ''}`, hidden: !canEdit(), onclick: () => { const show = !(railOpen && railMode === 'chat'); railOpen = show; railMode = 'chat'; if (show) { chatUnread = 0; loadChat() }; drawBar(); drawRail() } }),
      $('button', { className: railOpen && railMode === 'comments' ? 'on' : '', textContent: `Comments ${threads.filter(t => !t.data.resolved).length || ''}`, onclick: () => { railOpen = !(railOpen && railMode === 'comments'); railMode = 'comments'; drawBar(); drawRail() } }),
      a.role === 'owner' && $('button', { className: 'go', textContent: 'Share', onclick: share }))
    // A page cannot open links itself. The viewer sees where one leads, then decides.
    fill(note,
      link && $('div', { className: 'linkbar' }, $('span', { className: 'dim', textContent: 'This page links to' }),
        $('a', { href: link, target: '_blank', rel: 'noopener noreferrer', textContent: link, onclick: () => setTimeout(() => ((link = ''), drawBar())) }),
        $('button', { textContent: 'Dismiss', onclick: () => ((link = ''), drawBar()) })))
  }

  // ---- save: the page draws itself as pictures; this side makes the file.
  // A page answers only a question that was asked, and whatever it sends is
  // decoded and drawn again here, so what is saved is a picture and nothing else.
  const fileName = () => a.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'canvi'
  const download = (blob, name) => {
    const link = $('a', { href: URL.createObjectURL(blob), download: name })
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  }
  function saveAs(kind) {
    post(kind === 'annotated' ? { canvi: 'save', kind: 'png', marks: openMarks(), revision: view.v } : { canvi: 'save', kind })
    if (kind === 'print') return drawBar()
    clearTimeout(saving?.timer)
    saving = { kind, timer: setTimeout(() => saved({ error: 'the page did not answer' }), 90000) }
    drawBar()
  }
  async function saved(m) {
    if (!saving) return
    const { kind, timer } = saving
    clearTimeout(timer)
    try {
      if (m.error || !Array.isArray(m.pics) || !m.pics.length || !m.pics.every(p => p?.blob instanceof Blob && p.blob.size < 1e8)) throw new Error(String(m.error || 'the page sent no picture').slice(0, 200))
      const pages = []
      for (const p of m.pics.slice(0, 200)) {
        const img = await createImageBitmap(p.blob), c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }), g = c.getContext('2d')
        if (kind === 'pdf') (g.fillStyle = '#fff'), g.fillRect(0, 0, c.width, c.height) // a JPEG has no see-through
        g.drawImage(img, 0, 0)
        pages.push({ px: c.width, py: c.height, w: Math.min(Math.max(+p.w || c.width, 16), 16384), blob: await new Promise(ok => c.toBlob(ok, kind === 'pdf' ? 'image/jpeg' : 'image/png', .92)) })
      }
      if (kind === 'pdf') download(pdf(pages), fileName() + '.pdf')
      else pages.forEach((p, i) => download(p.blob, fileName() + (kind === 'annotated' ? '-annotated' : '') + (pages.length > 1 ? '-' + (i + 1) : '') + '.png'))
    } catch (e) {
      alert('Could not save this: ' + e.message)
    }
    saving = null
    drawBar()
  }

  // ---- comments: documents in the _comments collection
  const save = (t, data) => api('PUT', `/a/${id}/d/_comments/${t.id}`, data, t.v ?? 0).catch(e => alert(e.message))
  const say = text => ({ by: me.login, text, time: new Date().toISOString() })
  // Drafts live only in this viewer. Reuse fields by stable ID, even if a new
  // message changes the order of the threads.
  const replies = new Map(), composers = new Map()
  const query = $('input', { placeholder: 'Exact text or #id', ariaLabel: 'Pin by exact text or element ID', maxLength: 120 })
  async function voice(id) {
    const { dlg, body } = inspect(id ? 'Voice annotation' : 'Record feedback')
    const mark = anchor, caption = box.value
    try {
      const [module] = await Promise.all([import('./voice.js'), workStyle()])
      if (!dlg.open) return
      if (id) return await module.play(a, id, dlg, body)
      module.record(a, mark, caption, dlg, body, () => {
        if (box.value === caption) box.value = ''
        if (anchor === mark) anchor = null
        drawRail()
      })
    } catch { body.textContent = 'Voice tools unavailable. You can still type your feedback.' }
  }
  async function relatedReviews(thread) {
    const { dlg, body } = inspect('Related reviews')
    const q = new URLSearchParams({ artifact: id, comment: thread.id })
    let turn = 0
    async function show(offset = 0) {
      const mine = ++turn
      q.set('offset', offset)
      try {
        const list = await api('GET', '/me/inbox?' + q)
        if (!dlg.open || mine !== turn) return
        fill(body, $('p', { className: 'dim', textContent: list.items.length ?
          'Only participants can open each review. The shared comment stays unchanged.' :
          'No current reviews are available to you for this comment.' }),
          list.items.map(item => $('p', {}, $('button', { 'data-review': item.review,
            textContent: [item.writer, item.state, item.objective || item.review].join(' · '),
            onclick: () => { dlg.close(); reviewNote(item.review) } }))),
          offset > 0 && $('button', { textContent: 'Previous', onclick: () => show(offset - 24) }),
          list.more && $('button', { textContent: 'More reviews', onclick: () => show(offset + 24) }))
      } catch { fill(body, 'Could not check related reviews. Reopen the comment and try again.') }
    }
    return show()
  }
  async function askAbout(mark, text, thread) {
    const { dlg, body } = inspect('Ask about a selection')
    dlg.classList.add('note-review')
    try {
      const [{ ask }] = await Promise.all([import('./ask.js'), workStyle()])
      if (!dlg.open) return
      ask(a, mark, text, body, request => {
        dlg.close()
        box.value = request
        anchor = mark
        drawRail()
        box.focus()
      }, rid => { dlg.close(); reviewNote(rid) }, thread && { id: thread.id, revision: thread.v, time: thread.time })
    } catch { body.textContent = 'Could not open the selection tools.' }
  }
  function drawCommentsRail() {
    const canComment = ['comment', 'interact', 'edit', 'owner'].includes(a.role)
    const warning = () => $('span', { className: 'stale', hidden: true, role: 'status', textContent: 'Stale anchor · Target missing or ambiguous. Place a new mark to follow up.' })
    const caption = a => (a.kind === 'pin' ? 'Pin' : 'Highlight') + ' · v' + a.revision
    const draft = $('div', { className: 'thread' },
      anchor && $('div', { className: 'row' }, $('span', { className: 'dim grow', textContent: caption(anchor) }),
        $('button', { textContent: 'Remove', onclick: () => { anchor = null; pick() } })),
      anchor && $('blockquote', { textContent: anchor.text }),
      anchor && warning(),
      anchor && !picking && $('button', { textContent: 'Record feedback', onclick: () => voice() }),
      box,
      picking ? $('button', { textContent: 'Cancel', onclick: () => pick() }) :
        $('div', { className: 'row' },
          $('button', { textContent: anchor ? 'Pick again' : 'Point at something', title: 'Place a pin', onclick: () => pick('pin') }),
          $('button', { textContent: 'Highlight', onclick: () => pick('highlight') })),
      !picking && $('form', { className: 'row', onsubmit: e => {
        e.preventDefault()
        if (query.value.trim()) pick('pin', query.value.trim())
      } }, query, $('button', { textContent: 'Pin' })),
      hint,
      !picking && (anchor || a.type === 'whiteboard') && $('button', { textContent: 'Ask about selection', onclick: () => askAbout(anchor, box.value) }),
      $('button', { className: 'go', textContent: 'Comment', disabled: !!picking, onclick: async () => {
        if (!box.value.trim()) return
        const tid = Math.random().toString(36).slice(2, 12)
        const saved = await save({ id: tid }, { anchor: anchor || undefined, msgs: [say(box.value.trim())], resolved: false })
        if (saved) {
          anchor = null
          box.value = hint.textContent = ''
          drawRail()
        }
      } }))
    fill(rail, canComment ? draft : $('div', { className: 'thread dim', textContent: 'Comments are read-only for your role.' }),
      threads.map(t => {
        const d = t.data
        const reply = replies.get(t.id) || $('input', { placeholder: 'Reply…', ariaLabel: 'Reply' })
        replies.set(t.id, reply)
        const loc = mark(d.anchor)
        const state = { requested: 'Waiting for the agent’s machine', delivered: 'Sent to the agent', failed: 'The agent’s machine could not deliver this. Send it again.' }[d.agent]
        return $('div', { className: 'thread' + (d.resolved ? ' done' : '') + (t.id === target ? ' linked' : ''), tabIndex: -1 },
          loc && $('span', { className: 'dim', textContent: caption(loc) }),
          typeof d.anchor?.text === 'string' && $('button', { className: 'locate', title: 'Show in page', textContent: d.anchor.text,
            onclick: () => post({ canvi: 'show', anchor: loc ? locator(loc) : { text: d.anchor.text } }) }),
          loc && !d.resolved && warning(),
          d.anchor?.voice === t.id && $('button', { textContent: 'Voice annotation', onclick: () => voice(t.id) }),
          d.msgs.map(m => $('p', {}, $('b', { textContent: (m.agent ? 'Agent via ' : '') + String(m.by).split('@')[0] + ' ' }), String(m.text))),
          loc && canComment && !d.resolved && $('button', { textContent: 'Ask about this', onclick: () => askAbout(loc, d.msgs.at(-1).text, t) }),
          loc?.object.startsWith('@') && a.type === 'whiteboard' && ['owner', 'writer', 'reviewer'].includes(a.role) &&
            $('button', { textContent: 'Related reviews', onclick: () => relatedReviews(t) }),
          state && $('span', { className: 'dim', textContent: state }),
          canComment && !d.resolved && d.agent !== 'requested' && $('form', { className: 'row', onsubmit: async e => {
            e.preventDefault()
            const text = reply.value.trim()
            if (!text || reply.readOnly) return
            reply.readOnly = true
            try {
              if (await save(t, { ...d, msgs: [...d.msgs, say(text)] })) reply.value = ''
            } finally { reply.readOnly = false }
          } }, reply, $('button', { textContent: 'Reply' })),
          canComment && $('div', { className: 'row' },
            $('button', { textContent: d.resolved ? 'Reopen' : 'Resolve', onclick: () => save(t, { ...d, resolved: !d.resolved, agent: d.agent === 'requested' ? undefined : d.agent }) }),
            $('span', { className: 'grow' }),
            !d.resolved && canEdit() && $('button', { className: 'go', textContent: 'Send to agent', disabled: d.agent === 'requested' || !a.subs?.at(-1)?.by, title: a.subs?.at(-1)?.by ? '' : 'No agent session has published this artifact', onclick: () => save(t, { ...d, agent: 'requested' }) })))
      }))
  }

  // ---- machine chat: persistent owner-private sessions on the artifact
  const closeRail = () => { railOpen = false; drawBar(); drawRail() }
  async function loadChat(pickLatest = false) {
    if (!canEdit()) return
    ;[machines, chats] = await Promise.all([api('GET', '/machines'), api('GET', `/a/${id}/chat/`).catch(e => (e.status === 403 ? [] : Promise.reject(e)))])
    chats.sort((a, b) => b.time.localeCompare(a.time))
    if (pickLatest && (!chatSession || !chats.some(t => t.id === chatSession))) chatSession = chats[0]?.id || null
    drawBar(); drawRail()
  }
  function drawRail() {
    syncMarks()
    rail.hidden = !railOpen
    rail.classList.toggle('chat', railMode === 'chat')
    if (!railOpen) return
    const active = document.activeElement
    const selection = rail.contains(active) && active.matches('input, textarea') &&
      [active.selectionStart, active.selectionEnd, active.selectionDirection]
    if (railMode === 'comments') drawCommentsRail()
    else drawChatRail()
    if (selection && rail.contains(active)) {
      active.focus({ preventScroll: true })
      active.setSelectionRange(...selection)
    }
  }
  function drawChatRail() {
    const current = chats.find(t => t.id === chatSession)
    const key = current?.id || ''
    const box = composers.get(key) || $('textarea', { className: 'agent-composer', rows: 3 })
    composers.set(key, box)
    box.placeholder = current ? 'Ask this machine…' : 'What should your agent do?'
    box.disabled = !current && !machines.length
    const send = async () => {
      const text = box.value.trim()
      if (!text) return
      const now = new Date().toISOString()
      try {
        if (current) {
          if (current.data.agent === 'requested') return
          await api('PUT', `/a/${id}/d/_chats/${current.id}`, { ...current.data, agent: 'requested', error: '', msgs: [...current.data.msgs, { by: me.login, text, time: now }] }, current.v)
        } else {
          const host = rail.querySelector('.machine-select')?.value
          if (!host) return
          const sid = Math.random().toString(36).slice(2, 12)
          const title = text.replace(/\s+/g, ' ').slice(0, 80)
          await api('PUT', `/a/${id}/d/_chats/${sid}`, { host, owner: me.login, title, agent: 'requested', msgs: [{ by: me.login, text, time: now }] }, 0)
          if (!chatSession) chatSession = sid
        }
        if (box.value.trim() === text) box.value = ''
        chatUnread = 0
        await loadChat()
      } catch (e) { alert('Could not send: ' + e.message) }
    }
    box.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send() } }
    const session = current?.data
    const state = { requested: `Waiting for ${session?.host || 'the machine'}`, delivered: `Connected to ${session?.host}`, failed: 'Delivery failed' }[session?.agent]
    fill(rail,
      $('div', { className: 'rail-head' }, $('div', {}, $('b', { textContent: 'Agent chat' }), $('span', { className: 'dim', textContent: current ? (session.thread ? 'Dedicated session · ready for another prompt' : 'Starting a dedicated T3 session') : 'A new session on one of your machines' })), $('button', { className: 'quiet icon', title: 'Close chat', textContent: '×', onclick: closeRail })),
      $('div', { className: 'chat-switch' },
        $('select', { 'aria-label': 'Chat session', onchange: e => { chatSession = e.target.value || null; drawRail() } },
          $('option', { value: '', textContent: 'New chat…', selected: !current }),
          chats.map(t => $('option', { value: t.id, textContent: t.data.title, selected: t.id === chatSession }))),
        $('span', { className: 'dim', textContent: machines.length ? `${machines.length} online` : 'No machines online', title: machines.map(m => m.host).join(', ') })),
      current && $('div', { className: 'chat-history' }, session.msgs.map(m => $('div', { className: 'chat-msg' + (m.agent ? ' agent' : '') },
        $('div', { className: 'chat-by', textContent: m.agent ? 'Agent' : 'You', title: m.time }),
        $('div', { className: 'chat-text', textContent: m.text }))),
        state && $('div', { className: 'chat-status' + (session.agent === 'failed' ? ' error' : ''), textContent: state }),
        session.error && $('div', { className: 'chat-error', textContent: session.error }),
        session.agent === 'requested' && $('button', { textContent: 'Stop waiting', title: 'Stop retries. A prompt already sent may still arrive.', onclick: () => api('PUT', `/a/${id}/d/_chats/${current.id}`, { ...session, agent: 'failed', error: 'Stopped waiting. Check for an existing reply before resending.' }, current.v).then(() => loadChat()).catch(e => alert(e.message)) }),
        session.agent === 'failed' && $('button', { textContent: 'Try delivery again', onclick: () => api('PUT', `/a/${id}/d/_chats/${current.id}`, { ...session, agent: 'requested', error: '' }, current.v).then(() => loadChat()).catch(e => alert(e.message)) })),
      !current && $('div', { className: 'chat-new' },
        $('label', { textContent: 'Machine' }),
        $('select', { className: 'machine-select', 'aria-label': 'Machine' }, machines.map(m => $('option', { value: m.host, textContent: m.host }))),
        !machines.length && $('p', { className: 'dim', textContent: 'No online machines. Run `canvi node --project DIR` on a machine with T3 to make it available.' }),
        $('p', { className: 'dim', textContent: 'This starts a dedicated T3 thread on the selected machine. Your prompt and its replies stay on this artifact.' })),
      $('div', { className: 'chat-compose' }, box,
        $('div', { className: 'row' }, $('span', { className: 'dim grow', textContent: 'Ctrl/⌘ + Enter to send' }), $('button', { className: 'go', textContent: current ? 'Send to ' + session.host : 'Start chat', disabled: current?.data.agent === 'requested' || (!current && !machines.length), onclick: send }))))
  }

  // Both views are requested explicitly. A long-lived tab never approves a
  // different copy just because someone edited the artifact in the meantime.
  function inspect(title) {
    const body = $('div', { className: 'inspect', textContent: 'Loading…' })
    const dlg = $('dialog', { className: 'dialog transport-dialog', ariaLabel: title },
      $('div', { className: 'row' }, $('h3', { className: 'grow', textContent: title }),
        $('button', { className: 'quiet', textContent: 'Close', onclick: () => dlg.close() })), body)
    dialogs.add(dlg)
    document.body.append(dlg)
    dlg.showModal()
    // A background tab may defer the native close event. Drop sensitive
    // text, release any microphone and stop waits as soon as open clears.
    const closed = new MutationObserver(() => {
      if (dlg.open) return
      closed.disconnect()
      dialogs.delete(dlg)
      dlg.dispatchEvent(new Event('canvi:dismiss'))
      dlg.remove()
    })
    closed.observe(dlg, { attributes: true, attributeFilter: ['open'] })
    return { body, dlg }
  }

  async function dataTool(title) {
    const { dlg, body } = inspect(title)
    dlg.classList.add('note-review')
    try {
      if (title === 'Experiments') {
        const [{ experiment }] = await Promise.all([import('./experiment.js'), workStyle()])
        if (dlg.open) experiment(a, dlg, body)
      } else {
        const [{ refresh }] = await Promise.all([import('./refresh.js'), workStyle()])
        if (dlg.open) await refresh(a, body)
      }
    } catch { body.textContent = 'Could not load the data tools.' }
  }

  async function showComment(origin, dlg) {
    // Stay in this viewer so following a review does not discard drafts.
    await loadThreads()
    if (!dlg.open) return false
    if (!threads.some(t => t.id === origin.id && (t.threadStart || t.time) === origin.created)) return false
    target = origin.id
    const url = new URL(location.href)
    url.searchParams.delete('review')
    url.searchParams.set('comment', target)
    history.replaceState(history.state, '', url)
    railMode = 'comments'
    railOpen = true
    dlg.close()
    drawBar()
    drawRail()
    rail.querySelector('.linked')?.focus()
    return true
  }

  async function reviewNote(rid) {
    const { dlg, body } = inspect(a.type === 'whiteboard' ? 'Review note' : 'Review')
    dlg.addEventListener('canvi:dismiss', () => {
      if (!frame.isConnected || !params.has('review') || location.pathname !== '/a/' + id) return
      const url = new URL(location.href)
      if (url.searchParams.get('review') === params.get('review')) {
        url.searchParams.delete('review')
        history.replaceState(history.state, '', url)
      }
    })
    dlg.classList.add('note-review')
    try {
      const [{ review }] = await Promise.all([import('./review.js'), workStyle()])
      if (dlg.open) review(a, dlg, body, events, rid, showComment)
    } catch {
      body.textContent = 'Could not load the review tools. Reload the board to try again.'
    }
  }

  function backlinks() {
    const { body, dlg } = inspect('Backlinks')
    async function read(offset) {
      try {
        const r = await api('GET', '/a/' + id + '/backlinks?offset=' + offset)
        fill(body, $('p', { textContent: 'Active items you can open that link here.' }),
          $('nav', { className: 'menu' }, r.items.map(t => $('a', { href: '/a/' + t.id,
            onclick: e => { dlg.close(); nav(e) } }, $('span', { textContent: t.title }), $('span', { className: 'dim', textContent: t.id })))),
          !r.items.length && $('p', { textContent: 'No backlinks found.' }),
          r.partial && $('p', { className: 'dim', textContent: 'Some content was too large or could not be read.' }),
          (offset || r.more) && $('div', { className: 'row' },
            $('button', { textContent: 'Previous', disabled: offset === 0, onclick: () => read(offset - 50) }),
            $('button', { textContent: 'Next', disabled: !r.more, onclick: () => read(offset + 50) })))
      } catch (e) { body.textContent = e.message }
    }
    read(0)
  }

  async function portable() {
    const { body, dlg } = inspect('Review portable copy')
    const read = () => api('GET', '/a/' + id + '/portable')
    try {
      const p = await read()
      const name = { md: 'Markdown', json: 'Sheet JSON', canvas: 'JSON Canvas' }[p.format]
      const save = $('button', { className: 'go', disabled: true, textContent: 'Download .' + p.format, onclick: async () => {
        save.disabled = true
        try {
          const current = await read()
          if (!dlg.open) return
          if (current.digest !== p.digest) return fill(body, $('p', { textContent: 'This copy changed. Close and reopen the preview to review the latest content.' }))
          download(new Blob([p.content], { type: 'application/octet-stream' }), id + '-' + p.digest.slice(0, 12) + '.' + p.format)
          dlg.close()
        } catch (e) { body.textContent = e.message }
      } })
      fill(body,
        $('b', { textContent: name + ' · ' + a.title }),
        $('p', { textContent: 'Current content only. This copy leaves out history, sharing, comments and chats. It cannot restore Canvi.' }),
        p.warnings.map(textContent => $('p', { className: 'dim', textContent })),
        $('pre', { tabIndex: 0, textContent: p.content }),
        $('label', { className: 'check' }, $('input', { type: 'checkbox', onchange: e => { save.disabled = !e.target.checked } }), 'I checked this copy for sensitive information.'),
        $('div', { className: 'row' }, $('span', { className: 'dim grow', textContent: 'Local download only' }), save))
    } catch (e) { body.textContent = e.message }
  }

  // ---- static site publishing: export here, deploy explicitly with your own credentials
  function publishSite() {
    const dlg = $('dialog', { className: 'dialog transport-dialog' })
    const typed = a.type === 'doc' || a.type === 'sheet'
    fill(dlg,
      $('h3', { textContent: 'Publish a static site' }),
      $('p', { textContent: typed ? `This exports ${a.type === 'doc' ? 'the document and its media' : 'the current sheet and formulas'} as a read-only site, with no Canvi API or login required.` : 'Download the exact files of this page, ready for any static host.' }),
      $('a', { className: 'go download-site', href: `/api/a/${id}/site.zip?v=${view.v}`, download: `${fileName()}-v${view.v}.zip`, textContent: `Download site.zip · v${view.v}` }),
      $('h4', { textContent: 'GitHub Pages' }),
      $('p', { className: 'dim', textContent: 'With gh authenticated on your machine. Only the chosen Pages branch is updated; nothing is force-pushed.' }),
      commandRow(`canvi site github ${id} --repo OWNER/REPO`, 'Publish this artifact with your GitHub account'),
      $('h4', { textContent: 'Cloudflare Pages' }),
      commandRow(`canvi site export ${id} --dir site`, 'Download this static site into a folder'),
      commandRow('npx wrangler pages deploy site --project-name PROJECT', 'Deploy the exported folder with your Cloudflare account'),
      $('h4', { textContent: 'Netlify or another host' }),
      $('p', { className: 'dim', textContent: 'Unzip the download and drop the folder on Netlify Drop, or serve it with any static web server. Version history and agent chat remain in Canvi.' }),
      $('div', { className: 'row' }, $('span', { className: 'grow' }), $('button', { textContent: 'Done', onclick: () => dlg.close() })))
    dlg.addEventListener('close', () => dlg.remove())
    document.body.append(dlg)
    dlg.showModal()
  }

  // ---- sharing: the owner sets tailnet-wide access and per-person roles
  function share() {
    const dlg = $('dialog', { className: 'dialog' })
    const patch = async body => ((a = await api('PATCH', '/a/' + id, body)), draw())
    const roles = (value, onchange) => $('select', { onchange }, ['view', 'comment', 'interact', 'edit', 'writer', 'reviewer'].map(r => $('option', { value: r, textContent: r === 'writer' ? 'writer (proposals only)' : r, selected: r === value })))
    const draw = () => {
      const who = $('input', { placeholder: 'tailnet login (email)' }), as = roles('view')
      fill(dlg,
        $('h3', { textContent: `Share “${a.title}”` }),
        $('label', { className: 'row' }, 'Everyone on the tailnet', $('span', { className: 'grow' }),
          $('select', { onchange: e => patch({ access: e.target.value }) },
            $('option', { value: 'private', textContent: 'no access', selected: a.access === 'private' }),
            $('option', { value: 'tailnet', textContent: 'can view', selected: a.access === 'tailnet' }))),
        $('div', { className: 'row' }, $('span', { className: 'hush', textContent: a.owner }), $('span', { className: 'grow' }), $('span', { className: 'dim', textContent: 'owner' })),
        Object.entries(a.grants || {}).map(([login, r]) => $('div', { className: 'row' }, $('span', { className: 'hush', textContent: login }), $('span', { className: 'grow' }),
          roles(r, e => patch({ grants: { [login]: e.target.value } })),
          $('button', { textContent: 'Remove', onclick: () => patch({ grants: { [login]: null } }) }))),
        $('div', { className: 'row' }, who, as, $('button', { className: 'go', textContent: 'Add', onclick: () => who.value.trim() && patch({ grants: { [who.value.trim()]: as.value } }) })),
        $('div', { className: 'row' }, $('input', { className: 'hush', value: a.url, readOnly: true }), copyText('Copy link', a.url)),
        $('div', { className: 'row' }, $('span', { className: 'grow' }), $('button', { textContent: 'Done', onclick: () => dlg.close() })))
    }
    draw()
    dlg.addEventListener('close', () => (dlg.remove(), drawBar()))
    document.body.append(dlg)
    dlg.showModal()
  }

  await load()
  if (!frame.isConnected) return
  await loadThreads()
  if (!frame.isConnected) return
  canEdit() && await loadChat(true)
  if (target) rail.querySelector('.linked')?.focus()
  if (params.has('review') && frame.isConnected) reviewNote(params.get('review'))
}
