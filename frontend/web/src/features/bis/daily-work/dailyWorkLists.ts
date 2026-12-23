import { GUARANTEE_NOTICE_DAYS } from '../fmcs/fmcsFollowUp'
import { RENEWAL_WINDOW_DAYS } from '../projects/types'
import { ACTION_DAYS, DUE_DAYS, GUARANTEE_TODAY_DAYS, IDLE_DAYS, type DailyWorkList, type DailyWorkRow, type MissingDetail } from './dailyWorkApi'

export type ListMeta = {
  key: DailyWorkList
  label: string
  color: string
  /** One line above the table: what the list holds and what to do. */
  hint: string
  dateLabel: string
  statusLabel: string
  empty: string
}

export const LISTS: ListMeta[] = [
  {
    key: 'today',
    label: 'Today',
    color: '#AF52DE',
    hint: `Next Actions Due, BIS Replies Due Within 3 Days, Renewals About to Run Out and FMCS Bank Guarantees That End Within ${GUARANTEE_TODAY_DAYS} Days.`,
    dateLabel: 'Date',
    statusLabel: 'Work',
    empty: 'Nothing Is Due Today',
  },
  {
    key: 'actions',
    label: 'Next Actions',
    color: '#34C759',
    hint: `Planned Work That Is Late or Due Within ${ACTION_DAYS} Days. Use Plan to Set the Person, the Work and the Date. FMCS Bank Guarantees Come ${GUARANTEE_NOTICE_DAYS} Days Before They End.`,
    dateLabel: 'Date',
    statusLabel: 'Status',
    empty: `No Next Action Within ${ACTION_DAYS} Days`,
  },
  {
    key: 'late',
    label: 'Deferred',
    color: '#FF9500',
    hint: 'Past the Yearly Renewal Date, Still Renewable for 90 Days With ₹5,000 Late Fee. If the Renewal Is Already Done, Press Done.',
    dateLabel: 'Renewal Due',
    statusLabel: 'Renewal',
    empty: 'No Licence Is Deferred',
  },
  {
    key: 'due',
    label: `Due in ${DUE_DAYS} Days`,
    color: '#007AFF',
    hint: `Yearly Renewal Falls Within ${DUE_DAYS} Days. Press Done When BIS Has Renewed It.`,
    dateLabel: 'Renewal Due',
    statusLabel: 'Renewal',
    empty: `No Renewal Is Due in ${DUE_DAYS} Days`,
  },
  {
    key: 'window',
    label: 'Window Open',
    color: '#00A3A3',
    hint: `BIS Takes the Yearly Renewal From ${RENEWAL_WINDOW_DAYS} Days Before Its Date. These Have ${DUE_DAYS + 1} to ${RENEWAL_WINDOW_DAYS} Days Left.`,
    dateLabel: 'Renewal Due',
    statusLabel: 'Renewal',
    empty: 'No Other Renewal Window Is Open',
  },
  {
    key: 'notices',
    label: 'BIS Notices',
    color: '#FF2D55',
    hint: 'Reply Not Sent Yet. After Sending a Reply, Set the Case to Reply Sent and It Leaves This List.',
    dateLabel: 'Reply Due',
    statusLabel: 'Status',
    empty: 'No BIS Notice Is Waiting for a Reply',
  },
  {
    key: 'idle',
    label: 'Idle Applications',
    color: '#5856D6',
    hint: `Open Applications With No Change for More Than ${IDLE_DAYS} Days.`,
    dateLabel: 'Last Update',
    statusLabel: 'Stage',
    empty: 'No Idle Applications',
  },
  {
    key: 'missing',
    label: 'Missing Details',
    color: '#A2845E',
    hint: 'Clients Without an Email or GSTIN, and Submitted Applications Without a Date. Press Fill to Enter It Here.',
    dateLabel: 'Missing',
    statusLabel: 'Status',
    empty: 'No Detail Is Missing',
  },
  {
    key: 'expired',
    label: 'Expired',
    color: '#FF3B30',
    hint: 'More Than 90 Days Past the Renewal Date in the App. Check on Manak: If It Was Renewed, Press Done and Enter the New Validity.',
    dateLabel: 'Renewal Due',
    statusLabel: 'Renewal',
    empty: 'No Expired Licences',
  },
]

const MISSING: Record<MissingDetail, string> = { email: 'Email', gstin: 'GSTIN', applicationDate: 'Application Date' }
export const missingText = (row: DailyWorkRow) => row.missing.map((m) => MISSING[m]).join(', ')

/** What a row of the list "Today" is about. */
export function workText(row: DailyWorkRow): string {
  if (row.list === 'actions') return row.nextAction || 'Next Action'
  if (row.list === 'notices') return 'BIS Notice'
  if (row.list === 'guarantee') return 'Renew the Bank Guarantee'
  return 'Yearly Renewal'
}

const days = (n: number) => `${n} ${n === 1 ? 'Day' : 'Days'}`

export function timing(row: DailyWorkRow): { text: string; urgent: boolean } {
  const n = row.days
  if (row.list === 'notices') {
    if (n == null) return { text: 'Reply Date Not Entered', urgent: true }
    if (n < 0) return { text: `${days(-n)} Overdue`, urgent: true }
    return { text: n === 0 ? 'Due Today' : `${days(n)} Left`, urgent: n <= 3 }
  }
  if (row.list === 'idle') return n == null ? { text: 'Never Updated', urgent: true } : { text: `Idle ${days(-n)}`, urgent: n < -90 }
  if (n == null) return { text: '—', urgent: false }
  if (row.list === 'actions') return n < 0 ? { text: `${days(-n)} Late`, urgent: true } : { text: n === 0 ? 'Today' : `${days(n)} Left`, urgent: n === 0 }
  if (row.list === 'guarantee') return n < 0 ? { text: `Ended ${days(-n)} Ago`, urgent: true } : { text: n === 0 ? 'Ends Today' : `${days(n)} Left`, urgent: n <= GUARANTEE_TODAY_DAYS }
  if (row.list === 'late') return { text: n === 0 ? 'Last Day Today' : `${days(n)} to Last Date`, urgent: n <= 15 }
  if (row.list === 'expired') return { text: `${days(-n)} Past the Renewal Date`, urgent: true }
  return { text: n === 0 ? 'Due Today' : `${days(n)} Left`, urgent: n <= 7 }
}
