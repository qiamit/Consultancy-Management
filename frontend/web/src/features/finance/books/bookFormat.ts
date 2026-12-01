import { formatMoney } from '@/features/finance/sale/quotation/types'
import { withCurrencySymbol } from '@/lib/appCurrency'
import { formatDateByPreference } from '@/lib/appDateFormat'

/** Money as on the sale screens: currency symbol + Indian grouping, e.g. "₹ 1,18,000.00". */
export function bookMoney(value: number | null | undefined): string {
  return withCurrencySymbol(formatMoney(value))
}

/** A stock quantity: Indian grouping, no currency symbol. */
export function bookQuantity(value: number | null | undefined): string {
  return formatMoney(value)
}

/** A date in the Company Settings date format; the raw text when it cannot be read as a date. */
export function bookDate(value: string | null | undefined): string {
  return formatDateByPreference(value) ?? (value ? String(value) : '—')
}

/** Line under a list that the server cuts off at `limit` rows; null when everything is shown. */
export function latestEntriesNote(count: number, limit: number): string | null {
  return count >= limit ? `Showing the latest ${limit} entries` : null
}
