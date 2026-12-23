/**
 * The daily renewal email to the office (the owner and whoever an admin adds): which yearly renewals open, fall due,
 * turn to Deferred or run out. BIS opens the renewal 90 days before the yearly date (annual_renewal_due) and takes it,
 * with a late fee, for 90 days after it (Deferred). It comes round every year while the validity runs up to 5 years.
 *
 * Nothing here goes to a client: those emails are renewalReminders.mjs, with their own switch.
 * Settings: office_enabled, office_emails and send_hour_ist in bis_renewal_reminder_settings. office_last_run_on is the
 * once-a-day claim, and the day from which the next email counts what is new.
 */
import { FILED_STATUSES, SOURCE_PATH, addDays, daysBetween, displayDate, envFlagOn, escapeHtml, isCodeLabel, istNow } from './renewalReminders.mjs'

const WINDOW_DAYS = 90
const DEFERRED_DAYS = 90
/** From here on a licence is in every email until it is renewed. */
const DUE_SOON_DAYS = 7
const LAST_CALL_DAYS = 15
const DUE_LIST_DAYS = 30
const MAX_ATTEMPTS = 3
const CHECK_EVERY_MS = 10 * 60 * 1000
const MAX_ROWS = 100
const PAGE = 1000
const VALID_EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[a-z]{2,}$/i

/** OFFICE_REMINDERS_DISABLED=1: no daily email from this server (the preview server, which has the live database). */
export const officeReminderDisabledByServer = () => envFlagOn(process.env.OFFICE_REMINDERS_DISABLED)

export const officeAddresses = (value) => [
  ...new Set(String(value ?? '').split(/[,;\s]+/).filter((a) => VALID_EMAIL.test(a))),
]

/** `full`: the title when the list holds all of them, not only those that came to this step since the last email. */
const SECTIONS = [
  { key: 'over', color: '#b91c1c', title: '90 Days Over: Not Renewed', hint: 'The 90 days after the renewal date have ended. Check these on Manak now.' },
  { key: 'lastCall', color: '#b91c1c', title: `Deferred, Last Date Within ${LAST_CALL_DAYS} Days`, hint: 'Renew before the last date, with the late fee.' },
  { key: 'dueSoon', color: '#c2410c', title: `Due Within ${DUE_SOON_DAYS} Days`, hint: 'After the renewal date the licence turns to Deferred.' },
  { key: 'deferred', color: '#b45309', title: 'Newly Deferred', full: 'Deferred', hint: 'Past the renewal date. BIS still renews them for 90 days, with a late fee.' },
  { key: 'due', color: '#1d4ed8', title: `${DUE_LIST_DAYS} Days Left`, full: `Due Within ${DUE_LIST_DAYS} Days`, hint: 'The renewal is open on Manak.' },
  { key: 'opened', color: '#047857', title: 'Renewal Window Opened', hint: `The renewal can be filed on Manak from now, ${WINDOW_DAYS} days before its date.` },
]

/**
 * What one email holds. `since` is the day of the last email: a licence comes when it reaches a step after that day,
 * and every day once it is close to its date. `full` lists every Deferred licence and every one due within 30 days.
 */
export function officeSections(licences, { today, since, full = false }) {
  const out = { over: [], lastCall: [], dueSoon: [], deferred: [], due: [], opened: [] }
  const totals = { open: 0, due: 0, deferred: 0 }
  const isNew = (date) => date > since && date <= today
  for (const licence of licences) {
    const left = daysBetween(today, licence.due)
    const row = { ...licence, left, lastDate: addDays(licence.due, DEFERRED_DAYS) }
    if (left > WINDOW_DAYS) continue
    if (left < -DEFERRED_DAYS) {
      if (isNew(addDays(row.lastDate, 1))) out.over.push(row)
      continue
    }
    if (left < 0) {
      totals.deferred += 1
      if (left + DEFERRED_DAYS <= LAST_CALL_DAYS) out.lastCall.push(row)
      else if (full || isNew(addDays(licence.due, 1))) out.deferred.push(row)
      continue
    }
    totals.open += 1
    if (left <= DUE_LIST_DAYS) totals.due += 1
    if (left <= DUE_SOON_DAYS) out.dueSoon.push(row)
    else if (left <= DUE_LIST_DAYS) {
      if (full || isNew(addDays(licence.due, -DUE_LIST_DAYS))) out.due.push(row)
    } else if (isNew(addDays(licence.due, -WINDOW_DAYS))) out.opened.push(row)
  }
  for (const rows of Object.values(out)) rows.sort((a, b) => a.due.localeCompare(b.due) || a.firm.localeCompare(b.firm))
  return { sections: out, totals, full }
}

const plural = (n) => `${n} Day${n === 1 ? '' : 's'}`

function timing(row) {
  if (row.left < -DEFERRED_DAYS) return `Last date was ${displayDate(row.lastDate)}`
  if (row.left < 0) {
    const toLast = row.left + DEFERRED_DAYS
    return toLast === 0 ? 'Last date is today' : `${plural(toLast)} to the last date, ${displayDate(row.lastDate)}`
  }
  return row.left === 0 ? 'Due today' : `${plural(row.left)} left`
}

