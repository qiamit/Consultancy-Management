import { supabase } from '@/lib/supabaseClient'
import { ModuleEditConflictError, mergeModulePayload } from './moduleSaveMerge'
import type { BisPrintDocumentKind } from '../print/printBisDocument'
import type { TechnicalStaffRow } from '../print/technicalStaffHtml'
import type { TopManagementRow } from '../print/topManagementHtml'

export type TopManagementModulePayload = {
  rows: TopManagementRow[]
  /** 'table': the Authorized Signatory follows the tick in the Top Management table. */
  authorizedSignatoryMode?: 'table'
  signatoryName: string
  signatoryDesignation: string
  /** When true, Authorized Signatory section is enabled (the person the Authorization Letter authorizes). */
  includeAuthorizedSignatory: boolean
  authorizedSignatoryName: string
  authorizedSignatoryDesignation: string
  authorizedSignatoryEmail: string
  authorizedSignatoryMobile: string
  /** Person name from Top Management table rows (Authorized By). */
  authorizedBy: string
  authorizedSignatureFileId: string
  authorizedSignatureFileName: string
  authorizedSignatureStoragePath: string
  /** When true, authorized signatory (name/designation/signature) is used on all BIS print documents. */
  applyAuthorizedSignatureToDocuments: boolean
}

export type TechnicalStaffModulePayload = {
  rows: TechnicalStaffRow[]
  signatoryName: string
  signatoryDesignation: string
}

function formatApiError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message
  if (err && typeof err === 'object') {
    const e = err as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown }
    const parts = [e.message, e.details, e.hint, e.code]
      .map((v) => String(v ?? '').trim())
      .filter(Boolean)
    if (parts.length > 0) return parts.join(' — ')
  }
  return 'Something went wrong'
}

/**
 * What this browser tab last knew about each module row, so a save can tell whether someone else
 * saved in between (see moduleSaveMerge.ts).
 *   version  = the row's updated_at when read or last saved here (null: the row did not exist);
 *   base     = the payload this tab's screens were built from;
 *   diverged = the database holds merged-in changes from someone else that the open screen does not show.
 */
type KnownModule = { version: string | null; base: Record<string, unknown> | null; diverged: boolean }
const knownModules = new Map<string, KnownModule>()
/** Saves of one module run one after another, so two quick autosaves cannot trip over each other. */
const saveQueues = new Map<string, Promise<void>>()

/** A private copy: callers keep editing the object they passed in. */
function snapshot(payload: Record<string, unknown> | null): Record<string, unknown> | null {
  return payload ? (JSON.parse(JSON.stringify(payload)) as Record<string, unknown>) : null
}

const moduleKey = (projectId: string, moduleKind: string) => `${projectId}|${moduleKind}`

