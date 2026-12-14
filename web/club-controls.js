const POINTS = [0, 25, 50, 75, 100]
const POINT_LABELS = { 0: 'Kickoff', 25: '25%', 50: 'Halfway', 75: '75%', 100: 'The end' }
let serial = 0

const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}
const attrs = (node, values) => {
  for (const [name, value] of Object.entries(values)) node.setAttribute(name, value)
  return node
}
const button = (label, variant = 'ghost', extra = '') =>
  el('button', { type: 'button', className: `btn btn-small btn-${variant} ${extra}`.trim(), textContent: label })
const field = (label, control, wide) =>
  el('label', { className: wide ? 'club-field club-field-wide' : 'club-field' }, el('span', { textContent: label }), control)

const pad = (n) => String(n).padStart(2, '0')
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const dayDelta = (d) => Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000)
const shortDate = (value) => {
  const d = new Date(value)
  const year = d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...year })
}
const longDateTime = (d) =>
  d.toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const goalText = (c) => (c === 0 ? 'Kickoff, no reading needed' : c === 100 ? 'Finish the book' : `Read to ${c}%`)
const defaultStart = () => {
  const d = new Date()
  d.setDate(d.getDate() + 7)
  d.setHours(19, 0, 0, 0)
  return d
}
const parseLocal = (day, clock) => {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  const t = /^(\d{2}):(\d{2})/.exec(clock)
  if (!d || !t) return null
  const value = new Date(+d[1], +d[2] - 1, +d[3], +t[1], +t[2])
  return value.getMonth() === +d[2] - 1 && value.getDate() === +d[3] && value.getHours() === +t[1] ? value : null
}

