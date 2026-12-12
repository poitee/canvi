// A minimal headless-Chromium driver for the end-to-end tests: start the
// browser, open a page, run script in it or in its artifact frame, read the
// console. It speaks the DevTools protocol over Node's built-in WebSocket.

import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export async function launch({ pollMs = 100 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'canvi-chrome-'))
  const bin = process.env.CHROME || 'chromium'
  // Minimize browser setup and background activity in the disposable profile.
  const proc = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync',
    '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--window-size=1280,800', 'about:blank',
  ], { stdio: 'ignore' })
  let ws, launchError
  const closed = new Promise(resolve => proc.once('close', resolve))
  proc.once('error', err => { launchError = err })
  const kill = () => { if (proc.pid && proc.exitCode === null && proc.signalCode === null) proc.kill() }
  process.once('exit', kill)
  async function close() {
    process.removeListener('exit', kill)
    ws?.close()
    kill()
    const force = setTimeout(() => proc.kill('SIGKILL'), 3000)
    await closed
    clearTimeout(force)
    rmSync(dir, { recursive: true, force: true, maxRetries: 6 })
  }
  try {
    const portFile = join(dir, 'DevToolsActivePort')
    for (let i = 0; !existsSync(portFile); i++) {
      if (launchError) throw launchError
      if (proc.exitCode !== null || proc.signalCode !== null || i > 100) throw new Error('chromium did not start')
      await sleep(100)
    }
    const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n')
    ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('browser connection timed out')), 5000)
      ws.onopen = () => { clearTimeout(timer); resolve() }
      ws.onerror = () => { clearTimeout(timer); reject(new Error('browser connection failed')) }
    })
  } catch (err) {
    await close()
    throw err
  }
  let seq = 0
  const waiting = new Map(), handlers = new Set()
  ws.onclose = () => {
    handlers.clear()
    for (const { fail, timer } of waiting.values()) {
      clearTimeout(timer)
      fail(new Error('browser closed'))
    }
    waiting.clear()
  }
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.id && waiting.has(m.id)) {
      const { ok, fail, timer } = waiting.get(m.id)
      clearTimeout(timer)
      waiting.delete(m.id)
      m.error ? fail(new Error(m.error.message)) : ok(m.result)
    } else handlers.forEach(h => h(m))
  }
  const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
    const id = ++seq
    if (ws.readyState !== WebSocket.OPEN) return fail(new Error('browser closed'))
    ws.send(JSON.stringify({ id, method, params, sessionId }))
    const timer = setTimeout(() => waiting.delete(id) && fail(new Error(method + ' got no answer')), 5000)
    waiting.set(id, { ok, fail, timer })
  })

  // open returns a page: the shell is one target, its sandboxed artifact frame another.
  async function open(url, headers) {
    const logs = [], sessions = new Map() // sessionId -> target info, for this page's frames only
    let sessionId
    const handle = m => {
      if (m.sessionId !== sessionId && !sessions.has(m.sessionId)) return // another page's traffic
      if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId)
      if (m.method === 'Target.attachedToTarget') {
        sessions.set(m.params.sessionId, m.params.targetInfo)
        send('Runtime.enable', {}, m.params.sessionId).catch(() => {})
        send('Page.enable', {}, m.params.sessionId).catch(() => {})
        send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, m.params.sessionId).catch(() => {})
      }
      if (m.method === 'Target.targetInfoChanged') for (const [s, t] of sessions) if (t.targetId === m.params.targetInfo.targetId) sessions.set(s, m.params.targetInfo)
      if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.args.map(a => a.value ?? a.description).join(' '))
      if (m.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
      if (m.method === 'Page.javascriptDialogOpening') {
        logs.push('dialog: ' + m.params.message)
        send('Page.handleJavaScriptDialog', { accept: true }, m.sessionId).catch(() => {})
      }
      if (m.method === 'Log.entryAdded') logs.push(`${m.params.entry.level}: ${m.params.entry.text}`)
    }
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    handlers.add(handle)
    await send('Page.enable', {}, sessionId)
    await send('Runtime.enable', {}, sessionId)
    await send('Log.enable', {}, sessionId)
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId)
    if (headers) { // lets a page be opened as another tailnet user
      await send('Network.enable', {}, sessionId)
      await send('Network.setExtraHTTPHeaders', { headers }, sessionId)
    }
    await send('Page.navigate', { url }, sessionId)

    const evalIn = async (sid, expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sid)
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result.value
    }
    // The artifact frame has an opaque origin, so Chromium runs it out of process.
    const frameSession = src => [...sessions].find(([, t]) => t.type === 'iframe' && (src ? t.url === src : t.url.includes('/c/')))?.[0]
    const until = async (what, fn, ms = 8000) => {
      for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(pollMs)) {
        try {
          const v = await fn()
          if (v) return v
        } catch {}
      }
      throw new Error(`timed out waiting for ${what}\nconsole:\n${logs.join('\n')}`)
    }
    return {
      logs,
      eval: expr => evalIn(sessionId, expr),
      frame: async (expr, src) => evalIn(await until('the artifact frame', () => frameSession(src)), expr),
      until,
      waitFor: (expr, ms) => until(expr, () => evalIn(sessionId, expr), ms),
      waitForFrame: (expr, ms, src) => until('frame: ' + expr, async () => {
        const sid = frameSession(src)
        return sid && evalIn(sid, expr)
      }, ms),
      screenshot: async file => writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64')),
      resize: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 }, sessionId),
      key: async k => { // a real keystroke, wherever the keyboard is: a character, or a key by its name
        const [code, text] = { Enter: [13, '\r'], Tab: [9, '\t'], Backspace: [8], ArrowDown: [40], Escape: [27] }[k] || [undefined, k]
        for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: code && k, windowsVirtualKeyCode: code, text: type === 'keyDown' ? text : undefined }, sessionId)
      },
      downloads: dir => send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir }), // where a saved file lands
      send: (method, params) => send(method, params, sessionId),
      close: () => {
        handlers.delete(handle)
        sessions.clear()
        return send('Target.closeTarget', { targetId })
      },
    }
  }
  return { open, close }
}
