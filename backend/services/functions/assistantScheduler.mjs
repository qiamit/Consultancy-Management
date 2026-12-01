// Runs QE Assistant scheduled tasks (assistant_tasks) in the functions service, like the renewal-reminder scheduler.
// Every minute it claims due tasks (a conditional PATCH on next_run_at, so only one replica runs each), runs the agent
// read-only (SCHEDULED_RUN_TOOLS: read + propose), stores the run in assistant_task_runs and emails the result.
// Proposed changes are never applied here: they wait in the run for the admin's Confirm in the app.
// A task runs only while its owner is still an active admin; otherwise it is switched off (see ownerIsActiveAdmin).
// Set ASSISTANT_TASKS_DISABLED=1 to switch the runner off.

import { AGENT_SYSTEM_PROMPT, SCHEDULED_RUN_PROMPT, SCHEDULED_RUN_TOOLS, runAgent } from './qiAgent.mjs'
import { describeSchedule, nextRunAt } from './assistantSchedule.mjs'
import { loadAgentModel } from './qiAssistant.mjs'

const TICK_MS = 60 * 1000
const MAIL_TICK_MS = 60 * 1000
const MAX_PER_TICK = 3

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

/** Inline Markdown of the report (bold) as safe HTML. */
function inlineHtml(text) {
  return escapeHtml(text).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
}

