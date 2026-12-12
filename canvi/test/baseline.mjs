// Linux, Node 22+, Chrome. Build Canvi first, then run node test/baseline.mjs.
// Writes one JSON record per scenario. All data and browser profiles are temporary.
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const candidate = fileURLToPath(new URL('../canvi', import.meta.url))
const paired = process.argv[2] === '--gallery'
if (process.argv.length !== (paired ? 4 : 2)) throw Error('Usage: node test/baseline.mjs [--gallery PATH_TO_PREVIOUS_BINARY]')
const previous = paired && resolve(process.argv[3])
if (previous === candidate) throw Error('Keep the previous binary in a separate file')
const host = '127.0.0.1'
const ticks = Number(execFileSync('getconf', ['CLK_TCK']))
const pageSize = Number(execFileSync('getconf', ['PAGESIZE']))
const read = file => readFileSync(file, 'utf8')
const round = n => Number(n.toFixed(2))

// Count only HTTP traffic between the two browser tabs and this Canvi instance.
// CLI setup uses the direct port. The transparent proxy also covers event streams.
async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

function serverStats(pid) {
  const stats = read('/proc/' + pid + '/stat').split(' ')
  return { cpu: (+stats[13] + +stats[14]) / ticks, rss: +stats[23] * pageSize }
}