export function clubControls({ room, management, meeting, apiJson, post, stale, toast }) {
  let busy = false
  const act = async (controls, task, failure) => {
    if (busy || stale()) return
    busy = true
    for (const control of controls) control.disabled = true
    try {
      await task()
    } catch {
      if (!stale()) toast(failure)
    } finally {
      busy = false
      for (const control of controls) control.disabled = false
    }
  }
  const send = async (action, fields) => {
    if (stale()) return null
    return post(action, fields)
  }

  function confirmable(trigger, question, confirmLabel, run, failure) {
    const slot = el('div', { className: 'club-confirm-slot' }, trigger)
    trigger.addEventListener('click', () => {
      const back = button('Not now')
      const yes = button(confirmLabel, 'ghost', 'club-danger')
      const box = attrs(
        el('div', { className: 'club-confirm' }, el('p', { textContent: question }), el('div', { className: 'club-actions' }, back, yes)),
        { role: 'group', 'aria-label': confirmLabel },
      )
      const close = () => {
        box.remove()
        trigger.hidden = false
        trigger.focus()
      }
      back.onclick = close
      box.onkeydown = (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        close()
      }
      yes.onclick = () => act([back, yes], run, failure)
      trigger.hidden = true
      slot.append(box)
      back.focus()
    })
    return slot
  }

  function memberRow(member) {
    const make = attrs(button('Make host'), { 'aria-label': `Make ${member.name} host` })
    return el(
      'li',
      { className: 'club-member' },
      el('span', { className: 'club-member-name', textContent: member.name }),
      confirmable(
        make,
        `Make ${member.name} the host? You'll stay in the club as a reader and lose host controls.`,
        'Make host',
        () => send('transfer', { userId: member.id }),
        'Could not transfer the club. Reload and try again.',
      ),
    )
  }

  function memberList() {
    const list = el('ul', { className: 'club-member-list' })
    const status = attrs(el('p', { className: 'club-hint' }), { role: 'status' })
    const more = button('Show more')
    more.hidden = true
    const details = el(
      'details',
      { className: 'club-members' },
      el(
        'summary',
        {},
        el('span', { textContent: 'Members' }),
        el('span', { className: 'club-summary-count', textContent: plural(room.readers, 'reader') }),
      ),
      el('p', {
        className: 'club-hint',
        textContent: 'Making someone host hands over invitations and meetings. You stay in the club as a reader.',
      }),
      list,
      status,
      more,
    )
    let after = 0,
      loading = false,
      started = false
    const load = async () => {
      if (loading || stale()) return
      loading = true
      more.disabled = true
      status.textContent = 'Loading members…'
      const refocus = document.activeElement === more
      try {
        const page = await apiJson(`/clubs/${room.id}/members?after=${after}`)
        if (stale()) return
        const rows = page.members.map(memberRow)
        list.append(...rows)
        after = page.next ?? after
        more.textContent = 'Show more'
        more.hidden = page.next == null
        status.textContent = list.childElementCount ? '' : 'No other members yet. Create an invitation to add a reader.'
        if (refocus && more.hidden) rows[0]?.querySelector('button')?.focus()
      } catch {
        if (stale()) return
        status.textContent = 'Could not load members.'
        more.textContent = 'Try again'
        more.hidden = false
      } finally {
        loading = false
        more.disabled = false
      }
    }
    more.onclick = load
    details.addEventListener('toggle', () => {
      if (!details.open || started) return
      started = true
      load()
    })
    return details
  }

  function invitation() {
    let expiresAt = room.invitationExpiresAt
    const create = button(expiresAt ? 'Replace invitation' : 'Create invitation')
    const revoke = button('Revoke invitation')
    revoke.hidden = !expiresAt
    revoke.onclick = () => act([create, revoke], () => send('revoke-invite', { expiresAt }),
      'Could not revoke the invitation. Refresh to check its status.')
    const code = el('output', { className: 'club-code' })
    const copy = button('Copy')
    const result = el('div', { className: 'club-code-row' }, code, copy)
    result.hidden = true
    create.onclick = () =>
      act(
        [create, revoke],
        async () => {
          const invite = await send('invite', {})
          if (stale()) return
          if (!invite?.code) throw new Error('Missing code')
          expiresAt = invite.expiresAt
          revoke.hidden = false
          code.textContent = invite.code
          copy.hidden = !navigator.clipboard
          result.hidden = false
          create.textContent = 'Replace invitation'
        },
        'Could not create an invitation.',
      )
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(code.textContent)
        if (!stale()) toast('Invitation copied')
      } catch {
        if (!stale()) toast('Could not copy. Select the code instead.')
      }
    }
    return el(
      'section',
      { className: 'club-invite' },
      el(
        'div',
        { className: 'club-invite-text' },
        el('h3', { textContent: 'Invite a reader' }),
        el('p', { className: 'club-hint', textContent: 'One use, expires in 24 hours. A new code replaces the previous one.' }),
      ),
      create,
      revoke,
      result,
    )
  }

  function leaveSection() {
    if (room.host)
      return el('p', {
        className: 'club-hint club-leave',
        textContent:
          room.readers > 1
            ? 'Hosts can’t leave. To leave, open Members and make another reader host first.'
            : 'Hosts can’t leave. Invite a reader and make them host before you go.',
      })
    return el(
      'div',
      { className: 'club-leave' },
      confirmable(
        button('Leave club'),
        `Leave ${room.name}? Your posts will stay. Your votes, RSVPs and manual checkpoints will be removed. You’ll need a new invitation to rejoin.`,
        'Leave club',
        () => send('leave', {}),
        'Could not leave the club.',
      ),
    )
  }

  function meetingForm(pick, next, id, close) {
    const now = new Date()
    const base = next ? new Date(next.startsAt) : defaultStart()
    const date = el('input', { type: 'date', required: true, value: localDate(base), min: localDate(now) })
    const time = el('input', { type: 'time', required: true, value: localTime(base), step: 60 })
    const checkpoint = el(
      'select',
      {},
      ...POINTS.map((p) => el('option', { value: String(p), textContent: POINT_LABELS[p] })),
    )
    checkpoint.value = String(next?.checkpoint ?? Math.min(100, pick.progress + 25))
    const error = attrs(el('p', { className: 'club-error' }), { role: 'alert' })
    const save = el('button', {
      type: 'submit',
      className: 'btn btn-small btn-primary',
      textContent: next ? 'Save changes' : 'Schedule',
    })
    const dismiss = button('Close')
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const form = el(
      'form',
      { className: 'club-form', id, hidden: true, noValidate: true },
      field('Date', date),
      field('Time', time),
      field('Read to', checkpoint, true),
      el('p', { className: 'club-hint', textContent: `Times use your time zone${zone ? ` (${zone})` : ''}.` }),
      error,
      el('div', { className: 'club-actions' }, save, dismiss),
    )
    attrs(form, { 'aria-label': next ? 'Edit meeting' : 'Schedule meeting' })
    const fail = (message, input) => {
      error.textContent = message
      input.setAttribute('aria-invalid', 'true')
      input.focus()
    }
    dismiss.onclick = close
    form.oninput = () => {
      error.textContent = ''
      date.removeAttribute('aria-invalid')
      time.removeAttribute('aria-invalid')
    }
    form.onkeydown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
    }
    form.onsubmit = (event) => {
      event.preventDefault()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value)) return fail('Choose a date.', date)
      if (!/^\d{2}:\d{2}/.test(time.value)) return fail('Choose a time.', time)
      const startsAt = parseLocal(date.value, time.value)
      if (!startsAt) return fail('That time doesn’t exist here. Choose another.', time)
      if (startsAt.getTime() <= Date.now()) return fail('Choose a time in the future.', date)
      const goal = Number(checkpoint.value)
      if (next && startsAt.getTime() === Date.parse(next.startsAt) && goal === next.checkpoint) return close()
      act(
        [save, dismiss],
        () =>
          send('meeting', {
            pickId: pick.id,
            expectedMeetingId: next?.id ?? null,
            expectedStartsAt: next?.startsAt ?? null,
            expectedCheckpoint: next?.checkpoint ?? null,
            startsAt: startsAt.toISOString(),
            checkpoint: goal,
          }),
        'Could not save the meeting. Reload the club and try again.',
      )
    }
    return form
  }

  function hostTools(pick, next) {
    const formId = `club-meeting-form-${++serial}`
    const toggle = attrs(button(next ? 'Edit meeting' : 'Schedule meeting'), {
      'aria-expanded': 'false',
      'aria-controls': formId,
    })
    const setOpen = (open) => {
      form.hidden = !open
      toggle.setAttribute('aria-expanded', String(open))
      if (open) form.querySelector('input').focus()
      else toggle.focus()
    }
    const form = meetingForm(pick, next, formId, () => setOpen(false))
    toggle.onclick = () => setOpen(form.hidden)
    const row = el('div', { className: 'club-host-row' }, toggle)
    if (next)
      row.append(
        confirmable(
          button('Cancel meeting'),
          `Cancel the meeting on ${longDateTime(new Date(next.startsAt))}? Everyone’s RSVP will be cleared.`,
          'Cancel meeting',
          () => send('cancel', { pickId: pick.id, meetingId: next.id, expectedStartsAt: next.startsAt, expectedCheckpoint: next.checkpoint }),
          'Could not cancel the meeting. Reload the club and try again.',
        ),
      )
    return [row, form]
  }

  function meetingCard(pick, next, when, past) {
    const tile = attrs(
      el(
        'time',
        { className: 'club-date', dateTime: next.startsAt },
        el('span', { className: 'club-date-month', textContent: when.toLocaleDateString(undefined, { month: 'short' }) }),
        el('span', { className: 'club-date-day', textContent: String(when.getDate()) }),
      ),
      { 'aria-hidden': 'true' },
    )
    const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(dayDelta(when), 'day')
    const goal = el('p', { className: 'club-goal' }, goalText(next.checkpoint))
    if (next.checkpoint > 0)
      goal.append(
        el('span', { textContent: pick.progress >= next.checkpoint ? 'You’re there' : `You’re at ${pick.progress}%` }),
      )
    const track = attrs(el('div', { className: 'club-track' }, el('i'), el('b')), { 'aria-hidden': 'true' })
    track.style.setProperty('--club-progress', `${pick.progress}%`)
    track.style.setProperty('--club-goal', `${next.checkpoint}%`)
    const card = el(
      'div',
      { className: 'club-meeting-card' },
      tile,
      el(
        'div',
        { className: 'club-meeting-info' },
        el('p', { className: 'club-when' }, longDateTime(when), el('span', { className: 'club-relative', textContent: relative })),
        goal,
        track,
        el('p', { className: 'club-going', textContent: next.going ? `${next.going} going` : 'No RSVPs yet' }),
      ),
    )
    if (past) return card
    const rsvp = attrs(button('I’m going', 'ghost', 'club-rsvp'), { 'aria-pressed': String(next.attending) })
    rsvp.onclick = () =>
      act(
        [rsvp],
        () =>
          send('attend', {
            pickId: pick.id,
            meetingId: next.id,
            expectedStartsAt: next.startsAt,
            expectedCheckpoint: next.checkpoint,
            attending: !next.attending,
          }),
        'Could not update your RSVP.',
      )
    card.append(rsvp)
    return card
  }

  function meetingPanel(pick) {
    const next = pick.meeting
    const when = next && new Date(next.startsAt)
    const past = !!next && when.getTime() < Date.now()
    const headingId = `club-meeting-title-${++serial}`
    const panel = attrs(
      el(
        'section',
        { className: 'club-meeting' },
        el(
          'header',
          { className: 'club-meeting-head' },
          el('h3', { id: headingId, textContent: !next ? 'Meeting' : past ? 'Last meeting' : 'Next meeting' }),
          el('span', { className: 'club-finish', textContent: pick.finishBy ? `Finish by ${shortDate(pick.finishBy)}` : 'No finish date' }),
        ),
      ),
      { 'aria-labelledby': headingId },
    )
    panel.append(
      next
        ? meetingCard(pick, next, when, past)
        : el('p', {
            className: 'club-empty',
            textContent: room.host ? 'No meeting scheduled yet.' : 'No meeting scheduled yet. Your host will set one.',
          }),
    )
    if (room.host) panel.append(...hostTools(pick, next))
    return panel
  }

  const manage = el('div', { className: 'club-manage' })
  if (room.host) manage.append(memberList(), invitation())
  manage.append(leaveSection())
  management.replaceChildren(manage)
  meeting.replaceChildren(...(room.current ? [meetingPanel(room.current)] : []))
}