/** The agent's short Markdown report as simple email HTML: bold, bullet lists, tables, line breaks. */
function reportHtml(title, schedule, reply, proposalCount) {
  const lines = String(reply).replace(/\r/g, '').split('\n')
  const parts = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = []
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|?\s*:?-{2,}/.test(lines[i])) rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
        i += 1
      }
      i -= 1
      if (rows.length) {
        const cell = (tag, c) => `<${tag} style="border:1px solid #d6d3d1;padding:4px 8px;text-align:left;${tag === 'th' ? 'background:#f5f5f4' : ''}">${inlineHtml(c)}</${tag}>`
        parts.push(`<table style="border-collapse:collapse;font-size:13px;margin:6px 0">${rows.map((r, n) => `<tr>${r.map((c) => cell(n ? 'td' : 'th', c)).join('')}</tr>`).join('')}</table>`)
      }
    } else if (/^\s*[-*•]\s+/.test(line)) {
      parts.push(`&bull; ${inlineHtml(line.replace(/^\s*[-*•]\s+/, ''))}<br>`)
    } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      continue
    } else {
      parts.push(`${inlineHtml(line.replace(/^\s*#{1,4}\s+/, ''))}<br>`)
    }
  }
  const pending = proposalCount
    ? `<p style="margin:16px 0 0;padding:8px 10px;border:1px solid #d97706;background:#fffbeb">${proposalCount} change${proposalCount === 1 ? '' : 's'} prepared — open QE Assistant → Scheduled Tasks in Consultancy Pro to confirm.</p>`
    : ''
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1c1917">
<p style="margin:0 0 4px;font-size:16px"><b>${escapeHtml(title)}</b></p>
<p style="margin:0 0 12px;color:#78716c;font-size:12px">${escapeHtml(schedule)} · QE Assistant</p>
<div>${parts.join('\n')}</div>${pending}</div>`
}

/** Same rule as the app's admin check: Access role 'admin' and an active (or empty) status. */
export function isActiveAdminProfile(profile) {
  if (!profile) return false
  const status = String(profile.status ?? '').trim().toLowerCase()
  return String(profile.role ?? '').trim().toLowerCase() === 'admin' && (status === '' || status === 'active')
}

export const OWNER_NOT_ADMIN_REASON =
  'Switched off: the user who made this task is no longer an active admin. An admin can make the task again.'

/**
 * @param {{ rest: Function, serviceRest: Function, sendEmail: Function }} deps
 *   rest: service-role PostgREST returning data; serviceRest: service-role PostgREST returning { data, total }
 *   (for the agent tools); sendEmail: Resend sender.
 */
export function createAssistantTaskRunner({ rest, serviceRest, sendEmail }) {
  let running = false

  /**
   * Scheduled runs use the service role, so the task owner's rights are checked here on every run. An owner who was
   * removed, deactivated or is no longer an admin: the task is switched off and the reason is stored as a failed run.
   * A failed profile read throws (the task stays due and is tried again on the next tick).
   */
  async function ownerIsActiveAdmin(task) {
    const rows = await rest(`/user_profiles?id=eq.${encodeURIComponent(task.user_id)}&select=role,status`)
    if (!Array.isArray(rows)) throw new Error('The task owner could not be checked')
    if (isActiveAdminProfile(rows[0])) return true
    const now = new Date().toISOString()
    const stopped = await rest(`/assistant_tasks?id=eq.${task.id}&enabled=eq.true`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false, last_run_at: now, last_status: 'error' }),
    })
    if (Array.isArray(stopped) && stopped.length) {
      console.warn('[assistant-tasks] switched off, owner is not an active admin', task.id)
      await rest('/assistant_task_runs', {
        method: 'POST',
        body: JSON.stringify({ task_id: task.id, user_id: task.user_id, status: 'error', output: OWNER_NOT_ADMIN_REASON, finished_at: now }),
      }).catch((err) => console.error('[assistant-tasks] saving the switch-off reason failed', task.id, err))
    }
    return false
  }

  async function runTask(task) {
    if (!(await ownerIsActiveAdmin(task))) return
    const now = new Date()
    const next = task.schedule_kind === 'once' ? null : nextRunAt(task, now)
    // Claim: only the replica whose PATCH still sees the old next_run_at runs it.
    const claimed = await rest(
      `/assistant_tasks?id=eq.${task.id}&enabled=eq.true&next_run_at=eq.${encodeURIComponent(task.next_run_at)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          next_run_at: next ? next.toISOString() : null,
          enabled: Boolean(next),
          last_run_at: now.toISOString(),
          last_status: 'running',
        }),
      },
    )
    if (!Array.isArray(claimed) || !claimed.length) return

    const [run] = await rest('/assistant_task_runs', {
      method: 'POST',
      body: JSON.stringify({ task_id: task.id, user_id: task.user_id }),
    })
    let status = 'ok'
    let output = ''
    let agent = null
    try {
      const { callModel } = await loadAgentModel(rest)
      const memories = await rest(
        `/assistant_memories?user_id=eq.${task.user_id}&select=kind,content&order=created_at.asc&limit=100`,
      ).catch(() => [])
      const memoryBlock = Array.isArray(memories) && memories.length
        ? `ADMIN MEMORY (follow the instructions, use the facts):\n${memories.map((m) => `- (${m.kind}) ${String(m.content).slice(0, 600)}`).join('\n')}`
        : ''
      const today = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'full', timeStyle: 'short' })
      const result = await runAgent({
        callModel,
        userRest: serviceRest,
        routes: [],
        allowedTools: SCHEDULED_RUN_TOOLS,
        ownerId: task.user_id,
        schemaKey: 'scheduled',
        messages: [
          {
            role: 'system',
            content: [
              'You are QE Assistant inside Consultancy Pro (BIS licensing consultancy).',
              AGENT_SYSTEM_PROMPT,
              SCHEDULED_RUN_PROMPT,
              `Now: ${today} (India time).`,
              memoryBlock,
            ].filter(Boolean).join('\n\n'),
          },
          { role: 'user', content: `Scheduled task “${task.title}”:\n${task.instruction}` },
        ],
      })
      output = result.reply
      agent = { steps: result.steps, proposals: result.proposals, navigation: [] }
    } catch (err) {
      status = 'error'
      output = `The task could not run: ${err instanceof Error ? err.message : String(err)}`
      console.error('[assistant-tasks] run failed', task.id, err)
    }

    let emailed = false
    if (task.notify_email) {
      try {
        await sendEmail({
          to: task.notify_email,
          subject: `QE Assistant — ${task.title}${status === 'error' ? ' (Failed)' : ''}`,
          html: reportHtml(task.title, describeSchedule(task), output, agent?.proposals?.length ?? 0),
          text: output,
        })
        emailed = true
      } catch (err) {
        console.error('[assistant-tasks] email failed', task.id, err instanceof Error ? err.message : err)
      }
    }

    await rest(`/assistant_task_runs?id=eq.${run.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, output, agent, emailed, finished_at: new Date().toISOString() }),
    }).catch((err) => console.error('[assistant-tasks] saving the run failed', run.id, err))
    await rest(`/assistant_tasks?id=eq.${task.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ last_status: status }),
    }).catch(() => undefined)
  }

  async function tick() {
    if (running) return
    running = true
    try {
      const due = await rest(
        `/assistant_tasks?enabled=eq.true&next_run_at=lte.${encodeURIComponent(new Date().toISOString())}&select=*&order=next_run_at.asc&limit=${MAX_PER_TICK}`,
      )
      for (const task of Array.isArray(due) ? due : []) {
        await runTask(task).catch((err) => console.error('[assistant-tasks] task failed', task.id, err))
      }
    } catch (err) {
      // e.g. before the assistant_tasks migration runs
      if (!/assistant_tasks/.test(String(err?.message ?? ''))) console.error('[assistant-tasks] tick failed', err)
    } finally {
      running = false
    }
  }

  return { tick }
}

export function startAssistantScheduler(deps) {
  if (String(process.env.ASSISTANT_TASKS_DISABLED || '') === '1') {
    console.log('[assistant-tasks] disabled (ASSISTANT_TASKS_DISABLED=1)')
    return
  }
  const { tick } = createAssistantTaskRunner(deps)
  setTimeout(() => void tick(), 30 * 1000)
  setInterval(() => void tick(), TICK_MS)
  // Connected mailboxes: fetch new mail every 5 minutes (each account checks its own last sync time).
  if (deps.syncMail) {
    let syncing = false
    setInterval(() => {
      if (syncing) return
      syncing = true
      void deps.syncMail()
        .catch((err) => {
          if (!/assistant_mail/.test(String(err?.message ?? ''))) console.error('[assistant-mail] sync failed', err)
        })
        .finally(() => {
          syncing = false
        })
    }, MAIL_TICK_MS)
  }
  console.log('[assistant-tasks] scheduler started')
}
