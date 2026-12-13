import { supabase } from '@/lib/supabaseClient'
import { editionOf, fetchIsCodeEdition, fetchStandardFolders, pickStandardDocs } from './requiredTestsApi'

/**
 * An IS Code's files from the Standards Library (the owner's "Oracle Database" folder, synced to the server): the
 * current Standard, its Amendments, the Product Manual, the Standards it refers to, and older editions. The PDFs
 * open from the server (functions: /standards/file-link → /standards/file), never from app storage.
 */
export type LibraryFile = {
  relpath: string
  name: string
  /** The IS number the file belongs to ("IS 14650", "IS ISO 7240"): its library folder; '' when not known. */
  base: string
  /** Specification, Test Method, Code of Practice, Guideline … (its library category, else the Standards List). */
  nature: string
  /** An Amendment's number as the indexer read it; null when not known. */
  amendmentNo: number | null
  /** A Standard's Amendments built into its own file: its "- 02" ending (IS 1161 2014 - 02.pdf carries Nos. 1 and 2). */
  includedAmendments: number
  /** How many Amendments the Standards List gives for this edition; 0 when not known. */
  listedAmendments: number
  kind: string
  year: string
  pages: number | null
  /** Current / Superseded / Withdrawn / Included (indexer, from names and Standards List); null before it is worked out. */
  status: string | null
  supersededBy: string | null
}

export type LibraryReference = {
  key: string
  cites: number
  file: LibraryFile | null
  /** Added by hand (Add Reference), not found in the Standard's text. */
  manual: boolean
}

export type IsLibraryFiles = {
  standards: LibraryFile[]
  amendments: LibraryFile[]
  manuals: LibraryFile[]
  references: LibraryReference[]
  older: LibraryFile[]
}

type DocRow = {
  id: number
  folder: string
  relpath: string
  kind: string
  pages: number | null
  category?: string | null
  amendment_no?: number | null
  version_status?: string | null
  superseded_by?: string | null
}

// '*' and not a column list: the version columns exist only after their release, and a list naming them would fail before.
const DOC_COLUMNS = '*'

const toFile = (d: DocRow): LibraryFile => ({
  relpath: d.relpath,
  name: d.relpath.split('/').pop() ?? d.relpath,
  base: d.folder,
  nature: d.kind === 'Product Manual' ? 'Guideline' : natureOfCategory(d.category),
  amendmentNo: d.amendment_no ?? null,
  includedAmendments: d.kind === 'Standard' ? Number(d.relpath.match(/\s-\s*(\d{1,2})\.pdf$/i)?.[1] ?? 0) : 0,
  listedAmendments: 0,
  kind: d.kind,
  year: editionOf(d.relpath).year,
  pages: d.pages,
  status: d.version_status ?? null,
  supersededBy: d.superseded_by ?? null,
})

const byYearDesc = (a: LibraryFile, b: LibraryFile) => Number(b.year || 0) - Number(a.year || 0) || a.name.localeCompare(b.name)

const refKey = (base: string, part: string | null | undefined) => `${base}${part ? ` Part ${part}` : ''}`

/** The standards a "Superseded by" note names: "IS 2062(Part1):2025" → IS 2062, Part 1 (several when listed). */
function supersedingKeys(note: string): Array<{ base: string; part: string }> {
  const out: Array<{ base: string; part: string }> = []
  for (const m of note.matchAll(/\b((?:IS|ISO|IEC)(?:\s*\/\s*(?:ISO|IEC))*)\s*(\d{2,6})\s*(?:\(\s*Part\s*-?\s*(\d+)\s*\)|Part\s*(\d+))?/gi)) {
    out.push({ base: `${m[1].toUpperCase().replace(/\s*\/\s*/g, ' ')} ${m[2]}`, part: m[3] ?? m[4] ?? '' })
  }
  return out
}

/**
 * A standard's number split for the IS Files table: "IS ISO 7240" → IS/ISO · 7240; the Part / Section comes from the
 * file name ("… Part 11 …" → 7240 (Part 11)).
 */
