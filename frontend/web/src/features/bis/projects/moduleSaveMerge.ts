/**
 * Two people (or two tabs) editing the same module of the same application.
 *
 * A module is stored as one JSON object. Saving the whole object from an older copy used to wipe
 * whatever someone else had saved in between. `mergeModulePayload` is a three-way merge on the
 * object's top-level fields:
 *   base   = the module as this window last knew it,
 *   mine   = what this window is saving now,
 *   theirs = what is in the database now.
 * A field only this window changed keeps this window's value; a field only the other person changed
 * keeps theirs; a field both changed to different values is a real clash and is reported.
 */

/** JSON text that does not depend on key order (the database returns keys in its own order). */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const keys = Object.keys(obj)
      .filter((key) => obj[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(obj[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

export type ModuleMergeResult = {
  payload: Record<string, unknown>
  /** Top-level fields changed by both sides to different values. */
  conflicts: string[]
  /** True when the merged result carries something from `theirs` that `mine` does not have. */
  tookTheirs: boolean
}

export function mergeModulePayload(
  base: Record<string, unknown> | null,
  mine: Record<string, unknown>,
  theirs: Record<string, unknown> | null,
): ModuleMergeResult {
  const b = base ?? {}
  const t = theirs ?? {}
  const payload: Record<string, unknown> = {}
  const conflicts: string[] = []
  let tookTheirs = false
  for (const key of new Set([...Object.keys(b), ...Object.keys(mine), ...Object.keys(t)])) {
    const baseJson = stableJson(b[key])
    const mineJson = stableJson(mine[key])
    const theirsJson = stableJson(t[key])
    const mineChanged = mineJson !== baseJson
    const theirsChanged = theirsJson !== baseJson
    if (mineChanged && theirsChanged && mineJson !== theirsJson) conflicts.push(key)
    const value = mineChanged ? mine[key] : t[key]
    if (!mineChanged && theirsJson !== mineJson) tookTheirs = true
    if (value !== undefined) payload[key] = value
  }
  return { payload, conflicts, tookTheirs }
}

/** Shown when the same field was changed in two places; nothing is saved, nothing is overwritten. */
export class ModuleEditConflictError extends Error {
  readonly conflicts: string[]
  constructor(conflicts: string[]) {
    super(
      'Someone else saved changes to this section while you had it open, in the same part you changed. ' +
        'Your change was not saved, so their work is not lost. Close this window, open it again to see the latest, then make your change again.',
    )
    this.name = 'ModuleEditConflictError'
    this.conflicts = conflicts
  }
}
