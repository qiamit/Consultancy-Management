import {
  isMoneyBookKind,
  type BookDocumentKind,
  type FinanceDesignId,
} from '@/features/settings/lab-settings/documentTemplateTypes'

/**
 * The print designs a finance section can choose from (owner, 5 Dec 2026: several templates per section, the
 * chosen one prints). 'classic' is the original layout and stays the default everywhere.
 */
export type FinanceDesign = {
  id: FinanceDesignId
  name: string
  description: string
  /** Item documents (quotation, invoice, order …), money vouchers (receipt, payment, refund), or both. */
  fits: 'items' | 'money' | 'both'
  /** The designs drawn in black keep no colour choice. */
  usesAccent: boolean
}

export const FINANCE_DESIGNS: readonly FinanceDesign[] = [
  {
    id: 'classic',
    name: 'Classic',
    description: 'The present layout: double border, boxed sections.',
    fits: 'both',
    usesAccent: false,
  },
  {
    id: 'modernBand',
    name: 'Modern Band',
    description: 'Coloured title band, party and details as cards, highlighted grand total.',
    fits: 'both',
    usesAccent: true,
  },
  {
    id: 'minimal',
    name: 'Minimal',
    description: 'Open and light: thin lines, no boxes, plenty of white space.',
    fits: 'both',
    usesAccent: true,
  },
  {
    id: 'gstGrid',
    name: 'GST Grid',
    description: 'Full ruled grid as in accounting software, with GST % per line and an HSN / SAC tax summary.',
    fits: 'items',
    usesAccent: false,
  },
  {
    id: 'elegant',
    name: 'Elegant',
    description: 'Serif type, centred title between fine rules. Suits formal offers.',
    fits: 'items',
    usesAccent: true,
  },
  {
    id: 'sideStripe',
    name: 'Side Stripe',
    description: 'A coloured stripe down the page, bold title block, shaded table header.',
    fits: 'items',
    usesAccent: true,
  },
  {
    id: 'compact',
    name: 'Compact',
    description: 'Small type and tight rows: long item lists or A5 paper on one page.',
    fits: 'items',
    usesAccent: true,
  },
  {
    id: 'voucher',
    name: 'Voucher',
    description: 'Traditional voucher: "Received with thanks from … the sum of …", amount box and signature.',
    fits: 'money',
    usesAccent: true,
  },
  {
    id: 'slip',
    name: 'Receipt Slip',
    description: 'A short slip on the top of the page with the amount set apart. Easy to cut and file.',
    fits: 'money',
    usesAccent: true,
  },
]

export function designsForKind(kind: BookDocumentKind): FinanceDesign[] {
  const want = isMoneyBookKind(kind) ? 'money' : 'items'
  return FINANCE_DESIGNS.filter((d) => d.fits === 'both' || d.fits === want)
}

/** The design to print with: one saved for another kind of section falls back to Classic. */
export function designForKind(kind: BookDocumentKind, id: FinanceDesignId): FinanceDesign {
  return designsForKind(kind).find((d) => d.id === id) ?? FINANCE_DESIGNS[0]
}

export const FINANCE_ACCENT_CHOICES: ReadonlyArray<{ value: string; name: string }> = [
  { value: '#1d4ed8', name: 'Blue' },
  { value: '#0f766e', name: 'Teal' },
  { value: '#15803d', name: 'Green' },
  { value: '#b45309', name: 'Amber' },
  { value: '#b91c1c', name: 'Red' },
  { value: '#7e22ce', name: 'Purple' },
  { value: '#1e293b', name: 'Slate' },
  { value: '#111111', name: 'Black' },
]
