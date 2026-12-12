// Compare two local builds against a disposable store. No service, profile
// or data directory supplied by the caller is used.
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { tmpdir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const previous = resolve(process.argv[2] || '.'), candidate = resolve(process.argv[3] || './canvi')
const rounds = Number(process.env.RUNS || 8)
if (!process.argv[2] || previous === candidate || !Number.isSafeInteger(rounds) || rounds < 1) {
  throw new Error('Usage: node test/navigation.mjs PREVIOUS [CANDIDATE]')
}
const root = mkdtempSync(join(tmpdir(), 'canvi-nav-'))
process.env.TMPDIR = root
const env = { ...process.env, HOME: root, CANVI_URL: '', CANVI_USER: '', T3CODE_THREAD_ID: '' }
const host = '127.0.0.1'
const ms = start => Number((performance.now() - start).toFixed(3))

async function instance(bin, data, run) {
  const tmp = createServer().listen(0, host)
  await once(tmp, 'listening')
  const addr = host + ':' + tmp.address().port
  await new Promise(done => tmp.close(done))
  const base = 'http://' + addr
  const server = spawn(bin, ['serve', '--addr', addr, '--dev-user', 'reader@test', '--data', join(root, data)],
    { env, stdio: ['ignore', 'ignore', 'inherit'] })
  async function api(path, method = 'GET', body, user = 'reader@test') {
    const res = await fetch(base + '/api' + path, { method, headers: { 'X-Canvi': '1',
      'Content-Type': 'application/json', 'X-Dev-User': user }, body: JSON.stringify(body) })
    assert.equal(res.status, 200, method + ' ' + path)
    return res.json()
  }
  try {
    for (let i = 0; ; i++) {
      if (server.exitCode !== null || i >= 200) throw Error('Server did not start')
      if (await fetch(base + '/api/me').then(r => r.ok, () => false)) break
      await delay(20)
    }
    await run(api, base, server.pid)
  } finally {
    if (server.exitCode === null && server.kill()) await once(server, 'exit')
  }
}

async function populate(api) {
  for (let i = 0; i < 1000; i++) {
    const result = await api('/a', 'POST', { type: 'doc', title: 'Plan ' + i, folder: 'Project ' + i % 10 })
    assert.ok(result.artifact.id)
  }
  await api('/a', 'POST', { type: 'doc', title: 'Private control' }, 'other@test')
}

async function sample(api, base, pid, build, run) {
  const path = '/a?gallery=1&limit=50&type=doc'
  const verify = page => {
    assert.equal(page.total, 1000)
    assert.equal(page.items.length, 50)
    assert.equal(new Set(page.items.map(a => a.id)).size, 50)
    assert.ok(page.items.every(a => a.owner === 'reader@test' && a.type === 'doc'))
    assert.equal(page.kinds.doc, 1000)
    assert.equal(page.recent.length, 8)
  }
  const start = performance.now()
  const first = await api(path)
  const firstMs = ms(start)
  verify(first)
  const newest = first.items[0].id
  const renamed = 'Selected ' + run
  const warm = [], dom = [], frame = [], list = []
  for (let n = 0; n < 12; n++) {
    const t = performance.now()
    const page = await api(path)
    warm.push(ms(t))
    verify(page)
    assert.equal(page.items[0].id, newest)
  }
  await api('/a/' + newest, 'PATCH', { title: renamed })
  const t = performance.now()
  const after = await api(path)
  const afterMs = ms(t)
  verify(after)
  assert.equal(after.items[0].title, renamed)
  assert.equal(after.recent[0].title, renamed)
  const profile = await launch({ pollMs: 20 })
  try {
    const p = await profile.open(base + '/')
    await p.send('Page.bringToFront')
    await p.waitFor("document.visibilityState === 'visible'")
    await p.waitFor("!!document.querySelector('.gallery-layout')")
    await p.eval("if (!document.querySelector('.items.compact')) document.querySelector('.gallery-layout').click()")
    await p.waitFor("document.querySelectorAll('.items.compact .item').length===50")
    // Alternate between two existing sidebar links in one tab. Time the real
    // navigation to the new list and then through two animation callbacks.
    for (let n = 0; n < 8; n++) {
      const href = n % 2 === 0 ? '/?type=doc' : '/'
      const result = await p.eval(`(async () => {
        performance.clearResourceTimings()
        const link = document.querySelector('.menu a[href="${href}"]')
        const start = performance.now()
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { watch.disconnect(); reject(Error('list timeout')) },3000)
          const watch = new MutationObserver(() => {
            if (document.querySelectorAll('.items.compact .item').length !== 50 || link.isConnected) return
            clearTimeout(timer)
            watch.disconnect()
            resolve()
          })
          watch.observe(document.querySelector('#app'), { childList: true, subtree: true })
          link.click()
        })
        const dom = performance.now() - start
        await new Promise((done, reject) => {
          const timeout = setTimeout(() => reject(Error('no frame while ' + document.visibilityState)), 1500)
          requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timeout); done() }))
        })
        const frame = performance.now() - start
        const requests = performance.getEntriesByType('resource').filter(r=>new URL(r.name).pathname==='/api/a')
        return {dom, frame, count:requests.length, list:requests[0]?.duration, frames:document.querySelectorAll('iframe').length,
          name:document.querySelector('.item b').textContent, route: location.pathname + location.search }
      })()`)
      assert.equal(result.count, 1)
      assert.equal(result.name, renamed)
      assert.equal(result.frames, 0)
      assert.equal(result.route, href)
      assert.ok(result.list > 0 && result.frame >= result.dom)
      dom.push(result.dom)
      frame.push(result.frame)
      list.push(result.list)
    }
    assert.ok(!p.logs.some(x => x.includes('EXCEPTION')))
    await p.close()
  } finally { await profile.close() }
  const rssKiB = Number(readFileSync('/proc/' + pid + '/status','utf8').match(/VmRSS:\s+(\d+)/)[1])
  console.log(JSON.stringify({ build, run, host: hostname(), firstMs, warm, afterMs, list, dom, frame, rssKiB }))
}

try {
  await instance(previous, 'fixture', populate)
  const builds = { previous, candidate }
  for (const label of Object.keys(builds)) cpSync(join(root, 'fixture'), join(root, label), { recursive: true })
  for (let run = 1; run <= rounds; run++) {
    const order = Object.keys(builds)
    if (run % 2 === 0) order.reverse()
    for (const label of order) {
      await instance(builds[label], label, (api, base, pid) => sample(api, base, pid, label, run))
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 6 })
}