async function sample(run, scenario, bin) {
  const dir = mkdtempSync(join(tmpdir(), 'canvi-perf-'))
  const reserve = createServer()
  const port = await listen(reserve)
  await new Promise(resolve => reserve.close(resolve))
  let bytes = 0
  const sockets = new Set()
  const proxy = createServer(client => {
    const upstream = connect(port, host)
    for (const socket of [client, upstream]) {
      sockets.add(socket)
      socket.on('data', data => bytes += data.length)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => { client.destroy(); upstream.destroy() })
    }
    client.pipe(upstream).pipe(client)
  })
  const url = 'http://' + host + ':' + await listen(proxy)
  const direct = 'http://' + host + ':' + port
  const env = { ...process.env, HOME: dir, CANVI_URL: direct, CANVI_USER: '', T3CODE_THREAD_ID: '' }
  const cli = (...args) => execFileSync(bin, args, { env, encoding: 'utf8' })
  const server = spawn(bin, ['serve', '--data', join(dir, 'data'), '--addr', host + ':' + port,
    '--url', url, '--dev-user', 'owner@test'], { env, stdio: ['ignore', 'ignore', 'inherit'] })
  const browsers = []
  const oldTmp = process.env.TMPDIR
  try {
    await once(server, 'spawn')
    for (let i = 0; ; i++) {
      if (server.exitCode !== null || i === 100) throw Error('server did not start')
      if (await fetch(direct + '/').then(r => r.ok, () => false)) break
      await sleep(50)
    }
    let path = '/'
    if (scenario === 'gallery') {
      for (let i = 0; i < 1000; i++) {
        const response = await fetch(direct + '/api/a', { method: 'POST',
          headers: { 'X-Canvi': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Document ' + i, type: 'doc' }) })
        assert.equal(response.ok, true, await response.text())
      }
    }
    if (scenario === 'board') {
      const id = cli('new', 'whiteboard', '--title', 'Board').match(/^id: (\S+)/m)[1]
      const shapes = {}
      for (let i = 0; i < 500; i++) shapes['n' + i] = {
        kind: 'box', text: 'Box ' + i, x: i % 25 * 210, y: Math.floor(i / 25) * 100, w: 180 }
      const file = join(dir, 'shapes.json')
      writeFileSync(file, JSON.stringify(shapes))
      cli('doc', 'load', id, 'shapes', file)
      cli('share', id, '--grant', 'second@test=edit')
      path = '/a/' + id
    }
    process.env.TMPDIR = dir
    browsers.push(await launch({ pollMs: paired ? 10 : 100 }))
    if (scenario === 'board') browsers.push(await launch())
    const before = serverStats(server.pid)
    const start = performance.now()
    const users = scenario === 'board' ? ['owner@test', 'second@test'] : ['owner@test']
    const pages = await Promise.all(users.map(async (user, index) => {
      const p = await browsers[index].open(url + path, { 'X-Dev-User': user })
      if (scenario === 'board') {
        await p.waitForFrame("document.querySelectorAll('.shape').length === 500", 20000)
        assert.equal(await p.frame("(async()=> (await (await claude.use('user')).me()).role)()"), user === 'owner@test' ? 'owner' : 'edit')
      } else if (scenario === 'gallery') {
        await p.waitFor("document.querySelectorAll('.item').length === 50 && document.querySelector('.next').textContent.endsWith('of 1000')", 20000)
        await p.waitFor("!!document.querySelector('.item iframe.in')", 20000)
      } else await p.waitFor("!!document.querySelector('.side .sheet input') && document.querySelector('.empty')?.textContent.includes('Nothing here yet')")
      return p
    }))
    const readyMs = performance.now() - start
    await sleep(1500)
    const idle = serverStats(server.pid), idleBytes = bytes, t = performance.now()
    const result = { host: hostname(), run, scenario, readyMs: round(readyMs), loadBytes: bytes,
      loadCpuMs: round((idle.cpu - before.cpu) * 1000) }
    if (paired) {
      const timing = await pages[0].eval(`(() => {
        const lists = performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname === '/api/a')
        return { lists: lists.length, listCompleteMs: lists.at(-1)?.responseEnd,
          firstPaintMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime }
      })()`)
      console.log(JSON.stringify({ ...result, build: bin === candidate ? 'candidate' : 'previous',
        serverMiB: round(idle.rss / 1048576), ...timing }))
      return
    }
    await sleep(3000)
    const end = serverStats(server.pid)
    const elapsed = performance.now() - t
    result.serverMiB = round(end.rss / 1048576)
    result.idleCpuPct = round((end.cpu - idle.cpu) * 100000 / elapsed)
    result.idleBytes = bytes - idleBytes
    if (scenario === 'board') {
      await pages[1].send("Page.bringToFront")
      await pages[1].waitForFrame("document.visibilityState === 'visible'")
      const times = []
      for (let i = 0; i < 32; i++) times.push(await pages[1].frame(`(async () => {
        const world = document.getElementById('world'), view = document.getElementById('view')
        // Background tabs suspend animation callbacks. Fail the whole run
        // instead of including a pause or silently discarding a slow pan.
        const frame = () => new Promise((resolve, reject) => {
          const hidden = () => reject(Error('board hidden during pan'))
          if (document.hidden) return hidden()
          document.addEventListener('visibilitychange', hidden, { once: true })
          requestAnimationFrame(() => {
            document.removeEventListener('visibilitychange', hidden)
            if (document.hidden) hidden()
            else resolve()
          })
        })
        await frame()
        const before = world.style.transform, start = performance.now()
        view.dispatchEvent(new WheelEvent('wheel', { deltaX: 8, deltaY: 4, cancelable: true }))
        if (world.style.transform === before) throw Error('board did not move')
        await frame()
        return performance.now() - start
      })()`))
      times.sort((a, b) => a - b)
      result.panP50Ms = round(times[15])
      result.panP95Ms = round(times[30])
    }
    console.log(JSON.stringify(result))
  } finally {
    if (oldTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = oldTmp
    await Promise.all(browsers.map(browser => browser.close()))
    for (const socket of sockets) socket.destroy()
    proxy.close()
    if (server.exitCode === null && server.signalCode === null && server.kill()) await once(server, 'exit')
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

const rounds = Number(process.env.RUNS || (paired ? 10 : 3))
if (!Number.isSafeInteger(rounds) || rounds < 1) throw Error('RUNS must be a positive integer')
for (let run = 1; run <= rounds; run++) {
  if (paired) {
    const builds = [previous, candidate]
    if (run % 2 === 0) builds.reverse()
    for (const scenario of ['idle', 'gallery'])
      for (const bin of builds) await sample(run, scenario, bin)
  } else {
    for (const scenario of ['board', 'idle', 'gallery']) await sample(run, scenario, candidate)
  }
}