function asPayload(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

type ModuleRow = { payload?: unknown; updated_at?: string | null }

async function readModuleRow(projectId: string, moduleKind: string): Promise<ModuleRow | null> {
  const { data, error } = await supabase
    .from('bis_project_module_data')
    .select('payload, updated_at')
    .eq('bis_project_id', projectId)
    .eq('module_kind', moduleKind)
    .maybeSingle()
  if (error) throw new Error(formatApiError(error))
  return (data as ModuleRow | null) ?? null
}

export async function fetchBisModulePayload(
  projectId: string,
  moduleKind: BisPrintDocumentKind,
): Promise<Record<string, unknown> | null> {
  const row = await readModuleRow(projectId, moduleKind)
  const payload = asPayload(row?.payload)
  knownModules.set(moduleKey(projectId, moduleKind), {
    version: row?.updated_at ?? null,
    base: snapshot(payload),
    diverged: false,
  })
  return payload
}

/** Writes the whole row (insert or replace). Used when this tab never read the module. */
async function upsertModuleRow(
  projectId: string,
  moduleKind: string,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const { data, error } = await supabase
    .from('bis_project_module_data')
    .upsert(
      { bis_project_id: projectId, module_kind: moduleKind, payload, updated_at: new Date().toISOString() },
      { onConflict: 'bis_project_id,module_kind' },
    )
    .select('updated_at')
  if (error) throw new Error(formatApiError(error))
  return ((data as ModuleRow[] | null)?.[0]?.updated_at as string | undefined) ?? null
}

/** Replaces the payload only if the row is still at `version`. Returns the new version, or null if it moved on. */
async function updateModuleRowAt(
  projectId: string,
  moduleKind: string,
  payload: Record<string, unknown>,
  version: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from('bis_project_module_data')
    .update({ payload, updated_at: new Date().toISOString() })
    .eq('bis_project_id', projectId)
    .eq('module_kind', moduleKind)
    .eq('updated_at', version)
    .select('updated_at')
  if (error) throw new Error(formatApiError(error))
  return ((data as ModuleRow[] | null)?.[0]?.updated_at as string | undefined) ?? null
}

async function saveModuleNow(
  projectId: string,
  moduleKind: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const key = moduleKey(projectId, moduleKind)
  const known = knownModules.get(key)

  // This tab never read the module: nothing to compare with, so write as before.
  if (!known) {
    const version = await upsertModuleRow(projectId, moduleKind, payload)
    if (version) knownModules.set(key, { version, base: snapshot(payload), diverged: false })
    return
  }

  // Nobody else's changes are pending and the row is still as this tab read it: plain save.
  if (known.version && !known.diverged) {
    const version = await updateModuleRowAt(projectId, moduleKind, payload, known.version)
    if (version) {
      knownModules.set(key, { version, base: snapshot(payload), diverged: false })
      return
    }
  }

  // The row changed (or appeared) since this tab read it: merge field by field instead of overwriting.
  let lastTried: string | null = known.diverged ? null : known.version
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await readModuleRow(projectId, moduleKind)
    if (!current || !current.updated_at) {
      // No row (never saved, or removed meanwhile): this save creates it.
      const version = await upsertModuleRow(projectId, moduleKind, payload)
      knownModules.set(key, { version, base: snapshot(payload), diverged: false })
      return
    }
    if (current.updated_at === lastTried) {
      // The row did not move, yet the save matched nothing: the database refused the write.
      throw new Error('You do not have permission to change this section.')
    }
    const merged = mergeModulePayload(known.base, payload, asPayload(current.payload))
    if (merged.conflicts.length > 0) throw new ModuleEditConflictError(merged.conflicts)
    const version = await updateModuleRowAt(projectId, moduleKind, merged.payload, current.updated_at)
    if (version) {
      // `base` stays what the open screen shows, so its next save only carries what the user edits next.
      knownModules.set(key, { version, base: snapshot(payload), diverged: merged.tookTheirs })
      return
    }
    lastTried = current.updated_at
  }
  throw new ModuleEditConflictError([])
}

/**
 * Saves a module. If someone else saved the same module after this tab read it, their fields are kept
 * and only the fields changed here are written; a clash on the same field throws ModuleEditConflictError
 * and saves nothing.
 */
export async function saveBisModulePayload(
  projectId: string,
  moduleKind: BisPrintDocumentKind,
  payload: Record<string, unknown>,
): Promise<void> {
  const key = moduleKey(projectId, moduleKind)
  const previous = saveQueues.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(() => saveModuleNow(projectId, moduleKind, payload))
  saveQueues.set(key, run)
  try {
    await run
  } finally {
    if (saveQueues.get(key) === run) saveQueues.delete(key)
  }
}

