import { diffDaysIso, parseListDate } from '@/lib/localDate'

/**
 * Compares a bank statement with the payment receipts of the app. Nothing is stored: the file is read in the browser,
 * and a payment that is missing in the app is entered as a normal receipt.
 */

export type BankCredit = { key: number; date: string; details: string; amount: number }
export type BankStatement = {
  credits: BankCredit[]
  /** Rows with money paid out; they are only counted. */
  debits: number
  /** Rows with an amount whose date could not be read. */
  unread: string[]
  from: string
  to: string
}

const round = (n: number) => Math.round(n * 100) / 100

/** An amount as banks write it ("1,23,456.00", "500.00 Cr"); 0 when the cell holds none. */
function amountOf(cell: string | undefined): number {
  const n = Number(/^-?\d+(?:\.\d+)?/.exec((cell ?? '').replace(/[,\s₹]|INR|Rs\.?/gi, ''))?.[0] ?? '')
  return Number.isFinite(n) ? n : 0
}

type Columns = { date: number; details: number[]; credit: number; debit: number; amount: number; type: number }

/** The columns of the heading row; null for any other row. */
function columnsOf(row: string[]): Columns | null {
  const find = (test: (heading: string) => boolean) => row.findIndex((c) => test(c.trim()))
  const isCredit = (h: string) => /\b(cr|credits?|credited|deposits?)\b/i.test(h)
  const isDebit = (h: string) => /\b(dr|debits?|debited|withdrawals?)\b/i.test(h)
  const columns: Columns = {
    date: find((h) => /\bdate\b/i.test(h)),
    credit: find((h) => isCredit(h) && !isDebit(h)),
    debit: find((h) => isDebit(h) && !isCredit(h)),
    amount: find((h) => /\b(amount|amt)\b/i.test(h) && !isCredit(h) && !isDebit(h) && !/balance/i.test(h)),
    type: find((h) => (isCredit(h) && isDebit(h)) || /^(transaction |txn )?type$/i.test(h)),
    details: row.flatMap((h, i) => (/particular|narration|description|details|remark|\b(chq|cheque|ref|utr)\b/i.test(h) && !/date/i.test(h) ? [i] : [])),
  }
  return columns.date >= 0 && (columns.credit >= 0 || (columns.amount >= 0 && columns.type >= 0)) ? columns : null
}

/** Reads the rows of a statement; null when no heading row with a date and a credit column is found. */
export function readBankStatement(cells: string[][]): BankStatement | null {
  let columns: Columns | null = null
  const out: BankStatement = { credits: [], debits: 0, unread: [], from: '', to: '' }
  for (const raw of cells) {
    const row = raw.map((c) => String(c ?? '').trim())
    const date = columns ? parseListDate(row[columns.date] ?? '') : ''
    if (!date) {
      // The bank repeats the heading on every page of a long statement.
      const heading = columnsOf(row)
      if (heading) {
        columns = heading
        continue
      }
    }
    if (!columns) continue
    const isCredit = columns.credit >= 0 || /^c/i.test(row[columns.type] ?? '')
    const credit = isCredit ? amountOf(row[columns.credit >= 0 ? columns.credit : columns.amount]) : 0
    const debit = columns.credit >= 0 ? amountOf(row[columns.debit]) : isCredit ? 0 : amountOf(row[columns.amount])
    if (credit <= 0 && debit <= 0) continue
    if (!date) {
      if (!/total|balance/i.test(row.join(' '))) out.unread.push(row.filter(Boolean).join(' | '))
      continue
    }
    if (!out.from || date < out.from) out.from = date
    if (date > out.to) out.to = date
    if (credit > 0) out.credits.push({ key: out.credits.length, date, details: [...new Set(columns.details.map((i) => row[i] ?? ''))].filter(Boolean).join(' '), amount: round(credit) })
    else out.debits += 1
  }
  return columns ? out : null
}

export type AppReceipt = { id: string; number: string; date: string; clientId: string; client: string; amount: number; tds: number; remarks: string }
export type OpenInvoice = { number: string; date: string; clientId: string; client: string; due: number; grandTotal: number; taxable: number }
export type ReceiptSuggestion = {
  clientId: string
  client: string
  /** '' when the client is known from the bank's text and no invoice has this amount. */
  invoice: string
  /** What the invoice is settled with: the money in the bank and the TDS the client kept. */
  gross: number
  tdsPercent: number
  taxable: number
}
export type ComparedCredit = BankCredit & {
  receipts: AppReceipt[]
  suggestion: ReceiptSuggestion | null
  /** A receipt of the same amount and time under another client than the bank names: perhaps this payment. */
  similar: AppReceipt | null
}

/** Days between the bank's date and the date of the receipt. */
export const DATE_ROOM = 7
/** TDS a client keeps from a consultant's bill (194C 1% / 2%, 194J 2% / 10%). */
const TDS_RATES = [0, 2, 10, 1]
const same = (a: number, b: number) => Math.abs(a - b) <= 1
/** What reached the bank: a receipt holds the amount with the TDS. */
const banked = (r: AppReceipt) => round(r.amount - r.tds)

