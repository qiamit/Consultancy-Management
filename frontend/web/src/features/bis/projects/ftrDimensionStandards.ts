/**
 * Dimensions of a rolled product come from other standards than its material standard: the nominal size, mass and radii
 * from the section's dimension standard (IS 808, IS 1732, IS 1730 …) and the permitted variation from IS 1852. The
 * Standard names them in a clause the word search often leaves out, so they are chosen here by the sample's product
 * form and read from the standards library.
 */

export type ProductForm = 'angle' | 'section' | 'flat' | 'bar' | 'plate' | 'tube' | 'hollow'

export type DimensionPlan = { form: ProductForm; keys: string[]; words: string; section: string | null }

const FORMS: Array<{ form: ProductForm; re: RegExp; keys: string[]; words: string }> = [
  // Designations first: "Beam of ISA 45X45X5" is an angle.
  { form: 'angle', re: /\bISA\b|∠/i, keys: ['IS 808', 'IS 1852'], words: 'equal unequal leg angles tolerance leg length thickness out-of-square camber weight per metre length' },
  { form: 'section', re: /\bIS(?:MB|LB|WB|HB|JB|MC|LC|JC|SC|NPB|WPB)\b|\bNPB\b|\bWPB\b/i, keys: ['IS 808', 'IS 1852'], words: 'beam channel column depth flange width thickness web out-of-square camber weight per metre length tolerance' },
  { form: 'flat', re: /\bISF\b|\bISFL\b/i, keys: ['IS 1852'], words: 'tolerance for flats width thickness out-of-square weight per metre length' },
  { form: 'bar', re: /\bIS(?:RO|SQ)\b/i, keys: ['IS 1732', 'IS 1852'], words: 'round and square bars tolerance size ovality out-of-square weight per metre length' },
  { form: 'hollow', re: /\b[SR]HS\b/i, keys: ['IS 4923'], words: 'hollow sections dimensions tolerance thickness mass' },
  { form: 'tube', re: /\bCHS\b/i, keys: ['IS 1161'], words: 'tubes outside diameter thickness tolerance mass' },
  { form: 'angle', re: /\bangles?\b/i, keys: ['IS 808', 'IS 1852'], words: 'equal unequal leg angles tolerance leg length out-of-square camber weight per metre length' },
  { form: 'section', re: /\bbeams?\b|\bchannels?\b|\bjoists?\b/i, keys: ['IS 808', 'IS 1852'], words: 'beam channel depth flange width thickness camber weight per metre length tolerance' },
  { form: 'flat', re: /\bflats?\b/i, keys: ['IS 1852'], words: 'tolerance for flats width thickness out-of-square weight per metre length' },
  { form: 'bar', re: /\brounds?\b|\bbars?\b|\bTMT\b|\bwire rod\b/i, keys: ['IS 1732', 'IS 1852'], words: 'round and square bars tolerance size ovality weight per metre length' },
  { form: 'plate', re: /\bplates?\b|\bsheets?\b|\bstrips?\b|\bcoils?\b/i, keys: ['IS 1730', 'IS 1852'], words: 'plates sheet strip tolerance width length thickness camber flatness weight' },
]

/** The section's name as a database pattern for its row in a dimension standard ("∠ 45 × 45 ×", "MB 200"). */
export function sectionPattern(text: string): string | null {
  const angle = text.match(/(?:\bISA\b|∠)\s*(\d{2,3})\s*[xX×*]\s*(\d{2,3})/i)
  if (angle) return `∠[[:space:]]*${angle[1]}[[:space:]]*×[[:space:]]*${angle[2]}[[:space:]]*×`
  const named = text.match(/\bIS(MB|LB|WB|HB|JB|MC|LC|JC|SC)\s*(\d{2,3})/i)
  if (named) return `(^|[^A-Z])(IS)?${named[1].toUpperCase()}[[:space:]]*${named[2]}([^0-9.]|$)`
  return null
}

/** Which dimension and tolerance standards this sample's product form needs, or null when none is named. */
export function dimensionPlan(sampleText: string): DimensionPlan | null {
  const hit = FORMS.find((f) => f.re.test(sampleText))
  return hit ? { form: hit.form, keys: hit.keys, words: hit.words, section: sectionPattern(sampleText) } : null
}

/**
 * The value of a "calc" expression the AI gives for a limit it worked out ("0.75 * (1.5 + 1.5)"), or null when it is
 * not plain arithmetic.
 */
export function evaluateCalculation(expression: string): number | null {
  const tokens = expression.replace(/[×x]/g, '*').replace(/÷/g, '/').match(/\d+(?:\.\d+)?|[()+\-*/]|\S/g) ?? []
  let at = 0
  const factor = (): number => {
    const t = tokens[at++]
    if (t === '(') {
      const v = sum()
      if (tokens[at++] !== ')') return NaN
      return v
    }
    if (t === '-') return -factor()
    return t != null && /^\d/.test(t) ? Number(t) : NaN
  }
  const product = (): number => {
    let v = factor()
    while (tokens[at] === '*' || tokens[at] === '/') v = tokens[at++] === '*' ? v * factor() : v / factor()
    return v
  }
  const sum = (): number => {
    let v = product()
    while (tokens[at] === '+' || tokens[at] === '-') v = tokens[at++] === '+' ? v + product() : v - product()
    return v
  }
  const value = sum()
  return at === tokens.length && Number.isFinite(value) ? Math.round(value * 10_000) / 10_000 : null
}

/**
 * Root and toe radius of one angle from an IS 808 table page. The page's text lists the table column by column (the
 * "a" values, the "b" values, the thicknesses, R1, R2), which the AI reads across the wrong column; the row is found
 * here by its a, b and t instead.
 */
export function angleRadii(pageText: string, sampleText: string): { r1: string; r2: string } | null {
  const size = sampleText.match(/(?:\bISA\b|∠)\s*(\d{2,3})\s*[xX×*]\s*(\d{2,3})\s*[xX×*]\s*(\d+(?:\.\d+)?)/i)
  if (!size) return null
  const [a, b, t] = [Number(size[1]), Number(size[2]), Number(size[3])]
  // Runs of lines that are only a number: one run is one column (the "a" and "b" columns often run together).
  const runs: string[][] = [[]]
  for (const line of pageText.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (/^\d+(\.\d+)?$/.test(line)) runs[runs.length - 1]!.push(line)
    else if (runs[runs.length - 1]!.length) runs.push([])
  }
  for (let k = 0; k < runs.length - 2; k++) {
    const [tCol, r1, r2] = [runs[k]!, runs[k + 1]!, runs[k + 2]!]
    const n = tCol.length
    if (n < 4 || r1.length !== n || r2.length !== n) continue
    const sides = runs.slice(0, k).flat().slice(-2 * n)
    if (sides.length < 2 * n) continue
    const [first, second] = [sides.slice(0, n), sides.slice(n)]
    for (let i = 0; i < n; i++) {
      const [x, y] = [Number(first[i]), Number(second[i])]
      if (Number(tCol[i]) === t && ((x === a && y === b) || (x === b && y === a))) return { r1: r1[i]!, r2: r2[i]! }
    }
  }
  return null
}
