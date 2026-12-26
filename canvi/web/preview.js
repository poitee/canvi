import { reads, serve } from './bridge.js'

const frame = document.querySelector('iframe')
const view = JSON.parse(frame.dataset.view)
const notice = document.querySelector('aside')
const link = notice.querySelector('a')
notice.querySelector('button').onclick = () => { notice.hidden = true }

// Install the read-only bridge before starting the sandboxed page. An
// outside link is a suggestion, never an instruction to navigate the panel.
serve(frame, reads(frame.dataset.id, () => view, frame.dataset.login, { pin: view.v }), message => {
  if (message.canvi !== 'open' || typeof message.url !== 'string' || !/^(https?:\/\/|mailto:)/.test(message.url)) return
  link.href = link.textContent = message.url.slice(0, 2000)
  notice.hidden = false
})
frame.src = view.src
