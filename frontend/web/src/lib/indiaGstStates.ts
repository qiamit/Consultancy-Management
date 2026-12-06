/**
 * GST state codes with their names, the same list as the `india_states` table (S7), plus 96 for a
 * recipient outside India. Used for the place of supply on finance documents.
 */
export type GstState = { code: string; name: string }

export const OTHER_COUNTRY_GST_CODE = '96'

export const INDIA_GST_STATES: GstState[] = [
  { code: '01', name: 'Jammu and Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman and Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
  { code: '97', name: 'Other Territory' },
  { code: OTHER_COUNTRY_GST_CODE, name: 'Other Country' },
]

/** Codes that still appear in old GSTINs but are not offered in a list. */
const LEGACY_NAMES: Record<string, string> = {
  '25': 'Dadra and Nagar Haveli and Daman and Diu',
  '28': 'Andhra Pradesh',
}

/** Other spellings people type for a state. */
const ALIASES: Record<string, string> = {
  chattisgarh: '22',
  chhatisgarh: '22',
  orissa: '21',
  pondicherry: '34',
  uttaranchal: '05',
  'new delhi': '07',
  'nct of delhi': '07',
  'jammu & kashmir': '01',
  'andaman & nicobar islands': '35',
  'andaman and nicobar': '35',
  'dadra and nagar haveli': '26',
  'daman and diu': '26',
}

const normalise = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')

const CODE_BY_NAME = new Map<string, string>(INDIA_GST_STATES.map((s) => [normalise(s.name), s.code]))

export function gstStateName(code: string | null | undefined): string {
  const c = String(code ?? '').trim()
  if (!c) return ''
  return INDIA_GST_STATES.find((s) => s.code === c)?.name ?? LEGACY_NAMES[c] ?? ''
}

/** "Chhattisgarh (22)", the way a tax invoice names the place of supply. Empty when the code is unknown. */
export function gstStateLabel(code: string | null | undefined): string {
  const c = String(code ?? '').trim()
  const name = gstStateName(c)
  return name ? `${name} (${c})` : ''
}

/** GST code for a state name as typed in a master ("Chhattisgarh" → "22"). Empty when it is not an Indian state. */
export function gstStateCodeForName(name: string | null | undefined): string {
  const key = normalise(String(name ?? ''))
  if (!key) return ''
  return CODE_BY_NAME.get(key) ?? ALIASES[key] ?? ''
}

/**
 * The state named last in a postal address ("…, Raipur, 492001, Chhattisgarh, India" → "22").
 * For documents saved before the place of supply was stored. Empty when no state is named.
 */
export function gstStateCodeInAddress(address: string | null | undefined): string {
  const text = ` ${normalise(String(address ?? '').replace(/[,.\n\r;:()-]+/g, ' '))} `
  if (!text.trim()) return ''
  let best = { at: -1, code: '' }
  const consider = (name: string, code: string) => {
    if (code === '97' || code === OTHER_COUNTRY_GST_CODE) return
    const at = text.lastIndexOf(` ${name} `)
    if (at > best.at) best = { at, code }
  }
  for (const state of INDIA_GST_STATES) consider(normalise(state.name), state.code)
  for (const [alias, code] of Object.entries(ALIASES)) consider(alias, code)
  return best.code
}
