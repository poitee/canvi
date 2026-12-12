import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export async function qualityTests({ test, canvi, file, idOf, http, url, browser, noteFixture }) {
  const writer = 'writer@test', reviewer = 'reader@test'
  const queue = (id, user, ...args) => JSON.parse(canvi(['inbox', '--artifact', id, ...args], { user }))
  await test('queue: actions and expiry follow each participant without exposing drafts', async () => {
    const f = noteFixture(), a = f.start()
    const assigned = queue(f.id, writer, '--attention').items[0]
    assert.equal(assigned.role, 'writer')
    assert.equal(assigned.next, 'propose')
    assert.equal(assigned.expires, a.expires)
    assert.equal(queue(f.id, reviewer).items[0].next, undefined)
    const r = f.propose(a)
    assert.equal(queue(f.id, reviewer).items[0].next, 'feedback')
    assert.equal(queue(f.id).items[0].next, 'inspect')
    assert.equal(queue(f.id).items[0].round, 1)
    const feedback = op => canvi(['review', op, f.id, r.id, 'Private feedback', '--at', r.digest])
    feedback('ask')
    assert.equal(queue(f.id, writer).items[0].next, 'reply')
    feedback('changes')
    const change = queue(f.id, writer, '--reviews', '--since', '2000-01-01T00:00:00Z')
    assert.equal(change.items.length, 1)
    assert.equal(change.items[0].next, 'revise')
    assert.doesNotMatch(JSON.stringify(change), /Private feedback|Wait for the next drill|Start with the pilot group|digest|messages|rationale/)
    assert.deepEqual(queue(f.id, 'other@test').items, [])
    canvi(['doc', 'update', f.id, f.target, '{"text":"Manual edit"}'])
    assert.equal(queue(f.id).items[0].next, 'restart')
    assert.equal(queue(f.id, writer).items[0].next, undefined)
  })

  await test('queue: a bounded page detects movement and revocation before continuing', async () => {
    const f = noteFixture(), a = f.start(), b = f.start()
    const one = queue(f.id, writer, '--limit', '1')
    assert.equal(one.items.length, 1)
    assert.equal(one.total, 2)
    assert.equal(one.needsMe, 2)
    assert.equal(one.more, true)
    assert.ok(one.snapshot)
    const rest = ['inbox', '--artifact', f.id, '--limit', '1', '--offset', '1', '--snapshot', one.snapshot]
    const two = JSON.parse(canvi(rest, { user: writer }))
    assert.equal(two.more, false)
    assert.deepEqual(new Set([one.items[0].review, two.items[0].review]), new Set([a.id, b.id]))
    assert.match(canvi(rest, { user: reviewer, fails: true }), /HTTP 409/)
    f.propose(a)
    assert.match(canvi(rest, { user: writer, fails: true }), /HTTP 409/)
    const fresh = queue(f.id, writer, '--limit', '1')
    canvi(['share', f.id, '--revoke', writer])
    assert.match(canvi([...rest.slice(0,-1), fresh.snapshot], { user: writer, fails: true }), /HTTP 409/)
    assert.equal(queue(f.id, writer).total, 0)
    for (const q of ['limit=0', 'limit=25', 'offset=-1', 'artifact=a&artifact=b', 'reviews=false', 'attention=2']) {
      assert.equal((await http('GET', '/api/me/inbox?' + q)).status, 400, q)
    }
  })

  await test('queue: project links, needs me, and narrow screens keep their scope', async () => {
    const f = noteFixture(), folder = 'Pilot & launch'
    canvi(['mv', f.id, folder])
    const r = f.start()
    const hidden = noteFixture().start()
    const p = await browser.open(url + '/?inbox=1&folder=' + encodeURIComponent(folder) + '&attention=1', { 'X-Dev-User': writer })
    try {
      await p.resize(360, 660)
      await p.waitFor("document.querySelector('.inbox-entry[href*=\"" + r.id + "\"]')")
      assert.equal(await p.eval("document.querySelector('[aria-label=Project]').value"), folder)
      assert.equal(await p.eval("document.querySelector('[aria-label=Show]').value"), '1')
      assert.equal(await p.eval("document.querySelectorAll('.inbox-entry').length"), 1)
      assert.doesNotMatch(await p.eval("document.querySelector('.inbox-items').textContent"), new RegExp(hidden.id))
      assert.match(await p.eval("document.querySelector('.inbox-entry').textContent"), /Propose|Write a proposal/)
      assert.ok(await p.eval("document.querySelector('.work-page').scrollWidth <= document.querySelector('.work-page').clientWidth"))
      await p.eval("(() => { const s = document.querySelector('[aria-label=Show]'); s.value='reviews'; s.dispatchEvent(new Event('change')) })()")
      await p.waitFor("location.search.includes('reviews=1') && document.querySelector('.inbox-entry')")
      assert.equal(await p.eval("new URLSearchParams(location.search).get('folder')"), folder)
      await p.eval("history.back()")
      await p.waitFor("document.querySelector('[aria-label=Show]')?.value==='1' && !!document.querySelector('.inbox-entry')")
      assert.equal(await p.eval("document.querySelectorAll('.inbox-entry').length"), 1)
    } finally { await p.close() }
  })

  await test('queue: page changes are explained before the user can mark unseen items caught up', async () => {
    const f = noteFixture(), folder = 'Long queue'
    canvi(['mv', f.id, folder])
    const requests = Array.from({ length: 25 }, () => f.start())
    const p = await browser.open(url + '/?inbox=1&folder=' + encodeURIComponent(folder))
    const more = "document.querySelector('.inbox-page > button')"
    const seen = "[...document.querySelectorAll('button')].find(el=>el.textContent==='Mark caught up')"
    try {
      await p.waitFor("document.querySelectorAll('.inbox-entry').length===24")
      assert.ok(await p.eval(seen + '.disabled'))
      canvi(['review', 'revoke', f.id, requests.at(-1).id])
      await p.eval(more + '.click()')
      await p.waitFor("document.querySelector('.inbox-status').textContent.includes('inbox changed')")
      assert.equal(await p.eval("document.querySelectorAll('.inbox-entry').length"), 0)
      assert.ok(await p.eval(seen + '.hidden'))
      await p.eval("document.querySelector('.inbox-page header button:last-child').click()")
      await p.waitFor("document.querySelectorAll('.inbox-entry').length===24")
      await p.eval(more + '.click()')
      await p.waitFor("document.querySelectorAll('.inbox-entry').length===25")
      assert.equal(await p.eval(seen + '.disabled'), false)
      await p.eval(seen + '.click()')
      await p.waitFor("document.querySelectorAll('.inbox-entry').length===24")
      assert.equal(await p.eval("document.querySelectorAll('.inbox-entry[href*=\"review=\"]').length"), 24)
    } finally { await p.close() }
  })

  await test('writer: a text-only proposal preserves all fields and requires the right login and revision', async () => {
    const f = noteFixture()
    const original = { ...f.before, extras: { note: 'unchanged', font: 14 }, tags: ['draft'], locked: false }
    canvi(['doc', 'set', f.id, f.target, JSON.stringify(original)])
    const review = f.start()
    const args = ['review', 'propose', f.id, review.id, '--text', 'Ready on Friday', '--if', String(review.base), '--why', 'Leave a full day.']
    for (const user of ['', reviewer, 'other@test']) {
      assert.match(canvi(args, { user, fails: true }), /HTTP (403|404)/)
    }
    assert.match(canvi([...args, 'ignored.json'], { user: writer, fails: true }), /SOURCE|text/)
    const first = JSON.parse(canvi(args, { user: writer }))
    assert.deepEqual(first.after, { ...original, text: 'Ready on Friday' })
    assert.deepEqual(f.get().data, original)
    assert.deepEqual(JSON.parse(canvi(args, { user: writer })), first)
    const revise = ['review', 'revise', f.id, review.id, '--text', 'Ready on Monday', '--if', String(review.base), '--at', first.digest]
    assert.match(canvi(revise, { user: writer, fails: true }), /HTTP 409/)
    canvi(['review', 'changes', f.id, first.id, 'Avoid Fridays.', '--at', first.digest])
    const second = JSON.parse(canvi(revise, { user: writer }))
    assert.deepEqual(second.after, { ...original, text: 'Ready on Monday' })
    assert.deepEqual(JSON.parse(canvi(revise, { user: writer })), second)
    assert.notEqual(second.digest, first.digest)
    assert.match(canvi(['review', 'apply', f.id, first.id, '--approve', first.digest], { fails: true }), /HTTP 403/)
    assert.deepEqual(f.get().data, original)
    canvi(['review', 'apply', f.id, second.id, '--approve', second.digest])
    assert.deepEqual(f.get().data, second.after)
    const fresh = f.start()
    const submit = data => http('POST', '/api/a/' + f.id + '/reviews/' + fresh.id + '/propose', {
      headers: { 'X-Dev-User': writer }, body: JSON.stringify({ base: fresh.base, ...data }),
    })
    for (const data of [{ noteText: '  ' }, { noteText: 'x', after: original }, { noteText: 'x'.repeat(65536) }]) {
      assert.equal((await submit(data)).status, 400)
    }
    canvi(['doc', 'update', f.id, f.target, '{"text":"human change"}'])
    assert.equal((await submit({ noteText: 'stale' })).status, 409)
    assert.equal(f.get().data.text, 'human change')
  })

  await test('writer: compose, preview, refresh and revise privately in a narrow browser', async () => {
    const f = noteFixture(), review = f.start()
    const p = await f.open(review, writer)
    const box = "document.querySelector('[aria-label=\"Proposed text\"]')"
    const submit = "document.querySelector('.writer-proposal button[type=submit]')"
    const type = async value => p.eval("(() => {const box=" + box + ";box.value=" + JSON.stringify(value) + ";box.dispatchEvent(new Event('input'))})()")
    try {
      await p.resize(360, 720)
      await p.waitFor("document.querySelector('.note-review .review-paper')")
      assert.equal(await p.eval(box + '?.value'), f.before.text)
      assert.equal(await p.eval(submit + '.disabled'), true)
      await type('Move to <b>Friday</b>.')
      assert.equal(await p.eval("document.querySelector('.writer-preview .review-paper').textContent"), 'Move to <b>Friday</b>.')
      assert.equal(await p.eval("!!document.querySelector('.writer-preview .review-paper b')"), false)
      await p.eval("[...document.querySelectorAll('.note-review button')].find(b=>b.textContent==='Refresh').click()")
      await p.waitFor(box + "?.value==='Move to <b>Friday</b>.'")
      await p.eval(submit + '.click()')
      await p.waitFor("document.querySelectorAll('.note-review .review-cards .review-paper').length===2")
      assert.equal(await p.eval("!!document.querySelector('.writer-proposal')"), false)
      const first = JSON.parse(canvi(['review', 'show', f.id, review.id]))
      assert.deepEqual(first.after, { ...f.before, text: 'Move to <b>Friday</b>.' })
      assert.deepEqual(f.get().data, f.before)
      canvi(['review', 'changes', f.id, review.id, 'Prefer Monday', '--at', first.digest])
      await p.waitFor("document.querySelector('.note-review').textContent.includes('an update')")
      await p.eval("[...document.querySelectorAll('.note-review button')].find(b=>b.textContent==='Refresh').click()")
      await p.waitFor(submit + "?.textContent==='Submit revision'")
      assert.equal(await p.eval(box + '.value'), 'Move to <b>Friday</b>.')
      await type('Move to Monday.')
      assert.ok(await p.eval("document.querySelector('.note-review').scrollWidth <= document.querySelector('.note-review').clientWidth"))
      await p.eval(submit + '.click()')
      await p.waitFor("document.querySelector('.note-review').textContent.includes('Proposal 2')")
      assert.equal(f.get().v, 1)
      const next = JSON.parse(canvi(['review', 'show', f.id, review.id]))
      assert.deepEqual(next.after, { ...f.before, text: 'Move to Monday.' })
      assert.equal(next.history.length, 1)
      assert.deepEqual(await p.eval("Object.values(localStorage).filter(x=>x.includes('Friday') || x.includes('Monday'))"), [])
    } finally { await p.close() }
  })

  const meta = async id => (await http('GET', '/api/a/' + id)).json()
  const publish = (name, ...args) => idOf(canvi(['publish', file(name + '.html', '<title>' + name + '</title>one'), ...args]))
  const refused = args => canvi(args, { fails: true })

  await test('guardrails: a negative or ambiguous confirmation cannot delete a page', async () => {
    const id = publish('Delete check')
    for (const rest of [['--yes=false'], ['--yes='], ['--yes', 'false'], ['--yes', '--yes'], ['--yes', '--dry-run']]) {
      refused(['rm', id, ...rest])
      assert.equal((await meta(id)).head, 1)
    }
    assert.match(canvi(['rm', id, '--yes']), /deleted/)
  })

  await test('guardrails: malformed options never widen a read or remove text', async () => {
    const id = publish('Edit check')
    for (const args of [
      ['edit', id, 'index.html', '--old', 'one'],
      ['edit', id, 'index.html', '--old', 'one', '--nwe', 'two'],
      ['edit', id, 'index.html', '--old', 'one', '--new'],
      ['publish', file('force-check.html', 'new'), '--id', id, '--force=false'],
      ['publish', file('folder-check.html', 'new'), '--id', id, '--folde', 'Elsewhere'],
      ['share', id, '--grant', 'user@test=view', '--revoke', 'user@test'],
      ['archive', id, '--undo=false'], ['mv', id],
      ['inbox', '--folde', 'Wrong'], ['inbox', '--folder', 'One', '--folder', 'Two'],
      ['inbox', '--since', '--attention'], ['handoff', '--folder', 'One', '--incldue', 'notes'],
      ['changes', id, '--since', ''], ['summary', id, '--limit', 'bad'],
    ]) refused(args)
    assert.equal((await meta(id)).head, 1)
    canvi(['edit', id, 'index.html', '--old', 'one', '--new', ''])
    assert.equal(canvi(['get', id, 'index.html']), '<title>Edit check</title>')
  })

  await test('guardrails: a mistyped document precondition leaves the live item alone', () => {
    const id = publish('Revision check')
    const put = ['doc', 'set', id, 'items/a']
    canvi([...put, '{"value":1}', '--if', '0'])
    for (const suffix of [['--iff', '0'], ['--if'], ['--if', ''], ['--if', '1', '--if', '0'], ['--if', '1', 'extra']]) {
      refused([...put, '{"value":2}', ...suffix])
      assert.equal(JSON.parse(canvi(['doc', 'get', id, 'items/a'])).v, 1)
    }
    refused(['doc', 'load', id, 'items', file('batch.json', '{"a":{"value":99}}'), '--if', '0'])
    assert.equal(JSON.parse(canvi(['doc', 'get', id, 'items/a'])).data.value, 1)
    canvi([...put, '{"value":2}', '--if', '1'])
  })

  await test('guardrails: stale or invalid publishes leave title, folder and files together', async () => {
    const id = publish('Original', '--folder', 'First')
    const newer = file('newer.html', 'two')
    canvi(['get', id], { thread: 'guard-other' })
    canvi(['publish', newer, '--id', id], { thread: 'guard-other' })
    const rename = ['publish', file('candidate.html', 'three'), '--id', id, '--title', 'Changed', '--folder', 'Second']
    const check = async () => {
      const { title, folder, head } = await meta(id)
      assert.deepEqual({ title, folder, head }, { title: 'Original', folder: 'First', head: 2 })
    }
    assert.match(refused(rename), /not published/)
    await check()
    refused([...rename, '--if', '2', '--rm', '../bad'])
    await check()
    refused([...rename, '--if', '1'])
    await check()
    refused([...rename, '--if', '2', '--force'])
    await check()
    canvi([...rename, '--if', '2'])
    const { title, folder, head } = await meta(id)
    assert.deepEqual({ title, folder, head }, { title: 'Changed', folder: 'Second', head: 3 })
    assert.equal(canvi(['get', id, 'index.html']), 'three')
    canvi(['share', id, '--grant', 'ed@test=edit'])
    canvi(rename, { user: 'ed@test', fails: true })
    assert.equal((await meta(id)).head, 3)
  })

  await test('guardrails: malformed file values never truncate a saved file', async () => {
    const id = publish('Manifest check')
    for (const data of [{ text: 'new' }, { base64: null }, { base64: 'not valid' }, {}]) {
      const res = await http('POST', '/api/a/' + id + '/v?base=1', { body: JSON.stringify({ files: { 'index.html': data } }) })
      assert.equal(res.status, 400)
      assert.equal((await meta(id)).head, 1)
    }
    const empty = await http('POST', '/api/a/' + id + '/v?base=1', { body: '{"files":{"empty.txt":{"base64":""}}}' })
    assert.equal(empty.status, 200)
    assert.equal(canvi(['get', id, 'empty.txt']), '')
  })

  await test('history safety: a version selects its own manifest and does not silently fall back', async () => {
    const old = file('versioned-old.txt', 'unpublished since v1')
    const id = publish('Past', '--file', 'old.txt=' + old)
    const entry = file('fresh.html', 'new page')
    canvi(['publish', entry, '--id', id, '--rm', 'old.txt', '--file', 'new.txt=' + entry])
    const one = canvi(['get', id, '--v', '1'])
    assert.match(one, /version: 1/)
    assert.match(one, /old\.txt/)
    assert.doesNotMatch(one, /new\.txt/)
    const dir = join(dirname(old), 'historical')
    canvi(['get', id, '--v', '1', '--dir', dir])
    assert.deepEqual(readdirSync(dir).sort(), ['index.html', 'old.txt'])
    assert.equal(readFileSync(join(dir, 'old.txt'), 'utf8'), 'unpublished since v1')
    refused(['get', id, 'index.html', '--v', '3'])
    for (const path of ['', '/view', '/f/index.html', '/site.zip']) {
      for (const version of ['0', '3', 'NaN', '2&v=1']) {
        const res = await http('GET', '/api/a/' + id + path + '?v=' + version)
        assert.ok([400, 404].includes(res.status), path + '?v=' + version)
      }
    }
  })

  await test('history safety: failed reads and historical reads never acknowledge a newer edit', () => {
    const id = publish('Read check')
    const next = file('read-check.html', 'second')
    const other = { thread: 'failed-read' }
    canvi(['get', id], other)
    canvi(['publish', next, '--id', id])
    canvi(['get', id, 'missing.html'], { ...other, fails: true })
    canvi(['get', id, 'index.html', '--v', '1'], other)
    assert.match(canvi(['publish', next, '--id', id], { ...other, fails: true }), /last saw v1/)
    assert.match(refused(['edit', id, 'index.html', '--if', '1', '--old', 'second', '--new', 'third']), /now at v2/)
    assert.equal(canvi(['get', id, 'index.html']), 'second')
  })

  await test('guardrails: an explicit version fences a restore and malformed bases fail closed', async () => {
    const id = publish('Version check')
    canvi(['edit', id, 'index.html', '--old', 'one', '--new', 'two'])
    refused(['restore', id, '1', '--if', '1'])
    refused(['restore', id, 'bad'])
    assert.equal((await meta(id)).head, 2)
    for (const q of ['base=-1', 'base=2&base=3', 'base=2&from=bad', 'base=2&force=1&force=0']) {
      const res = await http('POST', '/api/a/' + id + '/v?' + q, { body: '{"files":{"index.html":"three"}}' })
      assert.equal(res.status, 400, q)
    }
    assert.equal((await meta(id)).head, 2)
    canvi(['restore', id, '1', '--if', '2'])
    assert.equal(canvi(['get', id, 'index.html']), '<title>Version check</title>one')
  })

  await test('browse: list mode never loads or launches a preview and persists on a small phone', async () => {
    const title = 'Lightweight sample'
    const f = publish(title, '--folder', 'Lightweight')
    canvi(['share', f, '--grant', 'one@test=view'])
    const scope = '/?folder=Lightweight'
    const p = await browser.open(url + scope)
    const toggle = "document.querySelector('[aria-label=\"List view\"]')"
    try {
      await p.resize(320, 640)
      await p.waitFor("document.querySelector('.items .item .thumb iframe.in')")
      assert.ok(await p.eval('!!' + toggle))
      assert.match(await p.eval("document.querySelector('.item').textContent"), /shared individually/)
      await p.eval(toggle + '.click()')
      await p.waitFor(toggle + ".getAttribute('aria-pressed')==='true' && !document.querySelector('.items .thumb')")
      assert.ok(await p.eval("document.querySelector('.list').scrollWidth <= document.querySelector('.list').clientWidth"))
      const again = await browser.open(url + scope)
      try {
        await again.waitFor("document.querySelector('.items .item b')?.textContent === 'Lightweight sample'")
        assert.equal(await again.eval("document.querySelectorAll('.items iframe, .thumb').length"), 0)
        assert.equal(await again.eval("performance.getEntriesByType('resource').filter(r=>/\\/view(\\?|$)|\\/_\\/jump\\.js/.test(r.name)).length"), 0)
        await again.eval(toggle + '.click()')
        await again.waitFor("document.querySelector('.items iframe.in')")
      } finally { await again.close() }
    } finally { await p.close() }
  })

  await test('browse: gallery distinguishes individual access without exposing grants', async () => {
    const id = publish('Sharing status')
    const cards = async user => {
      const res = await http('GET', '/api/a?gallery=1&limit=5&q=' + id, { headers: user ? { 'X-Dev-User': user } : {} })
      return (await res.json()).items.filter(item => item.id === id)
    }
    assert.ok(!(await cards())[0].shared)
    canvi(['share', id, '--grant', 'friend@test=view', '--grant', 'helper@test=comment'])
    const [own] = await cards()
    assert.equal(own.shared, true)
    assert.doesNotMatch(JSON.stringify(own), /friend@test|helper@test|grants/)
    const [guest] = await cards('friend@test')
    assert.equal(guest.shared, undefined)
    assert.doesNotMatch(JSON.stringify(guest), /helper@test|grants/)
    canvi(['share', id, '--revoke', 'friend@test', '--revoke', 'helper@test'])
    assert.deepEqual(await cards('friend@test'), [])
    assert.ok(!(await cards())[0].shared)
  })

  await test('browse: Quick find searches names and opens scoped tools by keyboard', async () => {
    const folder = 'Jump & find'
    const id = publish('Quasar', '--folder', folder)
    const other = publish('Quasar outside', '--folder', 'Elsewhere')
    const bodyMatch = idOf(canvi(['publish', file('body-only.html', '<title>Unrelated</title>Quasar'), '--folder', folder]))
    const res = await http('GET', '/api/a?gallery=1&limit=8&names=1&q=Quasar&folder=' + encodeURIComponent(folder))
    assert.deepEqual((await res.json()).items.map(item => item.id), [id])
    const p = await browser.open(url + '/?folder=' + encodeURIComponent(folder))
    const field = "document.querySelector('.jump input')"
    const send = async text => p.send('Input.insertText', { text })
    try {
      await p.waitFor("document.querySelector('.list h1')?.textContent === 'Jump & find'")
      await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 2 })
      await p.waitFor(field + ' && document.activeElement===' + field)
      await send('Quasar')
      await p.waitFor("document.querySelector('.jump a[href=\"/a/" + id + "\"]')")
      for (const bad of [other, bodyMatch]) assert.equal(await p.eval("document.querySelector('.jump').innerHTML.includes('" + bad + "')"), false)
      await p.key('Escape')
      await p.waitFor("!document.querySelector('.jump')")
      await p.eval("document.querySelector('.quick-find').click()")
      await p.waitFor(field + ' && document.activeElement===' + field)
      await send('Workflow')
      await p.waitFor("document.querySelector('.jump [aria-selected=true]')?.textContent.includes('Workflow')")
      await p.key('Enter')
      await p.waitFor("document.querySelector('.work-content') && new URLSearchParams(location.search).get('work')==='workflow'")
      assert.equal(await p.eval("new URLSearchParams(location.search).get('folder')"), folder)
      assert.equal(await p.eval("!!document.querySelector('.jump')"), false)
      assert.ok(!p.logs.some(x=>x.includes('EXCEPTION')))
    } finally { await p.close() }
  })

  await test('browse: late artifact responses cannot take over the next page', async () => {
    const id = publish('Slow route')
    const p = await browser.open(url + '/?q=' + id)
    try {
      await p.waitFor("document.querySelector('.item a[href=\"/a/" + id + "\"]')")
      await p.eval("(() => { const real = window.fetch; window.fetch = async (...args) => { if (args[0] === '/api/a/" + id + "') await new Promise(r=>window.allowView=r); return real(...args) }; document.querySelector('.item a').click() })()")
      await p.waitFor('!!window.allowView')
      await p.eval("document.querySelector('.side a[href*=\"inbox=1\"]').click()")
      await p.waitFor("!!document.querySelector('.inbox-items')")
      await p.eval("window.allowView()")
      await p.waitFor("performance.getEntriesByType('resource').some(x=>x.name.endsWith('/api/a/" + id + "'))")
      await p.eval('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))')
      assert.equal(await p.eval("document.querySelector('main h1')?.textContent"), 'Inbox')
      assert.equal(await p.eval("document.querySelectorAll('.frame').length"), 0)
    } finally { await p.close() }
  })

  await test('browse: clipboard failures select commands and successful copies get visible confirmation', async () => {
    const p = await browser.open(url + '/')
    try {
      await p.waitFor("!!document.querySelector('.backup-link')")
      await p.eval("document.querySelector('.backup-link').click()")
      await p.waitFor("!!document.querySelector('dialog .command-row')")
      const cmd = "document.querySelectorAll('dialog .command-row')"
      const expected = await p.eval(cmd + '[0].querySelector("code").textContent')
      await p.eval("Object.defineProperty(navigator,'clipboard',{configurable:true, value:{writeText:async text=>{window.savedCommand=text}}});" + cmd + '[0].querySelector("button").click()')
      assert.equal(await p.eval('window.savedCommand'), expected)
      assert.equal(await p.eval(cmd + '[0].querySelector("button").textContent'), 'Copied')
      const second = await p.eval(cmd + '[1].querySelector("code").textContent')
      await p.eval("navigator.clipboard.writeText=async()=>{throw Error('Permission denied')};" + cmd + '[1].querySelector("button").click()')
      await p.waitFor("document.activeElement?.readOnly && document.activeElement?.selectionEnd")
      assert.equal(await p.eval("document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)"), second)
      assert.match(await p.eval("document.querySelector('dialog').textContent"), /unencrypted/)
      assert.equal(p.logs.filter(x=>x.includes('EXCEPTION')).length,0)
    } finally { await p.close() }
  })

  await test('browse: failed searches hide obsolete results and retry the intended filter', async () => {
    const id = publish('Search retry')
    const p = await browser.open(url + '/?q=' + id)
    try {
      await p.waitFor("!!document.querySelector('.item a[href=\"/a/" + id + "\"]')")
      await p.eval("(() => { const real=window.fetch; window.fetch=(url,init)=>{if(String(url).startsWith('/api/a?') && String(url).includes('Search+retry')){window.fetch=real;return Promise.reject(Error('offline'))}return real(url,init)};const box=document.querySelector('.find');box.value='Search retry';box.dispatchEvent(new Event('input')); })()")
      await p.waitFor("location.search.includes('Search+retry')")
      assert.ok(await p.eval("!!document.querySelector('.list [role=alert] button')"))
      assert.equal(await p.eval("document.querySelectorAll('.item').length"),0)
      await p.eval("document.querySelector('.list [role=alert] button').click()")
      await p.waitFor("!!document.querySelector('.item a[href=\"/a/" + id + "\"]')")
      assert.equal(await p.eval("document.querySelector('.find').value"), 'Search retry')
      assert.ok(!p.logs.some(x=>x.includes('EXCEPTION')))
    } finally { await p.close() }
  })

  await test('search: keep shared text current as documents and access change', async () => {
    const id = idOf(canvi(['new', 'doc', '--title', 'Team reference']))
    const guest = { user: 'lookup@test' }
    const find = q => canvi(['ls', '--q', q], guest)
    const put = (path, text) => canvi(['doc', 'set', id, path, JSON.stringify({ text })])
    put('notes/a', 'Résumé 京都 publicword')
    canvi(['share', id, '--grant', guest.user + '=view'])
    assert.match(find('team RÉSUMÉ 京都'), /Team reference/)
    put('notes/a', '新しい replacementword')
    assert.equal(find('publicword'), '')
    assert.match(find('replacementword'), /Team reference/)
    canvi(['share', id, '--revoke', guest.user])
    assert.equal(find('replacementword'), '')
    canvi(['rm', id, '--yes'])
    assert.equal(canvi(['ls', '--q', 'replacementword']), '')
  })
}