/** Null when there is nothing to say today. */
export function officeEmail({ sections, totals, full }, { today, appUrl }) {
  const parts = SECTIONS.filter((s) => sections[s.key].length).map((s) => ({ ...s, title: (full && s.full) || s.title, rows: sections[s.key] }))
  if (!parts.length) return null
  const subject = `BIS Renewals ${displayDate(today)}: ${parts.map((s) => `${s.title} ${s.rows.length}`).join(' · ')}`
  const link = `${appUrl}/bis/daily-work`
  const totalLine = `Renewal window open: ${totals.open} · Due within ${DUE_LIST_DAYS} days: ${totals.due} · Deferred: ${totals.deferred}`
  // Table attributes instead of a style on every cell: Gmail cuts an email off after about 100 KB.
  const table = (rows) => `<table border="1" bordercolor="#d6d3d1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;width:100%;font-size:13px">
<tr bgcolor="#292524" align="left" style="color:#fff"><th>Firm</th><th>CM/L</th><th>IS Code</th><th>Renewal Date</th><th>Timing</th><th>Handled By</th></tr>
${rows.slice(0, MAX_ROWS).map((r) => `<tr valign="top">${[
    `<b>${escapeHtml(r.firm || '—')}</b>`,
    escapeHtml(r.cml || '—'),
    escapeHtml(r.isLabel || '—'),
    `${displayDate(r.due)}${r.validity && r.validity !== r.due ? `<br/><span style="color:#78716c">Valid till ${displayDate(r.validity)}</span>` : ''}`,
    `${escapeHtml(timing(r))}${r.note ? `<br/><span style="color:#047857">${escapeHtml(r.note)}</span>` : ''}`,
    escapeHtml(r.handledBy || '—'),
  ].map((c) => `<td>${c}</td>`).join('')}</tr>`).join('\n')}
</table>${rows.length > MAX_ROWS ? `<p>and ${rows.length - MAX_ROWS} more in Daily Work.</p>` : ''}`
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1c1917;max-width:900px">
<p style="font-size:16px;font-weight:bold;margin:0 0 4px">BIS licence renewals, ${displayDate(today)}</p>
<p style="margin:0 0 12px">${escapeHtml(totalLine)}</p>
<p style="margin:0 0 16px"><a href="${escapeHtml(link)}" style="background:#b45309;color:#fff;padding:9px 14px;text-decoration:none;display:inline-block">Open Daily Work</a></p>
${parts.map((s) => `<h3 style="margin:18px 0 2px;color:${s.color}">${escapeHtml(s.title)} (${s.rows.length})</h3>
<p style="margin:0 0 6px;color:#57534e">${escapeHtml(s.hint)}</p>
${table(s.rows)}`).join('\n')}
<p style="margin-top:18px;font-size:12px;color:#78716c">When BIS has renewed a licence, press Done in Daily Work: its next renewal then comes one year later.
This email goes only to the office. It is switched on and off in BIS License Renewals, Reminders.</p>
</div>`
  const text = [
    `BIS licence renewals, ${displayDate(today)}`,
    totalLine,
    ...parts.flatMap((s) => [
      '',
      `${s.title} (${s.rows.length})`,
      ...s.rows.slice(0, MAX_ROWS).map((r) => `- ${r.firm || '—'}, CM/L ${r.cml || '—'}, ${r.isLabel}: ${displayDate(r.due)}, ${timing(r)}`),
    ]),
    '',
    link,
  ].join('\n')
  return { subject, html, text }
}

export function createOfficeRenewalReminder({ rest, sendResendEmail, logEmail, appUrl }) {
  // Failed tries of one day; the next day starts again.
  let failed = { date: '', count: 0 }

  async function settings() {
    const rows = await rest('/bis_renewal_reminder_settings?id=eq.1&select=office_enabled,office_emails,office_last_run_on,send_hour_ist')
    const row = Array.isArray(rows) ? rows[0] : null
    return {
      enabled: Boolean(row?.office_enabled),
      emails: String(row?.office_emails ?? ''),
      lastRunOn: row?.office_last_run_on ?? null,
      sendHourIst: Number.isInteger(row?.send_hour_ist) ? row.send_hour_ist : 9,
      disabledByServer: officeReminderDisabledByServer(),
    }
  }

  async function loadLicences(today, since) {
    const query = [
      'select=id,cm_l_digits,license_validity_date,annual_renewal_due,status,case_handled_by,client:clients(company_name),' +
        'is_code:is_codes(is_number,revision_year,part_no,section_no,standard_prefix)',
      'is_qe_managed=eq.true',
      `annual_renewal_due=gte.${addDays(since, -(DEFERRED_DAYS + 1))}`,
      `annual_renewal_due=lte.${addDays(today, WINDOW_DAYS)}`,
      'or=(project_kind.is.null,project_kind.not.in.("Application","application","Inclusion","inclusion"))',
      'and=(or(status.is.null,status.neq.cancelled))',
      'order=id.asc',
    ].join('&')
    const rows = []
    for (let offset = 0; ; offset += PAGE) {
      const page = await rest(`/bis_projects?${query}&limit=${PAGE}&offset=${offset}`)
      rows.push(...(Array.isArray(page) ? page : []))
      if (!Array.isArray(page) || page.length < PAGE) break
    }
    const filed = await loadFiled(today)
    return rows.map((r) => ({
      firm: String(r.client?.company_name ?? '').trim(),
      cml: String(r.cm_l_digits ?? '').replace(/\D/g, ''),
      isLabel: isCodeLabel(r.is_code),
      due: String(r.annual_renewal_due).slice(0, 10),
      validity: String(r.license_validity_date ?? '').slice(0, 10),
      handledBy: String(r.case_handled_by ?? '').trim(),
      note: [r.status === 'stop_marking' ? 'Stop Marking' : r.status === 'on_hold' ? 'On Hold' : '', filed.get(r.id) ?? ''].filter(Boolean).join(', '),
    }))
  }

  /** Renewals entered in the app this year: licence → how far they are. */
  async function loadFiled(today) {
    const statuses = FILED_STATUSES.map((s) => `"${s}"`).join(',')
    const rows = await rest(
      `/bis_renewal_applications?renewal_status=in.(${statuses})&updated_at=gte.${addDays(today, -200)}&select=project_id,renewal_status&order=updated_at.asc&limit=5000`,
    )
    return new Map((Array.isArray(rows) ? rows : []).map((r) => [r.project_id, r.renewal_status]))
  }

  async function send(to, message, userId = null) {
    const log = { userId, sourcePath: SOURCE_PATH, to, subject: message.subject, attachmentCount: 0, attachmentBytes: 0 }
    try {
      const sent = await sendResendEmail({ to, subject: message.subject, html: message.html, text: message.text })
      await logEmail({ ...log, status: 'sent', resendId: sent?.id ?? null })
    } catch (err) {
      await logEmail({ ...log, status: 'failed', error: err instanceof Error ? err.message : 'Send failed' })
      throw err
    }
  }

  async function message(today, since, full) {
    return officeEmail(officeSections(await loadLicences(today, since), { today, since, full }), { today, appUrl })
  }

  /** Once a day after the send hour; the settings row is the lock across servers. */
  async function tick(now = istNow()) {
    try {
      const { enabled, emails, lastRunOn, sendHourIst } = await settings()
      const to = officeAddresses(emails)
      if (!enabled || !to.length || now.hour < sendHourIst || (lastRunOn && lastRunOn >= now.date)) return
      if (failed.date === now.date && failed.count >= MAX_ATTEMPTS) return
      const claimed = await rest(
        `/bis_renewal_reminder_settings?id=eq.1&office_enabled=eq.true&or=(office_last_run_on.is.null,office_last_run_on.lt.${now.date})`,
        { method: 'PATCH', body: JSON.stringify({ office_last_run_on: now.date }) },
      )
      if (!Array.isArray(claimed) || !claimed[0]) return
      try {
        // After a long pause everything is listed once; else what is new since the last email, and all on Mondays.
        const recent = lastRunOn && lastRunOn >= addDays(now.date, -14)
        const monday = new Date(`${now.date}T00:00:00Z`).getUTCDay() === 1
        const mail = await message(now.date, recent ? lastRunOn : addDays(now.date, -1), !recent || monday)
        if (mail) await send(to, mail)
        console.log(`[office-reminder] ${now.date}: ${mail ? `sent to ${to.length} address(es)` : 'nothing due'}`)
      } catch (err) {
        failed = { date: now.date, count: failed.date === now.date ? failed.count + 1 : 1 }
        // Not sent: give the day back, so the next try or tomorrow's email still holds what is new today.
        await rest('/bis_renewal_reminder_settings?id=eq.1', {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ office_last_run_on: lastRunOn }),
        })
        throw err
      }
    } catch (err) {
      console.error('[office-reminder] run failed', err)
    }
  }

  /** "Send Now": the full list, to the saved addresses. The daily email is not affected. */
  async function sendNow(userId) {
    const to = officeAddresses((await settings()).emails)
    if (!to.length) {
      const err = new Error('Save an email address first.')
      err.statusCode = 400
      throw err
    }
    const today = istNow().date
    const mail = await message(today, addDays(today, -1), true)
    if (mail) await send(to, mail, userId || null)
    return { sent: Boolean(mail), to }
  }

  function startScheduler() {
    if (officeReminderDisabledByServer()) {
      console.log('[office-reminder] off on this server (OFFICE_REMINDERS_DISABLED)')
      return
    }
    setTimeout(() => tick(), 90_000).unref?.()
    setInterval(() => tick(), CHECK_EVERY_MS).unref?.()
  }

  return { settings, sendNow, startScheduler, tick }
}
