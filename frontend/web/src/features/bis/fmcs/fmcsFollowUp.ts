import type { BisPrintDocumentKind } from '../print/printBisDocument'
import { addDaysIso } from '@/lib/localDate'

/**
 * FMCS (foreign manufacturer): what BIS asks for between submission and the licence, and after it. The agreement, the
 * indemnity bond and the performance bank guarantee are on BIS's own formats, so only their state and the signed copy
 * are kept here. Stored as one module payload per application / licence.
 */
export const FMCS_FOLLOW_UP_KIND = 'fmcs-follow-up' as BisPrintDocumentKind

/** BIS's own page with the current formats of the three papers. */
export const BIS_FMCS_FORMATS_URL = 'https://www.bis.gov.in/fmcs/forms-and-formats/'

/** Renewing a bank guarantee takes the bank and the foreign firm weeks, so Daily Work shows it this long before. */
export const GUARANTEE_NOTICE_DAYS = 60

export const PAPER_STATUSES = ['Not Started', 'Sent to Firm', 'Signed by Firm', 'Submitted to BIS'] as const
export const CURRENCIES = ['INR', 'USD'] as const

export const FOLLOW_UP_PAPERS = [
  { key: 'agreement', label: 'Agreement With BIS' },
  { key: 'bond', label: 'Indemnity Bond' },
  { key: 'guarantee', label: 'Performance Bank Guarantee' },
] as const
export type PaperKey = (typeof FOLLOW_UP_PAPERS)[number]['key']

const FILE_KIND_PREFIX = 'fmcs-follow-up-'
export const paperFileKind = (key: PaperKey) => `${FILE_KIND_PREFIX}${key}`
/** These papers come after the application, so they are not part of the application's own documents. */
export const isFollowUpFileKind = (docKind: string | null | undefined) => (docKind ?? '').startsWith(FILE_KIND_PREFIX)

export type FmcsFollowUp = {
  stiAcceptedOn: string
  markingFeeAcceptedOn: string
  markingFee: string
  markingFeeCurrency: string
  inspectionFrom: string
  inspectionTo: string
  inspectionCharges: string
  inspectionChargesCurrency: string
  agreementStatus: string
  agreementOn: string
  bondStatus: string
  bondOn: string
  guaranteeStatus: string
  guaranteeOn: string
  guaranteeBank: string
  guaranteeNumber: string
  guaranteeAmount: string
  guaranteeCurrency: string
  guaranteeValidUntil: string
  note: string
}

export const EMPTY_FOLLOW_UP: FmcsFollowUp = {
  stiAcceptedOn: '',
  markingFeeAcceptedOn: '',
  markingFee: '',
  markingFeeCurrency: 'INR',
  inspectionFrom: '',
  inspectionTo: '',
  inspectionCharges: '',
  inspectionChargesCurrency: 'USD',
  agreementStatus: PAPER_STATUSES[0],
  agreementOn: '',
  bondStatus: PAPER_STATUSES[0],
  bondOn: '',
  guaranteeStatus: PAPER_STATUSES[0],
  guaranteeOn: '',
  guaranteeBank: '',
  guaranteeNumber: '',
  guaranteeAmount: '10000',
  guaranteeCurrency: 'USD',
  guaranteeValidUntil: '',
  note: '',
}

export function parseFollowUp(payload: Record<string, unknown> | null | undefined): FmcsFollowUp {
  const out = { ...EMPTY_FOLLOW_UP }
  for (const key of Object.keys(out) as Array<keyof FmcsFollowUp>) {
    if (typeof payload?.[key] === 'string') out[key] = payload[key]
  }
  return out
}

/** Why the form cannot be saved yet, or null. */
export function followUpIssue(form: FmcsFollowUp): string | null {
  const amount = (value: string) => value.trim() === '' || (/^\d+(\.\d{1,2})?$/.test(value.trim()) && Number(value) > 0)
  if (!amount(form.markingFee) || !amount(form.inspectionCharges) || !amount(form.guaranteeAmount)) return 'Enter Amounts as Numbers Only.'
  if (form.inspectionFrom && form.inspectionTo && form.inspectionTo < form.inspectionFrom) return 'The Inspection Cannot End Before It Starts.'
  if (form.guaranteeOn && form.guaranteeValidUntil && form.guaranteeValidUntil < form.guaranteeOn) return 'The Bank Guarantee Cannot End Before It Is Issued.'
  if (form.guaranteeStatus === 'Submitted to BIS' && !form.guaranteeValidUntil) return 'Enter the Last Date of the Bank Guarantee, So the Reminder Can Come.'
  return null
}

/** The day Daily Work starts to show the bank guarantee, or null when no last date is entered. */
export function guaranteeReminderDate(validUntil: string | null | undefined): string | null {
  const date = (validUntil ?? '').slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? addDaysIso(date, -GUARANTEE_NOTICE_DAYS) : null
}
