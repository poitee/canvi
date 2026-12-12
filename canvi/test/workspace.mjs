import assert from 'node:assert/strict'

export async function workspaceTests({ test, url, http, browser, canvi, noteFixture, reviewStatus, reviewButton, file, idOf }) {
  const writer = 'writer@test',
    reader = 'reader@test',
    other = 'other@test'
  const run = (args, user) => JSON.parse(canvi(args, { user }))
  const deny = (args, user, code) => assert.match(canvi(args, { user, fails: true }), new RegExp('HTTP ' + code))
  const inbox = (id, user, ...flags) => run(['inbox', '--artifact', id, ...flags], user).items
  const show = (id, r, user) => run(['review', 'show', id, r.id], user)
  const apply = (id, r) => ['review', 'apply', id, r.id, '--approve', r.digest]
  const feedback = (op, id, r, msg) => ['review', op, id, r.id, msg, '--at', r.digest]
  const button = (label, selector = 'button') =>
    `[...document.querySelectorAll('${selector}')].find(b => b.textContent === ${JSON.stringify(label)})`

  await test('feedback: only participants can request, answer and revise the exact proposal', () => {
    const f = noteFixture(),
      r = f.propose(f.start())
    const ask = feedback('ask', f.id, r, 'Why now?')
    const change = feedback('changes', f.id, r, 'Move the launch to Monday.')
    const reply = feedback('reply', f.id, r, 'Capacity is available.')
    const reject = feedback('reject', f.id, r, 'Hold')
    const revise = [
      'review',
      'revise',
      f.id,
      r.id,
      file('revision.json', JSON.stringify({ ...f.after, text: 'Monday' })),
      '--if',
      '1',
      '--at',
      r.digest,
      '--why',
      'Capacity confirmed.',
    ]
    assert.deepEqual(inbox(f.id, other), [])
    deny(ask, other, 404)
    deny(ask, writer, 403)
    deny(reject, reader, 403)
    deny(reply, reader, 403)
    deny(revise, writer, 409)
    const question = run(ask, reader)
    assert.equal(question.messages.length, 1)
    assert.deepEqual(run(ask, reader), question)
    assert.equal(inbox(f.id, writer, '--attention')[0].state, 'question')
    assert.equal(run(reply, writer).messages[1].by, writer)
    assert.equal(inbox(f.id, '', '--attention')[0].state, 'answered')
    assert.ok(run(change).changes)
    assert.equal(inbox(f.id, writer, '--attention')[0].state, 'changes')
    deny(apply(f.id, r), '', 409)
    deny(revise, reader, 403)
    assert.equal(f.get().v, 1)
    const next = run(revise, writer)
    assert.equal(next.history.length, 1)
    assert.deepEqual(next.history[0].after, r.after)
    assert.equal(next.rationale, 'Capacity confirmed.')
    assert.notEqual(next.digest, r.digest)
    assert.deepEqual(run(revise, writer), next)
    deny(apply(f.id, r), '', 403)
    deny(change, '', 409)
    deny(reject, '', 409)
    assert.doesNotMatch(
      canvi(['summary', f.id]) + canvi(['comment', 'ls', f.id]) + canvi(['export', f.id]),
      /Why now|Capacity is available|Monday/
    )
    assert.equal(run(apply(f.id, next)).applied, 2)
    assert.equal(f.get().data.text, 'Monday')
    assert.equal(inbox(f.id, writer)[0].state, 'applied')
    assert.deepEqual(inbox(f.id, writer, '--attention'), [])
    const stop = f.propose(f.start(), { ...f.after, text: 'Tuesday' })
    assert.ok(run(feedback('reject', f.id, stop, 'Wait until next week')).rejected)
    deny(apply(f.id, stop), '', 409)
    assert.equal(f.get().data.text, 'Monday')
    canvi(['share', f.id, '--revoke', writer])
    for (const actor of [writer, reader, '']) assert.deepEqual(inbox(f.id, actor), [])
  })

  await test('feedback: owner creates a scoped review and writer sees and answers a request via the narrow inbox', async () => {
    const f = noteFixture()
    canvi(['doc', 'set', f.id, 'shapes/time', '{"kind":"note","text":"8 min rollback"}'])
    const p = await f.open()
    try {
      await p.waitFor(`!!${button('Review', '.tools > button')}`)
      await p.eval(`${button('Review', '.tools > button')}.click()`)
      await p.waitFor("!!document.querySelector('.note-review .review-fields')")
      await p.eval(`(() => {
        const form = document.querySelector('.note-review .review-fields')
        form.parentNode.open = true
        const [a,b,c,d,e] = form.elements
        a.value = 'shapes/pilot'; b.value = 'shapes/time'; c.value = 'writer@test'; d.value = 'reader@test'; e.value = 'Try the pilot'
        form.requestSubmit()
      })()`)
      await p.waitFor(`${reviewStatus}?.includes('Waiting for the writer')`)
      const item = inbox(f.id, writer)[0]
      const proposal = f.propose(show(f.id, { id: item.review }, writer))
      await p.eval(`${reviewButton('Refresh')}.click()`)
      await p.waitFor(`!!${reviewButton('Ask why')}`)
      await p.eval(
        `document.querySelector('.review-feedback details').open = true; document.querySelector('.review-feedback textarea').value = 'Why <b>Monday</b>?'; ${reviewButton('Ask why')}.click()`
      )
      await p.waitFor("document.querySelector('.review-feedback article')?.textContent.includes('<b>Monday</b>')")
      const w = await browser.open(url + '/?inbox=1', { 'X-Dev-User': writer })
      try {
        await w.resize(390, 650)
        const entry = `document.querySelector('.inbox-entry[href*="${item.review}"]')`
        await w.waitFor(`${entry}?.textContent.includes('Question for writer')`)
        await w.eval(`${entry}.click()`)
        await w.waitFor(`!!${reviewButton('Reply')}`)
        assert.ok(
          await w.eval("document.querySelector('.note-review').scrollWidth <= document.querySelector('.note-review').clientWidth")
        )
        await w.eval(
          `document.querySelector('.review-feedback textarea').value = 'The estimate fits.'; ${reviewButton('Reply')}.click()`
        )
        await w.waitFor("document.querySelector('.review-feedback').textContent.includes('The estimate fits.')")
      } finally {
        await w.close()
      }
      assert.equal(show(f.id, proposal).messages[1].by, writer)
      canvi(['doc', 'update', f.id, 'shapes/time', '{"text":"15 min rollback"}'])
      await p.waitFor(`${reviewStatus}?.includes('Supporting note changed')`)
      assert.equal(await p.eval(`!!${reviewButton('Approve and apply')}`), false)
      assert.ok(await p.eval("document.querySelector('.note-review').textContent.includes('15 min rollback')"))
      assert.equal(f.get().v, 1)
    } finally {
      await p.close()
    }
  })

  await test('inbox: catch-up filters active projects, excludes personal state and hides revoked grants', () => {
    const f = noteFixture()
    const rid = f.start().id
    canvi(['mv', f.id, 'Launch'])
    assert.equal(inbox(f.id, writer, '--folder', 'Launch')[0].review, rid)
    assert.deepEqual(inbox(f.id, writer, '--folder', 'Lab'), [])
    const time = run(['inbox', '--artifact', f.id]).asOf
    canvi(['doc', 'set', f.id, 'users/owner@test/secret', '123'])
    assert.deepEqual(inbox(f.id, other, '--since', time), [])
    canvi(['doc', 'set', f.id, 'shapes/future', '{"text":"later"}'])
    assert.equal(inbox(f.id, other, '--since', time)[0].state, 'updated')
    canvi(['archive', f.id])
    assert.deepEqual(inbox(f.id, writer), [])
    canvi(['archive', f.id, '--undo'])
    canvi(['review', 'revoke', f.id, rid])
    assert.deepEqual(inbox(f.id, writer), [])
  })

  await test('alternatives: two writers share the same evidence and choosing one retires the other', async () => {
    const f = noteFixture(),
      second = 'second@test'
    canvi(['share', f.id, '--grant', second + '=writer'])
    canvi(['doc', 'set', f.id, 'shapes/estimate', '{"kind":"note","text":"8 min rollback"}'])
    const open = (who) => [
      'review',
      'open',
      f.id,
      'doc',
      f.target,
      '--writer',
      who,
      '--reviewer',
      reader,
      '--evidence',
      'shapes/estimate',
    ]
    const a = f.propose(run([...open(writer), '--objective', 'Fastest']))
    const invite = [...open(second), '--against', a.id, '--objective', 'Safest']
    const b = run(invite)
    const alt = run(
      [
        'review',
        'propose',
        f.id,
        b.id,
        file('second.json', JSON.stringify({ ...f.after, text: 'Wait for more evidence' })),
        '--if',
        '1',
        '--why',
        'More reserve.',
      ],
      second
    )
    const compare = ['review', 'compare', f.id, a.id, b.id]
    deny(compare, writer, 403)
    deny(['review', 'show', f.id, a.id], second, 404)
    const pair = run(compare)
    assert.deepEqual(
      pair.map((x) => x.objective),
      ['Fastest', 'Safest']
    )
    assert.equal(pair[1].rationale, 'More reserve.')
    const pending = inbox(f.id, '')
    assert.deepEqual(pending.map((x) => x.writer).sort(), [second, writer])
    assert.equal(pending.find((x) => x.review === b.id).objective, 'Safest')
    assert.equal(inbox(f.id, writer).length, 1)
    const p = await f.open(a)
    try {
      await p.waitFor(`!!${reviewButton('Compare')}`)
      const result = "document.querySelector('.what-if-result strong').textContent"
      assert.equal(await p.eval(result), 'Both fit')
      await p.eval("document.querySelector('.scenario').open = true; document.querySelector('.scenario input[type=range]').focus()")
      for (const [v, expected] of [
        [15, 'Only the pilot fits'],
        [22, 'Neither fits'],
        [10, 'Both fit'],
        [20, 'Only the pilot fits'],
      ]) {
        await p.eval(`document.activeElement.value = ${v}; document.activeElement.dispatchEvent(new Event('input'))`)
        assert.equal(await p.eval(result), expected)
      }
      await p.eval(`${reviewButton('Compare')}.closest('details').open = true`)
      const candidate = `document.querySelector('.review-alternatives button[data-review="${alt.id}"]')`
      await p.waitFor(`${candidate}?.textContent.includes('Safest')`)
      await p.eval(`${candidate}.click()`)
      await p.waitFor(`!!${reviewButton('Inspect B')}`)
      assert.equal(f.get().v, 1)
      await p.eval(`${reviewButton('Inspect B')}.click()`)
      await p.waitFor("document.querySelector('.review-message')?.textContent === 'Safest'")
      await p.eval(`${reviewButton('Approve and apply')}.click()`)
      await p.waitFor(`${reviewStatus}?.includes('Applied at revision 2')`)
    } finally {
      await p.close()
    }
    deny(apply(f.id, a), '', 409)
    assert.deepEqual(f.get().data, alt.after)
    deny(invite, '', 400)
  })

  await test('alternatives: decline both without changing the source, refuse different bases', async () => {
    const f = noteFixture()
    canvi(['share', f.id, '--grant', 'second@test=writer'])
    const a = f.propose(f.start())
    const b = run(['review', 'open', f.id, 'doc', f.target, '--writer', 'second@test', '--reviewer', reader, '--against', a.id])
    run(
      ['review', 'propose', f.id, b.id, file('second-none.json', JSON.stringify({ ...f.after, text: 'Alternative' })), '--if', '1'],
      'second@test'
    )
    const p = await f.open(a)
    try {
      await p.waitFor(`!!${reviewButton('Compare')}`)
      await p.eval(
        `(() => { const b = ${reviewButton('Compare')}; b.closest('details').open = true; b.form.elements[0].value = '${b.id}'; b.click() })()`
      )
      await p.waitFor(`!!${reviewButton('Choose neither')}`)
      await p.eval(`${reviewButton('Choose neither')}.click()`)
      await p.waitFor(`${reviewStatus}?.includes('Proposal rejected')`)
      assert.ok(show(f.id, b).rejected)
      assert.equal(f.get().v, 1)
    } finally {
      await p.close()
    }
  })

  await test('decisions: saved history outlives the review, rechecks its source and stays owner-only', async () => {
    const f = noteFixture()
    canvi(['doc', 'set', f.id, 'shapes/time', '{"kind":"note","text":"8 min rollback"}'])
    const r = f.propose(
      run(['review', 'open', f.id, 'doc', f.target, '--writer', writer, '--reviewer', reader, '--evidence', 'shapes/time'])
    )
    const route = '/api/a/' + f.id + '/decisions/' + r.id
    const write = (body, actor = 'owner@test', method = 'PUT') =>
      http(method, route, { headers: { 'X-Dev-User': actor }, body: JSON.stringify(body) })
    const journal = async (actor = 'owner@test', params = '') =>
      (await (await http('GET', '/api/me/journal?artifact=' + f.id + params, { headers: { 'X-Dev-User': actor } })).json()).items
    const values = { digest: r.digest, choice: 'Pilot', why: 'Private conclusion', claim: 'supported', revisit: 'capacity changes' }
    assert.equal((await write(values)).status, 409)
    run(apply(f.id, r))
    assert.equal((await write(values, writer)).status, 403)
    assert.equal((await write(values)).status, 200)
    assert.equal((await write(values)).status, 409)
    assert.deepEqual(await journal(other), [])
    const saved = (await journal())[0]
    assert.equal(saved.decision.fact, '8 min rollback')
    assert.equal(saved.decision.target.revision, 2)
    assert.equal(saved.status, undefined)
    assert.equal((await journal('', '&attention=1')).length, 0)
    assert.equal((await write({ ...values, version: 1, choice: 'Corrected' })).status, 200)
    assert.equal((await write({ ...values, version: 1 })).status, 409)
    canvi(['review', 'revoke', f.id, r.id])
    canvi(['mv', f.id, 'Revisit'])
    assert.equal((await journal('owner@test', '&folder=Revisit'))[0].decision.choice, 'Corrected')
    canvi(['doc', 'set', f.id, 'users/owner@test/private', '"private draft"'])
    canvi(['doc', 'update', f.id, 'shapes/time', '{"text":"15 min rollback"}'])
    assert.equal((await journal())[0].status, 'Evidence changed')
    assert.equal(inbox(f.id, '', '--attention')[0].decision, r.id)
    assert.deepEqual(inbox(f.id, reader), [])
    assert.doesNotMatch(JSON.stringify(await journal('owner@test', '&replay=1')), /private draft|users\//)
    assert.doesNotMatch(canvi(['export', f.id]) + canvi(['summary', f.id]), /Private conclusion/)
    canvi(['doc', 'rm', f.id, 'shapes/time'])
    assert.equal((await journal())[0].status, 'Evidence unavailable')
    canvi(['archive', f.id])
    assert.deepEqual(await journal(), [])
    canvi(['archive', f.id, '--undo'])
    assert.equal((await write({ version: 2 }, 'owner@test', 'DELETE')).status, 200)
    assert.deepEqual(await journal(), [])
  })

  await test('decisions: owner saves a reason, opens replay and forgets it through the viewer', async () => {
    const f = noteFixture(),
      r = f.propose(f.start())
    run(apply(f.id, r))
    const p = await f.open(r)
    try {
      await p.waitFor(`!!${button('Save decision')}`)
      await p.eval(`(() => {
        const b = ${button('Save decision')}
        b.closest('details').open = true
        b.form.elements[1].value = 'Avoid three simultaneous migrations'
        b.click()
      })()`)
      await p.waitFor("document.querySelector('.note-review a')?.textContent === 'Open saved decision'")
      await p.eval("document.querySelector('.note-review a').click()")
      await p.waitFor("document.querySelector('.work-record')?.textContent.includes('Avoid three')")
      await p.eval(
        "const pick = document.querySelector('[aria-label=Tool]'); pick.value = 'replay'; pick.dispatchEvent(new Event('change'))"
      )
      await p.waitFor("document.querySelector('.work-content')?.textContent.includes('shapes/pilot · revision 2')")
      await p.eval(`${button('Forget decision')}.click()`)
      await p.waitFor("!document.querySelector('.work-content')?.textContent.includes('Avoid three')")
      assert.equal(f.get().v, 2)
    } finally {
      await p.close()
    }
  })

  await test('impact: linked rows are private, filtered by current access and never published', async () => {
    const f = noteFixture()
    const sheet = idOf(canvi(['new', 'sheet', '--title', 'Sensitive forecast'], { user: reader }))
    const change = (value) =>
      canvi(['doc', 'set', sheet, 'rows/cost', JSON.stringify({ a: value, b: 'unrelated private label' })], { user: reader })
    const ref = { sheet, path: 'rows/cost', cell: 'a', target: f.target }
    const post = (body, method = 'POST') => http(method, '/api/a/' + f.id + '/inputs', { body: JSON.stringify(body) })
    const get = async (user = 'owner@test') =>
      (await (await http('GET', '/api/me/impact?sheet=' + sheet, { headers: { 'X-Dev-User': user } })).json()).items
    change(8)
    assert.equal((await post(ref)).status, 404)
    canvi(['share', sheet, '--grant', 'owner@test=view'], { user: reader })
    assert.equal((await post({ ...ref, path: 'users/reader@test/data' })).status, 400)
    const link = await (await post(ref)).json()
    assert.equal(link.value, 8)
    await post({ ...ref, snapshot: true })
    assert.deepEqual(await get(reader), [])
    assert.deepEqual(await get(writer), [])
    change(15)
    assert.equal((await (await post(ref)).json()).value, 8)
    const items = await get()
    assert.equal(items.length, 2)
    assert.equal(items.find((x) => !x.snapshot).current, 15)
    assert.equal(items.find((x) => x.snapshot).current, undefined)
    assert.doesNotMatch(JSON.stringify(items), /unrelated private label/)
    const p = await browser.open(url + '/?work=impact')
    try {
      await p.resize(390, 640)
      await p.waitFor(`!!document.querySelector('option[value="${sheet}"]')`)
      const pick = async (field, value) =>
        p.eval(
          `(() => {const el=document.querySelector('[aria-label="${field}"]'); el.value='${value}'; el.dispatchEvent(new Event('change'))})()`
        )
      await pick('Sheet', sheet)
      await p.waitFor('!!document.querySelector(\'option[value="rows/cost"]\')')
      await pick('Source row', 'rows/cost')
      await p.waitFor("document.querySelector('.work-record pre')?.textContent.includes('Try · 15')")
      await p.eval(
        "document.querySelector('.work-content input').value = '22'; document.querySelector('.work-content input').dispatchEvent(new Event('input'))"
      )
      assert.ok(await p.eval("document.querySelector('.work-record pre').textContent.includes('Try · 22')"))
      assert.equal(
        await p.eval("document.querySelector('.work-page').scrollWidth <= document.querySelector('.work-page').clientWidth"),
        true
      )
    } finally {
      await p.close()
    }
    assert.equal(f.get().v, 1)
    assert.equal((await post({ id: link.id }, 'DELETE')).status, 200)
    assert.equal((await get()).length, 1)
    canvi(['mv', f.id, 'Moved'])
    assert.deepEqual(await get(), [])
    canvi(['mv', f.id, ''])
    canvi(['archive', sheet], { user: reader })
    assert.deepEqual(await get(), [])
    canvi(['archive', sheet, '--undo'], { user: reader })
    canvi(['share', sheet, '--revoke', 'owner@test'], { user: reader })
    assert.deepEqual(await get(), [])
    canvi(['rm', sheet, '--yes'], { user: reader })
    assert.deepEqual(await get(), [])
  })

  await test('context: handoffs require explicit fields, private sources disappear and stale writes fail', async () => {
    const f = noteFixture(),
      folder = 'Context lab'
    canvi(['mv', f.id, folder])
    const route = '/api/me/context?folder=' + encodeURIComponent(folder)
    const put = (obj) => http('PUT', route, { body: JSON.stringify(obj) })
    const data = { goals: 'Plan a release', preferences: 'Avoid Fridays', sources: [f.id], budget: 2048, hosts: ['local'] }
    const first = await (await put(data)).json()
    assert.ok(first.version)
    assert.equal((await put(data)).status, 409)
    const cmd = ['handoff', '--folder', folder]
    assert.deepEqual(run(cmd).selected, {})
    const pick = [...cmd, '--include', 'goals', '--include', 'sources']
    const packet = run(pick)
    assert.equal(packet.selected.sources[0].id, f.id)
    assert.doesNotMatch(JSON.stringify(packet), /Fridays|local|host/)
    assert.deepEqual(run(pick, reader).selected, { sources: null })
    assert.doesNotMatch(canvi(['summary', f.id]) + canvi(['export', f.id]), /Fridays/)
    const p = await browser.open(url + '/?work=context&folder=' + encodeURIComponent(folder))
    try {
      await p.waitFor("document.querySelector('[aria-label=Goals]')?.value === 'Plan a release'")
      await p.eval(`document.querySelector('[aria-label="Include goals"]').click(); ${button('Preview handoff')}.click()`)
      await p.waitFor("document.querySelector('.work-content pre')?.textContent.includes('Plan a release')")
      assert.doesNotMatch(await p.eval("document.querySelector('.work-content pre').textContent"), /Fridays/)
      await p.eval(`${button('Forget context')}.click()`)
      await p.waitFor("document.querySelector('[aria-label=Goals]').value === ''")
      const after = await (await http('GET', route)).json()
      assert.equal(after.budget, 2048)
      assert.equal(after.preferences, undefined)
      assert.equal((await put({ ...data, version: after.version })).status, 200)
    } finally {
      await p.close()
    }
    canvi(['mv', f.id, 'Other'])
    assert.doesNotMatch(JSON.stringify(run(pick)), new RegExp(f.id))
  })

  await test('selection: inspect named objects, block private paths and stale review creation', async () => {
    const f = noteFixture()
    canvi(['doc', 'set', f.id, 'users/owner@test/private', '"private context"'])
    const selection = run(['select', f.id, f.target, f.target])
    assert.equal(selection.items.length, 1)
    assert.equal(selection.items[0].data.text, f.before.text)
    for (const path of ['users/owner@test/private', '_comments/t', '_chats/chat', '../reviews', '_internal/data']) {
      deny(['select', f.id, path], '', 404)
    }
    const p = await f.open()
    try {
      await p.resize(390, 690)
      await p.waitForFrame("document.querySelector('.note')?.textContent === 'Wait for the next drill'")
      await p.eval(
        "document.querySelector('.more').click(); [...document.querySelectorAll('.tools > button')].find(b=>b.textContent.startsWith('Comments')).click()"
      )
      await p.eval(
        "document.querySelector('.rail form input').value = 'Wait for the next drill'; document.querySelector('.rail form').requestSubmit()"
      )
      await p.waitFor("!!document.querySelector('.rail blockquote')")
      await p.eval(`${button('Ask about selection')}.click()`)
      await p.waitFor(`!!${button('Preview request')}`)
      await p.eval(`document.querySelector('[aria-label=Request]').selectedIndex=2; ${button('Preview request')}.click()`)
      await p.waitFor("document.querySelector('.inspect pre')?.textContent.includes('Check factual claims')")
      assert.doesNotMatch(await p.eval("document.querySelector('.inspect').textContent"), /private context/)
      canvi(['doc', 'update', f.id, f.target, '{"text":"Revised by a human"}'])
      await p.eval(
        `(() => {const b=${button('Start review')}; const fields=b.form.elements; fields[2].value='writer@test'; fields[3].value='reader@test'; b.click()})()`
      )
      await p.waitFor("document.querySelector('.inspect').textContent.includes('selected note changed')")
      assert.deepEqual(inbox(f.id, writer), [])
      await p.eval(`${button('Use in comment')}.click()`)
      await p.waitFor("document.querySelector('.inspect pre')?.textContent.includes('Revised by a human')")
      assert.equal(await p.eval("document.querySelector('.rail textarea').value"), '')
      await p.eval(`${button('Use in comment')}.click()`)
      await p.waitFor("document.querySelector('.rail textarea').value.includes('Revised by a human')")
      assert.equal(canvi(['comment', 'ls', f.id]), '')
    } finally {
      await p.close()
    }
  })

  await test('limits: forbid oversize selections and machine delivery before writes and on later claims', async () => {
    const f = noteFixture(),
      folder = 'Private node settings'
    canvi(['mv', f.id, folder])
    const route = '/api/me/context?folder=' + encodeURIComponent(folder)
    let version
    const change = async (options) => {
      const resp = await http('PUT', route, { body: JSON.stringify({ version, ...options }) })
      assert.equal(resp.status, 200)
      version = (await resp.json()).version
    }
    const path = '_chats/check'
    const request = () =>
      http('PUT', '/api/a/' + f.id + '/d/' + path, {
        body: JSON.stringify({
          host: 'local',
          owner: 'owner@test',
          agent: 'requested',
          title: 'Question',
          msgs: [{ by: 'owner@test', text: 'Do this', time: new Date().toISOString() }],
        }),
      })
    await change({ budget: 50 })
    deny(['select', f.id, f.target], '', 400)
    assert.equal((await request()).status, 400)
    await change({ hosts: ['unrelated'] })
    assert.equal((await request()).status, 400)
    await change({ hosts: ['local'], budget: 4096 })
    const created = await request()
    assert.equal(created.status, 200)
    const d = await created.json()
    const claim = (attempt) =>
      http('POST', '/api/a/' + f.id + '/delivery/' + path, {
        headers: { 'X-Canvi-Actor': JSON.stringify({ host: 'local' }) },
        body: JSON.stringify({ id: 'one', attempt, revision: d.v, time: d.time }),
      })
    assert.equal((await claim(1)).status, 200)
    await change({ paused: true })
    assert.equal((await claim(2)).status, 400)
    await change({ hosts: ['local'] })
    assert.equal((await claim(2)).status, 200)
  })

  const experiment = (id, body, user = 'owner@test') =>
    http(body ? 'POST' : 'GET', '/api/a/' + id + '/experiment', { headers: { 'X-Dev-User': user }, body: body && JSON.stringify(body) })
  const pick = (x) => ({ action: x.action, key: x.key, approve: x.digest })

  await test('experiment: fork privately, pick one change, reject outdated acceptance and restore', async () => {
    const f = noteFixture()
    f.propose(f.start())
    const update = (id, path, text) => canvi(['doc', 'update', id, path, JSON.stringify({ text })])
    canvi(['doc', 'set', f.id, 'shapes/b', '{"kind":"note","text":"Other"}'])
    canvi(['doc', 'set', f.id, 'users/owner@test/secret', '"private"'])
    canvi(['comment', 'add', f.id, 'Confidential'])
    assert.equal((await experiment(f.id, { action: 'create' }, reader)).status, 403)
    const copy = await (await experiment(f.id, { action: 'create' })).json()
    assert.ok(copy.id && copy.id !== f.id)
    assert.equal(copy.access, 'private')
    assert.equal(copy.subs, undefined)
    assert.equal(copy.grants, undefined)
    assert.deepEqual(inbox(copy.id), [])
    deny(['get', copy.id], reader, 404)
    deny(['doc', 'get', copy.id, 'users/owner@test/secret'], '', 404)
    assert.equal(canvi(['comment', 'ls', copy.id]), '')
    const changes = async () => (await (await experiment(copy.id)).json()).changes
    assert.deepEqual(await changes(), [])
    update(copy.id, f.target, 'Pilot 1')
    const stale = (await changes())[0]
    update(copy.id, f.target, 'Pilot 2')
    assert.equal((await experiment(copy.id, pick(stale))).status, 409)
    update(copy.id, 'shapes/b', 'Other 2')
    const previews = await changes()
    const a = previews.find((x) => x.key.endsWith('pilot')),
      b = previews.find((x) => x.key.endsWith('/b'))
    assert.equal((await experiment(copy.id, pick(a))).status, 200)
    assert.equal(f.get().data.text, 'Pilot 2')
    assert.equal(run(['doc', 'get', f.id, 'shapes/b']).data.text, 'Other')
    assert.equal((await experiment(copy.id, pick(a))).status, 409)
    const undo = (await changes()).find((x) => x.action === 'restore')
    assert.equal((await experiment(copy.id, pick(undo))).status, 200)
    assert.deepEqual(f.get().data, f.before)
    assert.equal((await experiment(copy.id, pick(b))).status, 200)
    const undoB = (await changes()).find((x) => x.action === 'restore')
    update(f.id, 'shapes/b', 'Human')
    assert.equal((await experiment(copy.id, pick(undoB))).status, 409)
    assert.equal(run(['doc', 'get', f.id, 'shapes/b']).data.text, 'Human')
    canvi(['mv', copy.id, 'Elsewhere'])
    assert.equal((await experiment(copy.id)).status, 404)
  })

  await test('experiment: create from the viewer and review an individual text file', async () => {
    const id = idOf(canvi(['publish', file('branch.html', '<title>Release</title>First')]))
    const p = await browser.open(url + '/a/' + id)
    try {
      await p.waitFor(`!!${button('Experiments')}`)
      await p.eval(`${button('Experiments')}.click()`)
      await p.waitFor(`!!${button('Create private copy')}`)
      await p.eval(`${button('Create private copy')}.click()`)
      await p.waitFor(`location.pathname!=='/a/${id}' && document.querySelector('.title').value.includes('Experiment')`)
      const copy = await p.eval("location.pathname.split('/').pop()")
      canvi(['edit', copy, 'index.html', '--old', 'First', '--new', 'Second'])
      await p.eval(`${button('Experiments')}.click()`)
      await p.waitFor(`!!${button('Apply to original')}`)
      await p.eval(`${button('Apply to original')}.click()`)
      await p.waitFor(`!!${button('Restore original')}`)
      assert.match(canvi(['get', id, 'index.html']), /Second/)
      await p.eval(`${button('Restore original')}.click()`)
      await p.waitFor("document.querySelector('.inspect')?.textContent.includes('Original restored.')")
      assert.match(canvi(['get', id, 'index.html']), /First/)
    } finally {
      await p.close()
    }
  })

  await test('refresh: snapshots require exact per-object approval, protect manual edits and reject stale inputs', async () => {
    const f = noteFixture(),
      baseTime = Date.now() - 60000
    const item = (path, text) => ({ path, values: { text } })
    const original = item(f.target, 'Deploy')
    const snapshot = (n, items = [original]) => ({
      source: 'Release check',
      observedAt: new Date(baseTime + n * 1000).toISOString(),
      items,
    })
    const args = (data) => ['refresh', f.id, file('snapshot.json', JSON.stringify(data))]
    const initial = snapshot(1, [original, item('shapes/other', 'Tested')])
    deny(args(initial), '', 404)
    assert.equal(f.get().v, 1)
    canvi(['doc', 'set', f.id, 'shapes/other', '{"kind":"note","text":"Waiting"}'])
    const [planned, untouched] = run(args(initial))
    assert.equal(planned.state, 'update')
    deny(args(initial), writer, 403)
    deny([...args(initial), '--approve', untouched.digest + 'bad'], '', 409)
    const accepted = run([...args(initial), '--approve', planned.digest])
    assert.equal(accepted[0].state, 'current')
    assert.equal(accepted[1].state, 'update')
    assert.equal(run(['doc', 'get', f.id, 'shapes/other']).v, 1)
    assert.equal(f.get().data.fill, f.before.fill)
    assert.equal(f.get().data.text, 'Deploy')
    assert.equal(run(args(snapshot(0)))[0].state, 'older observation')
    assert.equal(run(args(snapshot(1, [item(f.target, 'Different')])))[0].state, 'inconsistent observation')
    const change = snapshot(2, [item(f.target, 'Ready')])
    const [fresh] = run(args(change))
    canvi(['doc', 'update', f.id, f.target, '{"text":"Human edit"}'])
    deny([...args(change), '--approve', fresh.digest], '', 409)
    const [blocked] = run(args(change))
    assert.equal(blocked.state, 'manual edit')
    deny([...args(change), '--approve', blocked.digest], '', 409)
    const [kept] = run([...args(change), '--approve', blocked.digest, '--keep'])
    assert.equal(kept.state, 'kept current')
    assert.equal(run(args(change))[0].state, 'kept current')
    assert.equal(run(args(snapshot(2, [item(f.target, 'Different')])))[0].state, 'inconsistent observation')
    assert.equal(f.get().data.text, 'Human edit')
    assert.equal(run(args(snapshot(3)))[0].state, 'update')
    deny(args(snapshot(3, [item('users/owner@test/prefs', 'private')])), '', 400)
    deny(args(snapshot(3, [original, original])), '', 400)
    deny(args(snapshot(3, [item(f.target, 'x'.repeat(8200))])), '', 400)
  })

  await test('refresh: sheet owner previews and accepts a plain value without evaluating input', async () => {
    const id = idOf(canvi(['new', 'sheet', '--title', 'Checklist']))
    canvi(['doc', 'set', id, 'rows/a', '{"a":"Old","b":"Preserve"}'])
    const snapshot = { source: 'Inventory', observedAt: new Date().toISOString(), items: [{ path: 'rows/a', values: { a: '=1+2' } }] }
    deny(['refresh', id, file('formula.json', JSON.stringify(snapshot))], '', 400)
    snapshot.items[0].values.a = 'Ready'
    const p = await browser.open(url + '/a/' + id)
    try {
      await p.waitFor(`!!${button('Refresh from data')}`)
      await p.eval(`${button('Refresh from data')}.click()`)
      await p.waitFor(`!!${button('Preview snapshot')}`)
      await p.eval(
        `document.querySelector('.inspect textarea').value = ${JSON.stringify(JSON.stringify(snapshot))}; ${button('Preview snapshot')}.click()`
      )
      await p.waitFor(`!!${button('Apply this update')}`)
      assert.equal(run(['doc', 'get', id, 'rows/a']).v, 1)
      await p.eval(`${button('Apply this update')}.click()`)
      await p.waitFor("document.querySelector('.inspect')?.textContent.includes('rows/a · current')")
      assert.deepEqual(run(['doc', 'get', id, 'rows/a']).data, { a: 'Ready', b: 'Preserve' })
    } finally {
      await p.close()
    }
  })

  await test('workflow: dependency gates, interruption, approval, privacy and sanitized recipes', async () => {
    const route = '/api/me/workflow?folder=Release'
    let version
    const steps = [
      { title: 'Secret idea', kind: 'research' },
      { title: 'Owner sign-off', kind: 'approval', needs: [0] },
      { title: 'Prepare', kind: 'implement', needs: [1] },
    ]
    const update = async (action, fields = {}, code = 200) => {
      const res = await http('POST', route, { body: JSON.stringify({ version, action, ...fields }) })
      assert.equal(res.status, code)
      const data = await res.json()
      if (code === 200) version = data.version
      return data
    }
    await update('plan', { steps: [{ ...steps[0], needs: [1] }, steps[1]] }, 400)
    await update('plan', { steps: [{ kind: 'implement', title: 'Unapproved' }] }, 400)
    await update('plan', { steps })
    await update('start', { step: 2 }, 400)
    await update('start', { step: 0, version: 'stale' }, 409)
    const active = await update('start', { step: 0 })
    assert.match(active.packets[0], /Secret idea/)
    assert.equal(active.results[0].bytes, Buffer.byteLength(active.packets[0]))
    await update('pause', { step: 0, result: 'Waiting for estimate' })
    await update('start', { step: 0 })
    await update('complete', { step: 0, result: 'Local test result' })
    await update('start', { step: 1 }, 409)
    await update('approve', { step: 1, result: 'Proceed with pilot' })
    const next = await update('start', { step: 2 })
    assert.match(next.packets[2], /Proceed with pilot/)
    const saved = await update('saveRecipe')
    assert.doesNotMatch(JSON.stringify(saved.recipe), /Secret idea|Local test|Proceed with pilot|sign-off/)
    const otherPlan = await (await http('GET', route, { headers: { 'X-Dev-User': other } })).json()
    assert.ok(!otherPlan.steps)
    const reset = await update('reuse')
    assert.ok(reset.results.every((x) => !x.state && !x.result))
    await update('start', { step: 2 }, 400)
    await update('forget')
  })

  await test('workflow: render parallel dependencies and progress through a manual step', async () => {
    canvi(['new', 'whiteboard', '--title', 'Demo', '--folder', 'Workflow demo'])
    const p = await browser.open(url + '/?work=workflow&folder=Workflow%20demo')
    try {
      await p.resize(390, 720)
      await p.waitFor(`!!${button('Create plan')}`)
      await p.eval(`${button('Create plan')}.click(); ${button('Save plan')}.click()`)
      await p.waitFor("document.querySelectorAll('.workflow-graph svg path').length === 7")
      assert.equal(await p.eval("document.querySelectorAll('.workflow-lane')[1].children.length"), 2)
      assert.ok(await p.eval("document.querySelector('.work-page').scrollWidth<=document.querySelector('.work-page').clientWidth"))
      await p.eval(`${button('Start step')}.click()`)
      await p.waitFor(`!!${button('Record result')}`)
      await p.eval(`document.querySelector('.step-panel textarea').value='First answer'; ${button('Record result')}.click()`)
      await p.waitFor("document.querySelectorAll('.workflow-step.ready').length === 2")
      await p.send('Page.reload')
      await p.waitFor("document.querySelector('.step-panel')?.textContent.includes('First answer')")
    } finally {
      await p.close()
    }
  })

  await test('voice: synthetic recording, cancellation, confirmation, restricted playback and removal', async () => {
    const f = noteFixture(),
      p = await f.open()
    const click = (label) => p.eval(`${button(label)}.click()`)
    const threads = () => run(['doc', 'ls', f.id, '_comments'])
    try {
      await p.waitForFrame("document.querySelector('.note')?.textContent === 'Wait for the next drill'")
      await p.eval("document.querySelectorAll('.tools > button').forEach(b=>{if(b.textContent.startsWith('Comments'))b.click()})")
      await p.eval(
        "document.querySelector('.rail form input').value='Wait for the next drill'; document.querySelector('.rail form').requestSubmit()"
      )
      await p.waitFor(`!!${button('Record feedback')}`)
      // A real MediaRecorder encodes an oscillator. No capture permission,
      // external device or recorded speech is used by this test.
      await p.eval(`window.synth = new AudioContext();
        window.destination = () => {
          const osc = synth.createOscillator(), output = synth.createMediaStreamDestination()
          osc.connect(output); osc.start()
          window.track = output.stream.getAudioTracks()[0]
          return output.stream
        }
        navigator.mediaDevices.getUserMedia = async () => { throw new Error('permission denied') }`)
      const start = async () => {
        await click('Record feedback')
        await p.waitFor(`!!${button('Start recording')}`)
        await click('Start recording')
      }
      await start()
      await p.waitFor("document.querySelector('.inspect')?.textContent.includes('Microphone unavailable')")
      await p.key('Escape')
      await p.waitFor("!document.querySelector('.inspect')")
      await p.eval('navigator.mediaDevices.getUserMedia = async () => destination()')
      await start()
      await p.waitFor(`!!${button('Stop recording')}`)
      await click('Discard')
      await p.waitFor("track.readyState === 'ended'")
      assert.deepEqual(threads(), [])
      await start()
      await p.waitFor(`!!${button('Stop recording')}`)
      await p.eval('new Promise(done => setTimeout(done, 650))')
      await click('Stop recording')
      await p.waitFor("document.querySelector('.inspect audio')?.readyState >= 1 && track.readyState === 'ended'")
      assert.deepEqual(threads(), [])
      await click('Attach to comment')
      await p.waitFor(`!!${button('Voice annotation')}`)
      const [t] = threads()
      assert.equal(t.data.anchor.voice, t.id)
      assert.equal(t.data.agent, undefined)
      assert.doesNotMatch(JSON.stringify(t), /data:audio|audio\/webm/)
      const voice = '/api/a/' + f.id + '/voice/' + t.id
      const get = (user, method = 'GET') => http(method, voice, { headers: { 'X-Dev-User': user } })
      assert.equal((await get('outsider@test')).status, 404)
      assert.equal((await get(reader)).status, 200)
      assert.equal((await get(reader, 'DELETE')).status, 404)
      canvi(['share', f.id, '--revoke', reader])
      assert.equal((await get(reader)).status, 404)
      await click('Voice annotation')
      await p.waitFor("document.querySelector('.inspect audio')?.readyState>=1")
      await click('Remove recording')
      await p.waitFor("document.querySelector('.inspect')?.textContent.includes('Recording removed')")
      assert.equal((await get('owner@test')).status, 404)
      assert.equal(threads().length, 1)
    } finally {
      await p.close()
    }
  })

  await test('stale removal: a competing shape edit preserves its attached arrows', async () => {
    const f = noteFixture()
    canvi(['doc', 'set', f.id, 'shapes/db', '{"kind":"box","text":"Data","x":400,"y":20,"w":160}'])
    canvi(['doc', 'set', f.id, 'shapes/edge', '{"kind":"arrow","from":"pilot","to":"db"}'])
    const p = await f.open()
    try {
      await p.waitForFrame("document.querySelectorAll('line').length === 1")
      // Commit a concurrent edit just after selection and before the
      // shell sends the conditional delete to the server.
      await p.eval(`const request = window.fetch.bind(window)
        window.fetch = async (path, options) => {
          if (path.endsWith('/d/shapes/pilot') && options?.method === 'DELETE') {
            const res = await request(path, { method: 'PATCH', headers: { 'X-Canvi': '1' }, body: '{"text":"Keep the connection"}' })
            if (!res.ok) throw Error('Competing edit failed')
          }
          return request(path, options)
        }; true`)
      await p.frame(`(() => {
        const node=document.querySelector('.note')
        node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))
        dispatchEvent(new PointerEvent('pointerup'))
        document.getElementById('del').click()
      })()`)
      await p.waitForFrame("document.querySelector('.note')?.textContent==='Keep the connection'")
      assert.equal(f.get().v, 2)
      assert.equal(run(['doc', 'get', f.id, 'shapes/edge']).data.from, 'pilot')
    } finally {
      await p.close()
    }
  })

  await test('wait: wake the writer only for the named review and enforce revocation during a wait', async () => {
    const f = noteFixture(),
      r = f.propose(f.start())
    const query = '/api/a/' + f.id + '/reviews/' + r.id + '/wait?seconds=4&since='
    const wait = (actor, updated) => http('GET', query + encodeURIComponent(updated), { headers: { 'X-Dev-User': actor } })
    assert.equal((await wait(other, r.updated)).status, 404)
    const pending = wait(writer, r.updated)
    const message = run(feedback('ask', f.id, r, 'Why is this safe?'), reader)
    const response = await (await pending).json()
    assert.ok(response.changed)
    assert.equal(response.review.messages[0].text, 'Why is this safe?')
    const command = ['review', 'wait', f.id, r.id, '--seconds', '1', '--since']
    assert.equal(run([...command, r.updated], writer).changed, true)
    assert.equal(run([...command, message.updated], writer).changed, false)
    const revoked = wait(writer, message.updated)
    canvi(['review', 'revoke', f.id, r.id])
    assert.equal((await revoked).status, 404)
  })

  await test('wait: update notices retire a stale approval until the owner inspects the new version', async () => {
    const f = noteFixture(),
      r = f.propose(f.start()),
      p = await f.open(r)
    try {
      await p.waitFor(`!!${reviewButton('Approve and apply')}`)
      run(feedback('changes', f.id, r, 'Explain the rollback.'), reader)
      await p.waitFor(`${reviewButton('Approve and apply')}?.disabled`)
      run(
        [
          'review',
          'revise',
          f.id,
          r.id,
          file('changed-revision.json', JSON.stringify({ ...f.after, text: 'Allow eight minutes' })),
          '--if',
          '1',
          '--at',
          r.digest,
        ],
        writer
      )
      assert.equal(await p.eval("document.querySelector('.review-paper.green').textContent"), f.after.text)
      await p.eval(`${reviewButton('Refresh')}.click()`)
      await p.waitFor("document.querySelector('.review-paper.green')?.textContent === 'Allow eight minutes'")
      assert.equal(f.get().v, 1)
      canvi(['review', 'revoke', f.id, r.id])
      await p.waitFor(`${reviewStatus}?.includes('unavailable')`)
    } finally {
      await p.close()
    }
  })

  await test('wait: a revoke clears the view even after an unread message', async () => {
    const f = noteFixture(),
      r = f.propose(f.start()),
      p = await f.open(r)
    try {
      await p.waitFor(`!!${reviewButton('Approve and apply')}`)
      run(feedback('ask', f.id, r, 'What about Saturday?'), reader)
      await p.waitFor(`${reviewButton('Approve and apply')}?.disabled`)
      canvi(['review', 'revoke', f.id, r.id])
      await p.waitFor(`${reviewStatus}?.includes('unavailable')`, 3000)
      assert.equal(await p.eval("!!document.querySelector('.review-paper')"), false)
    } finally {
      await p.close()
    }
  })

  await test('undo review: owner restores one exact note once and preserves intervening work', async () => {
    const f = noteFixture(),
      r = f.propose(f.start())
    const undo = ['review', 'undo', f.id, r.id, '--if', '2', '--approve', r.digest]
    deny(undo, '', 409)
    run(apply(f.id, r))
    const decision = '/api/a/' + f.id + '/decisions/' + r.id
    const body = JSON.stringify({ digest: r.digest, choice: 'Pilot', why: 'Timing', claim: 'opinion' })
    assert.equal((await http('PUT', decision, { body })).status, 200)
    deny(undo, writer, 403)
    deny(undo, reader, 403)
    deny([...undo.slice(0, -1), 'wrong'], '', 403)
    deny([...undo.slice(0, 5), '1', '--approve', r.digest], '', 409)
    canvi(['doc', 'set', f.id, 'shapes/later', '{"kind":"note","text":"Unrelated"}'])
    const p = await f.open(r)
    try {
      await p.resize(390, 680)
      await p.waitFor(`!!${reviewButton('Undo this edit')}`)
      await p.eval(`${reviewButton('Undo this edit')}.focus()`)
      await p.key('Enter')
      await p.waitFor(`${reviewStatus}?.includes('Restored the original at revision 3')`)
      assert.equal(await p.eval(`!!${reviewButton('Undo this edit')}`), false)
      assert.equal(await p.eval(`!!${reviewButton('Approve and apply')}`), false)
    } finally {
      await p.close()
    }
    assert.equal(run(undo).undone, 3)
    assert.equal(show(f.id, r, reader).undone, 3)
    assert.equal(inbox(f.id)[0].state, 'revisit')
    assert.equal(inbox(f.id, writer)[0].state, 'undone')
    assert.equal(run(['doc', 'get', f.id, 'shapes/later']).data.text, 'Unrelated')
    deny(apply(f.id, r), '', 409)
    assert.equal(f.get().v, 3)
    assert.deepEqual(f.get().data, f.before)
  })

  await test('undo review: block stale, recreated, archived or revoked targets', async () => {
    const f = noteFixture(),
      r = f.propose(f.start())
    const undo = ['review', 'undo', f.id, r.id, '--if', '2', '--approve', r.digest]
    run(apply(f.id, r))
    canvi(['archive', f.id])
    deny(undo, '', 409)
    canvi(['archive', f.id, '--undo'])
    canvi(['doc', 'update', f.id, f.target, '{"text":"Keep human edit"}'])
    deny(undo, '', 409)
    assert.equal(f.get().data.text, 'Keep human edit')
    assert.equal(show(f.id, r).undoBlocked, true)
    canvi(['doc', 'rm', f.id, f.target])
    deny(undo, '', 409)
    for (let i = 0; i < 2; i++) canvi(['doc', 'set', f.id, f.target, JSON.stringify(f.after)])
    assert.equal(f.get().v, 2)
    deny(undo, '', 409)
    canvi(['share', f.id, '--revoke', reader])
    deny(undo, '', 410)
    assert.equal(f.get().v, 2)
    assert.deepEqual(f.get().data, f.after)
  })

  await test('origin: link an existing pin and its review privately, preserve replies, detach on recreation', async () => {
    const f = noteFixture(),
      tid = 'originpin',
      path = '_comments/' + tid
    const original = {
      anchor: { kind: 'pin', object: '@pilot', revision: 1, text: f.before.text, points: [[0.25, 0.5]] },
      msgs: [{ by: 'owner@test', text: 'Check the timing.', time: new Date().toISOString() }],
      resolved: false,
    }
    const create = () => run(['doc', 'set', f.id, path, JSON.stringify(original)])
    const related = async (who) =>
      (await (await http('GET', '/api/me/inbox?artifact=' + f.id + '&comment=' + tid, { headers: { 'X-Dev-User': who } })).json()).items
    create()
    const p = await browser.open(url + '/a/' + f.id + '?comment=' + tid)
    try {
      await p.waitFor(`!!${button('Ask about this')}`)
      await p.eval(`document.querySelector('.rail textarea').value = 'Pending draft'; ${button('Ask about this')}.click()`)
      await p.waitFor(`!!${button('Preview request')}`)
      await p.eval(`${button('Preview request')}.click()`)
      await p.waitFor(`!!${button('Start review')}`)
      await p.eval(`(() => { const b = ${button('Start review')}, fields = b.form.elements
        fields[2].value = 'writer@test'; fields[3].value = 'reader@test'; b.click() })()`)
      await p.waitFor(`${reviewStatus}?.includes('Waiting for the writer')`)
      const rid = inbox(f.id, writer)[0].review
      const record = show(f.id, { id: rid }, writer)
      assert.equal(record.origin.id, tid)
      assert.equal(record.path, f.target)
      assert.doesNotMatch(canvi(['comment', 'ls', f.id]), new RegExp(rid))
      assert.deepEqual(await related(other), [])
      assert.equal((await related(reader))[0].review, rid)
      canvi(['comment', 'reply', f.id, tid, 'Monday?'])
      assert.equal((await related(writer))[0].review, rid)
      await p.eval(`${reviewButton('Show original comment')}.click()`)
      await p.waitFor("!document.querySelector('.note-review') && !!document.querySelector('.thread.linked')")
      assert.equal(await p.eval("document.querySelector('.rail textarea').value"), 'Pending draft')
      await p.waitFor(`!!${button('Related reviews')}`)
      await p.eval(`${button('Related reviews')}.click()`)
      await p.waitFor(`!!document.querySelector('.inspect [data-review="${rid}"]')`)
      await p.eval(`document.querySelector('.inspect [data-review="${rid}"]').click()`)
      await p.waitFor(`!!${reviewButton('Show original comment')}`)
      canvi(['doc', 'rm', f.id, path])
      create()
      assert.equal(show(f.id, record, writer).origin, undefined)
      await p.waitFor(`!!document.querySelector('.review-paper') && !${reviewButton('Show original comment')}`)
      assert.deepEqual(await related(writer), [])
      assert.equal(inbox(f.id, writer).length, 1)
      assert.equal(f.get().v, 1)
    } finally {
      await p.close()
    }
  })

  await test('origin: reject changed comments, unrelated anchors and unverified source links', async () => {
    const f = noteFixture(),
      id = 'comment123'
    const { data, ...item } = run(['select', f.id, f.target]).items[0]
    assert.equal(data.kind, 'note')
    const write = (object) =>
      run([
        'doc',
        'set',
        f.id,
        '_comments/' + id,
        JSON.stringify({
          anchor: { kind: 'pin', object, revision: 1, text: 'Test', points: [[0, 0]] },
          msgs: [{ by: 'owner@test', text: 'Check', time: new Date().toISOString() }],
        }),
      ])
    const start = (doc, expected = item) =>
      http('POST', '/api/a/' + f.id + '/reviews', {
        body: JSON.stringify({
          kind: 'doc',
          path: f.target,
          writer,
          reviewer: reader,
          expected,
          origin: { id, revision: doc.v, time: doc.time },
        }),
      })
    const wrong = write('@wrong')
    assert.equal((await start(wrong)).status, 400)
    canvi(['doc', 'rm', f.id, '_comments/' + id])
    const before = write('@pilot')
    assert.equal((await start(before, null)).status, 400)
    canvi(['comment', 'reply', f.id, id, 'Different question'])
    assert.equal((await start(before)).status, 400)
    assert.deepEqual(inbox(f.id, writer), [])
  })

  await test('agent CLI: a misspelled or ambiguous review option must never weaken the requested scope', () => {
    const f = noteFixture()
    const open = ['review', 'open', f.id, 'doc', f.target, '--writer', writer, '--reviewer', reader]
    for (const extra of [['--evidnce', 'shapes/other'], ['--against'], ['--writer', writer], ['--objective', '--against']]) {
      assert.match(canvi([...open, ...extra], { fails: true }), /review option/)
    }
    assert.deepEqual(inbox(f.id), [])
    const r = f.propose(f.start())
    assert.match(canvi([...apply(f.id, r), '--dry-run'], { fails: true }), /review option/)
    assert.equal(f.get().v, 1)
  })

  await test('workspace: load tools and their styles only after leaving the gallery', async () => {
    const p = await browser.open(url + '/')
    const styles = 'document.querySelectorAll(\'link[href="/_/work.css"]\')'
    const requested =
      "performance.getEntriesByType('resource').filter(r => /\\/_(?:\\/)(?:work|workflow|inbox|review)\\.(?:js|css)$/.test(r.name)).length"
    try {
      await p.waitFor('!!document.querySelector(\'.menu a[href*="inbox=1"]\')')
      assert.equal(await p.eval(requested), 0)
      await p.eval('document.querySelector(\'.menu a[href*="inbox=1"]\').click()')
      await p.waitFor("!!document.querySelector('.inbox-items')")
      assert.equal(await p.eval(styles + '.length'), 1)
      await p.eval('document.querySelector(\'.menu a[href*="work=decisions"]\').click()')
      await p.waitFor("!!document.querySelector('.work-content')")
      assert.equal(await p.eval(styles + '.length'), 1)
    } finally {
      await p.close()
    }
  })

  await test('second opinion: only the owner can record or count a change of mind and its cost', async () => {
    const f = noteFixture()
    const r = f.propose(f.start())
    run(apply(f.id, r))
    const entry = '/api/a/' + f.id + '/decisions/' + r.id
    const write = (body, user = 'owner@test') =>
      http('PUT', entry, {
        body: JSON.stringify({ choice: 'Pilot', why: 'Cost', claim: 'opinion', digest: r.digest, ...body }),
        headers: { 'X-Dev-User': user },
      })
    const counts = async (user) =>
      (await (await http('GET', '/api/me/journal?artifact=' + f.id, { headers: { 'X-Dev-User': user } })).json()).opinions
    assert.equal((await write({ extraMinutes: 3 })).status, 400)
    assert.equal((await write({ opinion: 'changed', extraMinutes: -1 })).status, 400)
    assert.equal((await write({ opinion: 'changed' }, reader)).status, 403)
    const p = await f.open(r)
    try {
      await p.waitFor(`!!${button('Save decision')}`)
      await p.eval(`(() => {
        const b = ${button('Save decision')}
        b.closest('details').open = true
        b.form.elements[1].value = 'More margin'
        b.form.querySelector('[aria-label="Second opinion"]').value = 'changed'
        b.form.querySelector('[aria-label="Extra minutes"]').value = '7'
        b.click()
      })()`)
      await p.waitFor("document.querySelector('.note-review a')?.textContent === 'Open saved decision'")
      await p.eval("document.querySelector('.note-review a').click()")
      await p.waitFor("document.querySelector('.work-content')?.textContent.includes('1 of 1 changed your choice')")
      assert.deepEqual(await counts('owner@test'), { changed: 1, confirmed: 0, unsure: 0, minutes: 7, timed: 1 })
      assert.equal(await counts(writer), undefined)
      assert.equal((await write({ opinion: 'unsure', version: 1 })).status, 200)
      assert.deepEqual(await counts('owner@test'), { changed: 0, confirmed: 0, unsure: 1, minutes: 0, timed: 0 })
      assert.equal((await write({ version: 2 })).status, 200)
      assert.equal(await counts('owner@test'), undefined)
    } finally {
      await p.close()
    }
  })
}
