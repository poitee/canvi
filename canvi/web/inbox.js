import { $, api, fill, main, me, ago, nav, toggle, keep, go } from './shell.js'

const states = {
  proposed: 'Proposal ready', changes: 'Changes requested', assigned: 'Awaiting proposal',
  stale: 'Source changed', question: 'Question for writer', answered: 'Writer replied',
  rejected: 'Rejected', applied: 'Applied', undone: 'Edit undone', updated: 'Updated', revisit: 'Revisit decision',
}
const actions = {
  propose: 'Write a proposal', reply: 'Reply', revise: 'Revise proposal',
  restart: 'Start a fresh review', inspect: 'Review proposal', feedback: 'Give feedback',
}
const filters = [
  ['', 'All activity'], ['1', 'Needs me'], ['reviews', 'Reviews'], ['pending', 'Reviews needing me'],
]

export function inbox(folders) {
  document.title = 'Inbox · Canvi'
  const query = new URLSearchParams(location.search)
  const folder = query.get('folder') || ''
  const reviews = query.get('reviews') === '1'
  const needs = query.get('attention') === '1'
  const page = $('main', { className: 'list work-page inbox-page' })
  const list = $('div', { className: 'inbox-items' })
  const summary = $('p', { className: 'dim inbox-status', role: 'status' })
  // Preserve the link's scope when the last accessible item in it disappears.
  const projects = folder && !folders.includes(folder) ? [folder, ...folders] : folders
  const scope = $('select', { ariaLabel: 'Project', onchange: change },
    $('option', { value: '', textContent: 'All projects' }), projects.map(f => $('option', { value: f, textContent: f })))
  scope.value = folder
  const filter = $('select', { ariaLabel: 'Show', onchange: change },
    filters.map(([value, textContent]) => $('option', { value, textContent })))
  filter.value = reviews ? (needs ? 'pending' : 'reviews') : (needs ? '1' : '')
  async function change(e) {
    const label = e.target.ariaLabel
    const q = new URLSearchParams({ inbox: 1 })
    if (scope.value) q.set('folder', scope.value)
    if (['1', 'pending'].includes(filter.value)) q.set('attention', 1)
    if (['reviews', 'pending'].includes(filter.value)) q.set('reviews', 1)
    await go('/?' + q)
    if (location.search === '?' + q) main.querySelector('[aria-label="' + label + '"]')?.focus()
  }
  const more = $('button', { textContent: 'Show more', hidden: true, onclick: () => load(next) })
  const refresh = $('button', { textContent: 'Refresh', onclick: () => load() })
  const key = 'caught.' + JSON.stringify([me.login, folder])
  const seen = $('button', { textContent: 'Mark caught up', hidden: true, onclick: () => {
    keep(key, cutoff)
    if (keep(key) !== cutoff) {
      summary.textContent = 'This browser could not save your place. Nothing was marked as read.'
      return
    }
    load()
  } })
  let next, turn = 0, cutoff, since, snapshot, changed
  function row(item) {
    const href = item.decision ? '/?work=decisions&artifact=' + item.artifact + '&review=' + item.decision :
      '/a/' + item.artifact + (item.review ? '?review=' + item.review : '')
    const time = item.expires && new Date(item.expires)
    const details = [item.folder, item.path].filter(Boolean).join(' / ')
    const role = item.role === 'writer' ? 'You’re the writer' : item.role === 'reviewer' ? 'You’re the reviewer' : ''
    const label = actions[item.next] || states[item.state] || item.state
    return $('a', { href, onclick: nav, className: 'inbox-entry' + (item.attention ? ' needs-me' : '') },
      $('div', {}, $('strong', { textContent: item.title }),
        item.objective && $('div', { className: 'inbox-objective', textContent: item.objective }),
        details && $('div', { className: 'dim', textContent: details }),
        item.review && $('div', { className: 'dim', textContent:
          [role, item.role !== 'writer' && item.writer, item.round && 'Proposal ' + item.round].filter(Boolean).join(' · ') })),
      $('div', {}, $('span', { className: 'inbox-action', textContent: label }),
        $('div', { className: 'dim', textContent: [item.next && item.state !== 'proposed' && states[item.state], ago(item.updated)].filter(Boolean).join(' · ') }),
        time && $('time', { className: 'dim', dateTime: item.expires, title: time.toLocaleString(),
          textContent: 'Expires ' + time.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) })))
  }

  async function load(offset = 0) {
    const mine = ++turn
    if (!offset) {
      since = keep(key) || new Date(Date.now() - 7 * 86400000).toISOString()
      changed = false
      fill(list)
      more.hidden = seen.hidden = true
      summary.textContent = 'Checking your projects…'
    }
    seen.disabled = more.disabled = true
    list.setAttribute('aria-busy', 'true')
    const q = new URLSearchParams({ offset })
    if (needs) q.set('attention', '1')
    if (reviews) q.set('reviews', '1')
    if (!needs && !reviews) q.set('since', since)
    if (folder) q.set('folder', folder)
    if (offset && snapshot) q.set('snapshot', snapshot)
    try {
      const r = await api('GET', '/me/inbox?' + q)
      if (turn !== mine || !page.isConnected) return
      if (!offset) {
        cutoff = r.asOf
        snapshot = r.snapshot
      }
      let first
      for (const [i, item] of r.items.entries()) {
        if (offset + i === 0 || offset + i === r.needsMe) {
          const count = item.attention ? r.needsMe : r.total - r.needsMe
          const heading = item.attention ? 'Needs you' : reviews ? 'Other reviews' : 'Other activity'
          list.append($('h2', {}, heading, $('span', { className: 'dim', textContent: count })))
        }
        const a = row(item)
        first ??= a
        list.append(a)
        changed ||= item.kind === 'artifact'
      }
      next = r.offset + r.items.length
      more.hidden = !r.more
      more.textContent = 'Show more · ' + next + ' of ' + r.total
      seen.hidden = needs || reviews || !changed
      seen.disabled = !!r.more
      if (!next) {
        summary.textContent = needs ? 'Nothing needs your attention.' : reviews ? 'No active reviews.' : 'You’re caught up.'
        const reset = new URLSearchParams({ inbox: 1 })
        if (folder) reset.set('folder', folder)
        if (needs || reviews || folder) {
          list.append($('a', { className: 'inbox-reset', href: needs || reviews ? '/?' + reset : '/?inbox=1', onclick: nav,
            textContent: needs || reviews ? 'Show all activity' : 'Check all projects' }))
        }
      } else {
        summary.textContent = needs ? 'Only items waiting for your input.' : reviews ? 'Private reviews you participate in.' :
          'Active reviews and shared changes since ' + new Date(since).toLocaleString() + '. Marking this view caught up keeps active reviews.'
      }
      if (offset) first?.focus()
    } catch (err) {
      if (turn !== mine || !page.isConnected) return
      if (err.status === 409 || err.status === 403 || err.status === 401) {
        fill(list)
        more.hidden = seen.hidden = true
        refresh.focus()
      }
      summary.textContent = err.status === 409 ? 'Your inbox changed. Refresh to see the current list.' : 'Could not refresh your inbox. Try again.'
    } finally {
      if (turn === mine) {
        list.removeAttribute('aria-busy')
        more.disabled = false
      }
    }
  }
  fill(page, $('header', {}, toggle(), $('h1', { className: 'grow', textContent: 'Inbox' }), refresh),
    $('div', { className: 'row work-controls' }, scope, filter, seen), summary, list, more)
  fill(main, page)
  return load()
}
