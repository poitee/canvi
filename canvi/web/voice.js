import { $, api, fill, me } from './shell.js'
import { button, hint, field, row } from './work.js'

const maxSize = 2 * 1024 * 1024
const audioURL = (dlg, blob) => {
  const url = URL.createObjectURL(blob)
  const player = $('audio', { src: url, controls: true, preload: 'metadata' })
  dlg.addEventListener('canvi:dismiss', () => { player.pause(); URL.revokeObjectURL(url) }, { once: true })
  return player
}

export async function play(board, id, dlg, body) {
  const path = '/a/' + board.id + '/voice/' + id
  try {
    const clip = await api('GET', path)
    if (!dlg.open) return
    const bytes = Uint8Array.from(atob(clip.data), ch => ch.charCodeAt(0))
    const player = audioURL(dlg, new Blob([bytes], { type: clip.mime }))
    const remove = button('Remove recording', async () => {
      if (!confirm('Delete this audio? Its text comment will stay.')) return
      try {
        await api('DELETE', path)
        player.pause()
        fill(body, 'Recording removed. The comment remains.')
      } catch { fill(body, 'Could not remove the recording. Check your access.') }
    })
    fill(body, hint(clip.by + ' · ' + Math.ceil(clip.seconds) + ' seconds'), player,
      (clip.by === me.login || board.role === 'owner') && row(remove))
  } catch { fill(body, 'Recording removed or no longer available.') }
}

export function record(board, anchor, caption, dlg, body, attached) {
  const type = window.MediaRecorder && ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find(t => MediaRecorder.isTypeSupported(t))
  if (!type || !navigator.mediaDevices?.getUserMedia) {
    fill(body, 'Recording is unavailable here. Close this window and type your comment instead.')
    return
  }
  const title = $('textarea', { rows: 2, value: caption, maxLength: 512 })
  const status = $('p', { role: 'status' })
  const discard = button('Discard', () => dlg.close())
  let stream, recorder, timeout, started, bytes = 0, failed = false
  const chunks = []
  function release() {
    clearTimeout(timeout)
    if (recorder?.state === 'recording') recorder.stop()
    stream?.getTracks().forEach(track => track.stop())
  }
  dlg.addEventListener('canvi:dismiss', release, { once: true })
  const start = button('Start recording', async () => {
    start.disabled = true
    status.textContent = 'Waiting for microphone permission…'
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!dlg.open) return release()
      recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 48000 })
      recorder.onerror = () => { failed = true; release() }
      recorder.ondataavailable = ({ data }) => {
        bytes += data.size
        if (bytes > maxSize) { failed = true; release() }
        else if (data.size) chunks.push(data)
      }
      recorder.onstop = () => {
        release()
        if (!dlg.open) return
        if (failed || !bytes) return fill(body, 'Recording failed or exceeded 2 MiB. Discard it and try a shorter message.', row(discard))
        const seconds = Math.min(60, (performance.now() - started) / 1000)
        const mime = type.split(';')[0]
        const blob = new Blob(chunks, { type: mime })
        const player = audioURL(dlg, blob)
        const attach = button('Attach to comment', async () => {
          attach.disabled = discard.disabled = true
          const reader = new FileReader()
          reader.onerror = () => { status.textContent = 'Cannot read recording.'; discard.disabled = false }
          reader.onload = async () => {
            if (!dlg.open) return
            status.textContent = 'Attaching recording…'
            try {
              await api('POST', '/a/' + board.id + '/voice', {
                anchor, caption: title.value.trim(), clip: { mime, seconds, data: reader.result.split(',')[1] },
              })
              if (dlg.open) { attached(); dlg.close() }
            } catch (e) {
              status.textContent = e.status === 409 ? e.message : 'Could not confirm attachment. Check the comments before retrying.'
              discard.disabled = false
            }
          }
          reader.readAsDataURL(blob)
        }, 'go')
        status.textContent = Math.ceil(seconds) + ' seconds · ' + Math.ceil(bytes / 1024) + ' KiB · still on this device'
        fill(body, status, player, field('Text comment', title),
          hint('Everyone who can read this artifact will be able to listen. No transcription or agent delivery.'),
          row(discard, attach))
      }
      recorder.start(500)
      started = performance.now()
      timeout = setTimeout(release, 60000)
      start.replaceWith(button('Stop recording', release, 'go'))
      status.textContent = 'Recording · stops automatically after 60 seconds.'
    } catch {
      release()
      status.textContent = 'Microphone unavailable. You can still type a comment.'
    }
  }, 'go')
  fill(body, hint('On ' + anchor.text), hint('Up to 60 seconds. Preview or discard before attaching.'),
    status, row(discard, start))
}