export async function copyBisModulePayload(
  sourceProjectId: string,
  targetProjectId: string,
  moduleKind: BisPrintDocumentKind,
): Promise<boolean> {
  const payload = await fetchBisModulePayload(sourceProjectId, moduleKind)
  if (!payload) return false

  // OSL QR pools must only move via explicit "Import from Application" transfer —
  // never via module Import (that was leaving ghost unused codes on other licenses).
  if (moduleKind === 'osl-sample-requirements') {
    const targetExisting = await fetchBisModulePayload(targetProjectId, moduleKind)
    const keepImported =
      targetExisting && typeof targetExisting === 'object' && !Array.isArray(targetExisting)
        ? (targetExisting as Record<string, unknown>).importedQrCodes ??
          (targetExisting as Record<string, unknown>).imported_qr_codes ??
          []
        : []
    await saveBisModulePayload(targetProjectId, moduleKind, {
      ...payload,
      importedQrCodes: Array.isArray(keepImported) ? keepImported : [],
      imported_qr_codes: undefined,
    })
    return true
  }

  await saveBisModulePayload(targetProjectId, moduleKind, payload)
  return true
}

function asRows<T extends { [K in keyof T]?: string }>(
  raw: unknown,
  keys: (keyof T)[],
): T[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => {
    const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    const out = {} as T
    for (const key of keys) {
      out[key] = String(row[key as string] ?? '').trim() as T[keyof T]
    }
    return out
  })
}

export function parseTopManagementPayload(
  payload: Record<string, unknown> | null,
): TopManagementModulePayload {
  return {
    rows: asRows<Omit<TopManagementRow, 'applySignatureToDocuments' | 'isAuthorizedSignatory'>>(payload?.rows, [
      'personName',
      'designation',
      'email',
      'mobile',
      'signatureFileId',
      'signatureFileName',
      'signatureStoragePath',
    ]).map((row, index) => {
      const raw = Array.isArray(payload?.rows) ? payload?.rows[index] : null
      const flag =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? Boolean((raw as Record<string, unknown>).applySignatureToDocuments)
          : false
      const authorized =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? Boolean((raw as Record<string, unknown>).isAuthorizedSignatory)
          : false
      return { ...row, applySignatureToDocuments: flag, isAuthorizedSignatory: authorized }
    }),
    authorizedSignatoryMode: payload?.authorizedSignatoryMode === 'table' ? 'table' : undefined,
    signatoryName: String(payload?.signatoryName ?? '').trim(),
    signatoryDesignation: String(payload?.signatoryDesignation ?? '').trim(),
    includeAuthorizedSignatory:
      Boolean(payload?.includeAuthorizedSignatory) ||
      Boolean(String(payload?.authorizedSignatoryName ?? '').trim()) ||
      Boolean(String(payload?.authorizedSignatoryDesignation ?? '').trim()) ||
      Boolean(String(payload?.authorizedBy ?? '').trim()) ||
      Boolean(String(payload?.authorizedSignatureStoragePath ?? '').trim()) ||
      Boolean(payload?.applyAuthorizedSignatureToDocuments),
    authorizedSignatoryName: String(payload?.authorizedSignatoryName ?? '').trim(),
    authorizedSignatoryDesignation: String(
      payload?.authorizedSignatoryDesignation ?? '',
    ).trim(),
    authorizedSignatoryEmail: String(payload?.authorizedSignatoryEmail ?? '').trim(),
    authorizedSignatoryMobile: String(payload?.authorizedSignatoryMobile ?? '').trim(),
    authorizedBy: String(payload?.authorizedBy ?? '').trim(),
    authorizedSignatureFileId: String(payload?.authorizedSignatureFileId ?? '').trim(),
    authorizedSignatureFileName: String(
      payload?.authorizedSignatureFileName ?? '',
    ).trim(),
    authorizedSignatureStoragePath: String(
      payload?.authorizedSignatureStoragePath ?? '',
    ).trim(),
    applyAuthorizedSignatureToDocuments: Boolean(
      payload?.applyAuthorizedSignatureToDocuments,
    ),
  }
}

