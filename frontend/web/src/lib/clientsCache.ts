import { fetchAllRows } from '@/lib/fetchAllRows'
import { supabase } from '@/lib/supabaseClient'

const PICKER_SELECT_BASE =
  'id, company_name, company_type, contact_person_name, email, country_code, mobile, gst_number, address, district, pin_code, state, country, opening_balance, balance_type, archived_at'
const PICKER_SELECT = `${PICKER_SELECT_BASE}, is_vendor`

const TTL_MS = 10 * 60 * 1000

export type PickerClientRow = {
  id: string
  company_name?: string | null
  company_type?: string | null
  is_vendor?: boolean | null
  contact_person_name?: string | null
  email?: string | null
  country_code?: string | null
  mobile?: string | null
  gst_number?: string | null
  address?: string | null
  district?: string | null
  pin_code?: string | null
  state?: string | null
  country?: string | null
  opening_balance?: number | null
  balance_type?: string | null
  archived_at?: string | null
}

/** Dropdown rows: hide archived clients, but keep the document's current client. */
export function activePickerClients(
  rows: PickerClientRow[],
  keepId?: string | null,
): PickerClientRow[] {
  const keep = String(keepId ?? '').trim()
  return rows.filter((row) => !row.archived_at || (keep !== '' && row.id === keep))
}

/** A party purchase documents can be raised on: marked Vendor, or Company Type Vendor / Both. */
export function isVendorClient(row: { is_vendor?: boolean | null; company_type?: string | null }): boolean {
  return row.is_vendor === true || row.company_type === 'Vendor' || row.company_type === 'Both'
}

let cached: { at: number; rows: PickerClientRow[] } | null = null
let inflight: Promise<PickerClientRow[]> | null = null
let generation = 0

export function invalidateClientsCache(): void {
  cached = null
  inflight = null
  generation += 1
}

export function getPickerClients(): Promise<PickerClientRow[]> {
  if (cached && Date.now() - cached.at < TTL_MS) return Promise.resolve(cached.rows)
  if (inflight) return inflight

  const started = generation
  const promise = (async () => {
    await supabase.auth.getSession()
    const load = (columns: string) =>
      fetchAllRows<PickerClientRow>(
        async (from, to) => {
          const { data, error } = await supabase
            .from('clients')
            .select(columns)
            .order('company_name', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to)
          return { data: data as unknown as PickerClientRow[] | null, error }
        },
        {
          concurrency: 4,
          count: () => supabase.from('clients').select('id', { count: 'exact', head: true }),
        },
      )
    let rows: PickerClientRow[]
    try {
      rows = await load(PICKER_SELECT)
    } catch (err) {
      // A database without the Vendor flag yet: the list still loads, by Company Type alone.
      if (!/is_vendor/i.test(String((err as { message?: string } | null)?.message ?? err))) throw err
      rows = await load(PICKER_SELECT_BASE)
    }
    if (started === generation) cached = { at: Date.now(), rows }
    return rows
  })()
  inflight = promise
  void promise.finally(() => {
    if (inflight === promise) inflight = null
  })
  return promise
}