/** Letters and digits only, without the words that banks shorten or leave out. */
const squeeze = (text: string) =>
  text.toUpperCase().replace(/\b(M\/S|PRIVATE|PVT|LIMITED|LTD|LLP|OPC|AND|THE|COMPANY|CO)\b/g, ' ').replace(/[^A-Z0-9]/g, '')

/** How much of the client's name stands in the bank's text, from its beginning (banks cut long names); 0 when too little. */
function nameLength(bankText: string, client: string): number {
  const name = squeeze(client)
  let n = name.length
  while (n > 0 && !bankText.includes(name.slice(0, n))) n -= 1
  return n >= 5 && n >= Math.min(10, name.length) ? n : 0
}

/** The clients whose name fits the bank's text best. */
function clientsNamed(details: string, clients: Map<string, string>): Set<string> {
  const text = squeeze(details)
  let best = 0
  let ids = new Set<string>()
  for (const [id, name] of clients) {
    const n = nameLength(text, name)
    if (n > best) {
      best = n
      ids = new Set([id])
    } else if (n && n === best) ids.add(id)
  }
  return ids
}

function suggest(credit: BankCredit, named: Set<string>, invoices: OpenInvoice[]): ReceiptSuggestion | null {
  const fits = (list: OpenInvoice[]) =>
    TDS_RATES.flatMap((rate) =>
      list
        // Of a part-paid invoice it is not known what the TDS of the rest is.
        .filter((i) => (rate === 0 ? same(i.due, credit.amount) : i.due >= i.grandTotal - 1 && same(i.due - (i.taxable * rate) / 100, credit.amount)))
        .map((i): ReceiptSuggestion => ({ clientId: i.clientId, client: i.client, invoice: i.number, gross: i.due, tdsPercent: rate, taxable: rate ? i.taxable : 0 })),
    )
  if (named.size) {
    const own = invoices.filter((i) => named.has(i.clientId))
    const fit = fits(own)[0]
    if (fit) return fit
    const [id] = named
    const client = own[0]?.client
    return named.size === 1 && client ? { clientId: id!, client, invoice: '', gross: credit.amount, tdsPercent: 0, taxable: 0 } : null
  }
  // No name in the bank's text: only an amount that a single open invoice has.
  const fit = fits(invoices)
  return fit.length === 1 ? fit[0]! : null
}

/** Finds the receipt(s) of every credit, and suggests the client and invoice for the ones that have none. */
export function compareStatement(statement: BankStatement, receipts: AppReceipt[], invoices: OpenInvoice[]): { credits: ComparedCredit[]; notInBank: AppReceipt[] } {
  const clients = new Map([...receipts, ...invoices].filter((r) => r.clientId).map((r) => [r.clientId, r.client]))
  const free = new Map(receipts.map((r) => [r.id, r]))
  const found = new Map<number, AppReceipt[]>()
  const take = (credit: BankCredit, list: AppReceipt[]) => {
    list.forEach((r) => free.delete(r.id))
    found.set(credit.key, list)
  }
  const named = new Map(statement.credits.map((c) => [c.key, clientsNamed(c.details, clients)]))
  const near = (c: BankCredit) =>
    [...free.values()]
      .filter((r) => Math.abs(diffDaysIso(c.date, r.date) ?? Infinity) <= DATE_ROOM)
      .sort((a, b) => Math.abs(diffDaysIso(c.date, a.date) ?? 0) - Math.abs(diffDaysIso(c.date, b.date) ?? 0))
  const open = () => statement.credits.filter((c) => !found.has(c.key))

  // Surest first, so that two payments of the same amount in one week do not take each other's receipt.
  for (const c of open()) {
    const own = c.details ? [...free.values()].filter((r) => r.remarks.includes(c.details) && same(banked(r), c.amount)) : []
    if (own[0]) take(c, [own[0]])
  }
  for (const c of open()) {
    const own = near(c).find((r) => named.get(c.key)!.has(r.clientId) && same(banked(r), c.amount))
    if (own) take(c, [own])
  }
  // One payment entered as several receipts of the same day.
  for (const c of open()) {
    const own = near(c).filter((r) => named.get(c.key)!.has(r.clientId))
    for (const day of new Set(own.map((r) => r.date))) {
      const list = own.filter((r) => r.date === day)
      if (list.length > 1 && same(list.reduce((sum, r) => sum + banked(r), 0), c.amount)) {
        take(c, list)
        break
      }
    }
  }
  for (const c of open()) {
    if (named.get(c.key)!.size) continue
    const own = near(c).find((r) => same(banked(r), c.amount))
    if (own) take(c, [own])
  }

  return {
    credits: statement.credits.map((c) => {
      const list = found.get(c.key) ?? []
      return {
        ...c,
        receipts: list,
        suggestion: list.length ? null : suggest(c, named.get(c.key)!, invoices),
        similar: list.length ? null : (near(c).find((r) => same(banked(r), c.amount)) ?? null),
      }
    }),
    notInBank: [...free.values()].filter((r) => r.date >= statement.from && r.date <= statement.to),
  }
}