export function standardNumberOf(file: Pick<LibraryFile, 'base' | 'name'>): { prefix: string; number: string } {
  const base = (file.base || file.name.match(/^[A-Z][A-Z/ ]*?\s*\d+/)?.[0] || '').trim()
  const m = base.match(/^(.*?)\s*(\d[\d.]*)\s*$/)
  const prefix = m ? m[1].trim().replace(/\s+/g, '/') : ''
  const e = editionOf(file.name)
  const suffix = [e.part ? `Part ${e.part}` : '', e.section ? `Sec ${e.section}` : ''].filter(Boolean).join(' ')
  const number = m ? m[2] : base
  return { prefix, number: number ? `${number}${suffix ? ` (${suffix})` : ''}` : '' }
}

/** The library's category folder → the nature of the standard; '' for a category that does not say (ASTM …). */
function natureOfCategory(category: string | null | undefined): string {
  const c = (category ?? '').trim()
  if (/^product specification/i.test(c)) return 'Specification'
  if (/guideline/i.test(c)) return 'Guideline'
  if (/^dimension/i.test(c)) return 'Dimensions & Tolerances'
  if (/^(test method|code of practice|terminology)$/i.test(c)) return c
  if (/^safety standards?$/i.test(c)) return 'Safety Standard'
  if (/^system standards?$/i.test(c)) return 'System Standard'
  return ''
}

/** The nature of a standard from the Standards List type or its title. */
export function natureOf(type: string | null | undefined, title: string | null | undefined): string {
  const t = (type ?? '').trim()
  // "Other (see title)" and the like say nothing: the title decides then.
  if (t && !/^(is|standard|indian standard)$/i.test(t) && !/^other\b|see title/i.test(t)) return t
  const x = (title ?? '').toLowerCase()
  if (!x) return ''
  if (/code of (safe )?practice/.test(x)) return 'Code of Practice'
  if (/methods? (of|for) (sampling and )?(test|testing|analysis|measurement|determination)|test methods?|determination of/.test(x)) return 'Test Method'
  if (/guide(line)?s?\b|guidance/.test(x)) return 'Guideline'
  if (/glossary|terminology|vocabulary|definitions/.test(x)) return 'Terminology'
  if (/dimensions?\b/.test(x) && !/specification/.test(x)) return 'Dimensions'
  if (/specification|requirements?\b/.test(x)) return 'Specification'
  return ''
}

/** Each Standard's Amendment count from the Standards List (same Part and edition). */
async function fillListedAmendments(standards: LibraryFile[]): Promise<void> {
  const bases = [...new Set(standards.map((f) => f.base).filter(Boolean))]
  if (!bases.length) return
  const { data, error } = await supabase.from('standard_list').select('*').in('base', bases)
  if (error) return
  const rows = (data ?? []) as Array<{ base: string; part: string | null; revision_year: number | null; amendments: number | null }>
  for (const f of standards) {
    const part = editionOf(f.name).part
    const row = rows.find((r) => r.base === f.base && (r.part ?? '') === part && (!r.revision_year || String(r.revision_year) === f.year))
    f.listedAmendments = row?.amendments ?? 0
  }
}

/** Fills each file's nature from the Standards List (Part-matched when the list has that Part). Best effort. */
async function fillNatures(files: LibraryFile[]): Promise<void> {
  const bases = [...new Set(files.filter((f) => !f.nature).map((f) => f.base).filter(Boolean))]
  if (!bases.length) return
  const rows: Array<{ base: string; part: string | null; title: string | null; standard_type: string | null }> = []
  for (let i = 0; i < bases.length; i += 80) {
    const { data, error } = await supabase.from('standard_list').select('*').in('base', bases.slice(i, i + 80))
    if (error) return
    rows.push(...((data ?? []) as typeof rows))
  }
  for (const f of files.filter((x) => !x.nature)) {
    const part = editionOf(f.name).part
    const mine = rows.filter((r) => r.base === f.base)
    const row = mine.find((r) => (r.part ?? '') === part) ?? mine[0]
    if (row) f.nature = natureOf(row.standard_type, row.title)
  }
}