export function parseTechnicalStaffPayload(
  payload: Record<string, unknown> | null,
): TechnicalStaffModulePayload {
  return {
    rows: asRows<Omit<TechnicalStaffRow, 'applySignatureToDocuments'>>(payload?.rows, [
      'personName',
      'designation',
      'educationalQualification',
      'experienceYears',
      'appointmentDate',
      'appointmentReferenceNo',
      'appointmentLetterFileId',
      'appointmentLetterFileName',
      'appointmentLetterStoragePath',
      'educationCertificateFileId',
      'educationCertificateFileName',
      'educationCertificateStoragePath',
      'photoFileId',
      'photoFileName',
      'photoStoragePath',
      'signatureFileId',
      'signatureFileName',
      'signatureStoragePath',
    ]).map((row, index) => {
      const raw = Array.isArray(payload?.rows) ? payload?.rows[index] : null
      const flag =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? Boolean((raw as Record<string, unknown>).applySignatureToDocuments)
          : false
      return { ...row, applySignatureToDocuments: flag }
    }),
    signatoryName: String(payload?.signatoryName ?? '').trim(),
    signatoryDesignation: String(payload?.signatoryDesignation ?? '').trim(),
  }
}

/** Prefer Apply-signature person, then QC-like designation, then first named row / signatory. */
export function resolveTechnicalStaffForTestedBy(
  payload: Record<string, unknown> | null,
): {
  personName: string
  designation: string
  signatureStoragePath: string
  signatureFileName: string
  applySignatureToDocuments: boolean
} | null {
  const parsed = parseTechnicalStaffPayload(payload)
  const named = parsed.rows.filter((r) => r.personName.trim())
  const applied = named.find((r) => r.applySignatureToDocuments) ?? null
  const qcLike =
    named.find((r) =>
      /quality\s*control|\bqc\b|incharge|in-charge|technical\s*staff/i.test(
        `${r.designation} ${r.personName}`,
      ),
    ) ?? null
  const person = applied ?? qcLike ?? named[0] ?? null
  if (person) {
    return {
      personName: person.personName.trim(),
      designation: person.designation.trim(),
      signatureStoragePath: person.signatureStoragePath.trim(),
      signatureFileName: person.signatureFileName.trim(),
      applySignatureToDocuments: Boolean(person.applySignatureToDocuments),
    }
  }
  if (parsed.signatoryName.trim()) {
    return {
      personName: parsed.signatoryName.trim(),
      designation: parsed.signatoryDesignation.trim(),
      signatureStoragePath: '',
      signatureFileName: '',
      applySignatureToDocuments: false,
    }
  }
  return null
}

export function emptyTopManagementPayload(): TopManagementModulePayload {
  return {
    rows: [
      {
        personName: '',
        designation: '',
        email: '',
        mobile: '',
        signatureFileId: '',
        signatureFileName: '',
        signatureStoragePath: '',
        applySignatureToDocuments: false,
      },
    ],
    signatoryName: '',
    signatoryDesignation: '',
    includeAuthorizedSignatory: false,
    authorizedSignatoryName: '',
    authorizedSignatoryDesignation: '',
    authorizedSignatoryEmail: '',
    authorizedSignatoryMobile: '',
    authorizedBy: '',
    authorizedSignatureFileId: '',
    authorizedSignatureFileName: '',
    authorizedSignatureStoragePath: '',
    applyAuthorizedSignatureToDocuments: false,
  }
}

export function emptyTechnicalStaffRow(): TechnicalStaffRow {
  return {
    personName: '',
    designation: '',
    educationalQualification: '',
    experienceYears: '',
    appointmentDate: '',
    appointmentReferenceNo: '',
    appointmentLetterFileId: '',
    appointmentLetterFileName: '',
    appointmentLetterStoragePath: '',
    educationCertificateFileId: '',
    educationCertificateFileName: '',
    educationCertificateStoragePath: '',
    photoFileId: '',
    photoFileName: '',
    photoStoragePath: '',
    signatureFileId: '',
    signatureFileName: '',
    signatureStoragePath: '',
    applySignatureToDocuments: false,
  }
}

export function emptyTechnicalStaffPayload(): TechnicalStaffModulePayload {
  return {
    rows: [emptyTechnicalStaffRow()],
    signatoryName: '',
    signatoryDesignation: '',
  }
}