/** References added by hand; none while the table is not there yet (before its release). */
export async function manualReferences(isCodeId: string): Promise<Array<{ ref_base: string; ref_part: string }>> {
  const { data, error } = await supabase.from('is_code_reference_links').select('ref_base, ref_part').eq('is_code_id', isCodeId)
  return error ? [] : ((data ?? []) as Array<{ ref_base: string; ref_part: string }>)
}

/** Adds a Reference Standard to this IS Code for good (by number and Part: a newer edition is picked up by itself). */
export async function addReferenceLink(isCodeId: string, base: string, part: string): Promise<void> {
  const { error } = await supabase
    .from('is_code_reference_links')
    .upsert({ is_code_id: isCodeId, ref_base: base, ref_part: part }, { onConflict: 'is_code_id,ref_base,ref_part', ignoreDuplicates: true })
  if (error) throw new Error(error.message)
}

export type LibraryStandardHit = { base: string; part: string; key: string; file: LibraryFile; title: string }

/** Standards in the library whose number matches what was typed ("1608", "IS 1608 Part 1"), latest edition per Part. */
export async function searchLibraryStandards(text: string): Promise<LibraryStandardHit[]> {
  const num = text.match(/\d{2,5}/)?.[0]
  if (!num) return []
  const part = text.match(/\bpart\s*-?\s*(\d+)/i)?.[1] ?? ''
  const { data, error } = await supabase
    .from('standard_docs')
    .select(DOC_COLUMNS)
    .eq('kind', 'Standard')
    .ilike('folder', `%${num}%`)
    .limit(300)
  if (error) throw new Error(error.message)
  const best = new Map<string, LibraryStandardHit>()
  for (const d of ((data ?? []) as DocRow[]).filter((d) => !d.relpath.includes('::'))) {
    const e = editionOf(d.relpath)
    if (part && e.part !== part) continue
    const key = refKey(d.folder, e.part)
    const file = toFile(d)
    const have = best.get(key)
    if (!have || Number(file.year || 0) > Number(have.file.year || 0)) best.set(key, { base: d.folder, part: e.part, key, file, title: '' })
  }
  const hits = [...best.values()]
    .sort((a, b) => Number(!a.base.endsWith(` ${num}`)) - Number(!b.base.endsWith(` ${num}`)) || a.key.localeCompare(b.key, undefined, { numeric: true }))
    .slice(0, 30)
  if (hits.length) {
    const { data: list } = await supabase.from('standard_list').select('base, title').in('base', [...new Set(hits.map((h) => h.base))])
    const titles = new Map(((list ?? []) as Array<{ base: string; title: string | null }>).map((l) => [l.base, l.title ?? '']))
    for (const h of hits) h.title = titles.get(h.base) ?? ''
  }
  return hits
}

export const EMPTY_LIBRARY_FILES: IsLibraryFiles = { standards: [], amendments: [], manuals: [], references: [], older: [] }

export async function loadIsLibraryFiles(isCodeId: string): Promise<IsLibraryFiles> {
  const [folders, edition] = await Promise.all([fetchStandardFolders(isCodeId), fetchIsCodeEdition(isCodeId)])
  if (!folders.length) return EMPTY_LIBRARY_FILES
  const { data, error } = await supabase.from('standard_docs').select(DOC_COLUMNS).in('folder', folders)
  if (error) throw new Error(error.message)
  const docs = ((data ?? []) as DocRow[]).filter((d) => !d.relpath.includes('::'))
  // The latest edition of the IS Code's own Part / Section (the Master's revision year may be an older one).
  const picked = await pickStandardDocs(folders, edition ? { ...edition, year: '' } : null)
  const pickedSet = new Set([...picked.standards, ...picked.manuals])
  const standards = docs.filter((d) => d.kind === 'Standard' && pickedSet.has(d.relpath)).map(toFile).sort(byYearDesc)
  const mainYears = new Set(standards.map((s) => s.year))
  const samePart = (relpath: string) => {
    const e = editionOf(relpath)
    const main = standards[0] ? editionOf(standards[0].relpath) : edition
    return !main || (e.part === (main.part ?? '') && e.section === (main.section ?? ''))
  }
  const amendmentDocs = docs.filter((d) => d.kind === 'Amendment' && samePart(d.relpath))
  const amendments = amendmentDocs.filter((d) => mainYears.has(editionOf(d.relpath).year)).map(toFile).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  const manuals = docs.filter((d) => d.kind === 'Product Manual' && pickedSet.has(d.relpath)).map(toFile).sort(byYearDesc)
  const shown = new Set([...standards, ...amendments, ...manuals].map((f) => f.relpath))
  const older = docs
    .filter((d) => !shown.has(d.relpath) && samePart(d.relpath) && !/\/_Extra\//.test(d.relpath))
    .map(toFile)
    .sort(byYearDesc)

  // Standards the current Standard names, most cited first, each with its latest edition in the library (same Part),
  // and the ones staff added by hand.
  const mainIds = docs.filter((d) => standards.some((s) => s.relpath === d.relpath)).map((d) => d.id)
  let references: LibraryReference[] = []
  const merged = new Map<string, { base: string; part: string; cites: number; manual: boolean }>()
  if (mainIds.length) {
    const { data: refRows } = await supabase.from('standard_refs').select('ref_base, ref_part, cites').in('doc_id', mainIds)
    for (const r of (refRows ?? []) as Array<{ ref_base: string; ref_part: string; cites: number }>) {
      const key = refKey(r.ref_base, r.ref_part)
      const m = merged.get(key) ?? { base: r.ref_base, part: r.ref_part ?? '', cites: 0, manual: false }
      m.cites += r.cites ?? 1
      merged.set(key, m)
    }
  }
  for (const r of await manualReferences(isCodeId)) {
    const key = refKey(r.ref_base, r.ref_part)
    merged.set(key, { ...(merged.get(key) ?? { base: r.ref_base, part: r.ref_part, cites: 0 }), manual: true })
  }
  if (merged.size) {
    const bases = [...new Set([...merged.values()].map((m) => m.base))]
    const refDocs: DocRow[] = []
    for (let i = 0; i < bases.length; i += 80) {
      const { data: rd } = await supabase
        .from('standard_docs')
        .select(DOC_COLUMNS)
        .in('folder', bases.slice(i, i + 80))
        .eq('kind', 'Standard')
      refDocs.push(...(((rd ?? []) as DocRow[]).filter((d) => !d.relpath.includes('::'))))
    }
    // A withdrawn standard is never a reference (owner, 1 Dec 2026): not listed, so Ask AI never reads it either.
    const withdrawn = (f: LibraryFile) => f.status === 'Withdrawn'
    const pick = (base: string, part: string) =>
      refDocs
        .filter((d) => d.folder === base)
        .filter((d) => {
          const e = editionOf(d.relpath)
          return part ? e.part === part : !e.part
        })
        .map(toFile)
        .sort(
          (a, b) =>
            Number(b.status !== 'Superseded') - Number(a.status !== 'Superseded') ||
            (Number(b.pages ?? 0) > 0 ? 1 : 0) - (Number(a.pages ?? 0) > 0 ? 1 : 0) ||
            byYearDesc(a, b),
        )
    const resolved = [...merged.entries()].map(([key, m]) => {
      const all = pick(m.base, m.part)
      const candidates = all.filter((f) => !withdrawn(f))
      return { key, m, file: candidates[0] ?? null, onlyWithdrawn: all.length > 0 && !candidates.length }
    })
    // A superseded standard is never the reference either (owner, 1 Dec 2026): even when the Standard's text still
    // names the old one, the one that replaced it is listed ("IS 2062" → "IS 2062(Part1):2025").
    const targets = resolved.flatMap((r) => (r.file?.status === 'Superseded' && r.file.supersededBy ? supersedingKeys(r.file.supersededBy) : []))
    const missing = [...new Set(targets.map((t) => t.base))].filter((b) => !refDocs.some((d) => d.folder === b))
    if (missing.length) {
      const { data: rd } = await supabase.from('standard_docs').select(DOC_COLUMNS).in('folder', missing).eq('kind', 'Standard')
      refDocs.push(...(((rd ?? []) as DocRow[]).filter((d) => !d.relpath.includes('::'))))
    }
    const out = new Map<string, LibraryReference>()
    const put = (key: string, file: LibraryFile | null, cites: number, manual: boolean) => {
      const have = out.get(key)
      out.set(key, { key, file: have?.file ?? file, cites: (have?.cites ?? 0) + cites, manual: (have?.manual ?? false) || manual })
    }
    for (const r of resolved) {
      if (r.onlyWithdrawn) continue
      const newer =
        r.file?.status === 'Superseded' && r.file.supersededBy
          ? supersedingKeys(r.file.supersededBy).flatMap((t) => {
              const f = pick(t.base, t.part).find((x) => !withdrawn(x) && x.status !== 'Superseded')
              return f ? [{ key: refKey(t.base, t.part), file: f }] : []
            })
          : []
      if (newer.length) for (const n of newer) put(n.key, n.file, r.m.cites, r.m.manual)
      else put(r.key, r.file, r.m.cites, r.m.manual)
    }
    references = [...out.values()].sort(
      (a, b) =>
        Number(b.manual) - Number(a.manual) ||
        Number(Boolean(b.file)) - Number(Boolean(a.file)) ||
        b.cites - a.cites ||
        a.key.localeCompare(b.key, undefined, { numeric: true }),
    )
  }
  await fillListedAmendments(standards).catch(() => undefined)
  await fillNatures([...standards, ...amendments, ...manuals, ...older, ...references.flatMap((r) => (r.file ? [r.file] : []))]).catch(() => undefined)
  return { standards, amendments, manuals, references, older }
}

/** A short-lived link to a library PDF, to show it inside the app (the server lets only the app frame it). */
export async function libraryFileUrl(relpath: string): Promise<string> {
  const { data: sessionData } = await supabase.auth.getSession()
  const accessToken = sessionData.session?.access_token
  if (!accessToken) throw new Error('Session Expired. Please Sign In Again.')
  const base = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`
  const res = await fetch(`${base}/standards/file-link`, {
    method: 'POST',
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string,
      Authorization: `Bearer ${accessToken}`,
      'X-User-Jwt': accessToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ relpath }),
  })
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string }
  if (!res.ok || !body.token) throw new Error(body.error || 'Could Not Open the File.')
  return `${base}/standards/file?t=${encodeURIComponent(body.token)}`
}

/** Opens a library PDF in a new browser tab, or downloads it. */
export async function openLibraryFile(relpath: string, download = false, page?: number): Promise<void> {
  // The tab is opened at once (inside the click), else the browser blocks it as a pop-up.
  const tab = download ? null : window.open('', '_blank')
  try {
    const { data: sessionData } = await supabase.auth.getSession()
    const accessToken = sessionData.session?.access_token
    if (!accessToken) throw new Error('Session Expired. Please Sign In Again.')
    const base = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`
    const res = await fetch(`${base}/standards/file-link`, {
      method: 'POST',
      headers: {
        apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string,
        Authorization: `Bearer ${accessToken}`,
        'X-User-Jwt': accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ relpath }),
    })
    const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string }
    if (!res.ok || !body.token) throw new Error(body.error || 'Could Not Open the File.')
    const url = `${base}/standards/file?t=${encodeURIComponent(body.token)}${download ? '&download=1' : ''}${!download && page ? `#page=${page}` : ''}`
    if (tab) {
      tab.location.href = url
      return
    }
    const a = document.createElement('a')
    a.href = url
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
  } catch (err) {
    tab?.close()
    throw err
  }
}
