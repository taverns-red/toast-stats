/**
 * The one spelling of a district's name for readers (#3136): "District 9",
 * never "District 09". TI's own pages disagree (the dashboards pad, the
 * district list doesn't), so Ron chose the unpadded form. Display only: ids
 * in URLs, data keys and file names stay as TI sends them.
 * Enforced by `districtDisplayName.test.ts` and, in the frontend,
 * `districtNumberFormat.guard.test.ts`.
 */

const NUMERIC_ID = /^\d+$/
const NAMED = /^District(?=\s|\d|$)/i
const NAMED_NUMBER = /^District\s*0*(\d+)/i
// TI's "U" holds the clubs in no district, so it isn't "District U" (#3335).
const UNDISTRICTED = /^(?:(?:District\s*)?U|Undistricted)$/i

/**
 * Takes a district id ("09", "61", "F", "U") or a stored name ("District 09")
 * and returns the reader-facing name; U, by any spelling, is "Undistricted".
 * A name of several words that does not start with "District" is descriptive
 * and comes back unchanged. A missing route param gives ''.
 */
export function districtDisplayName(
  idOrName: string | null | undefined
): string {
  const raw = (idOrName ?? '').trim()
  if (raw === '') return ''
  if (UNDISTRICTED.test(raw)) return 'Undistricted'
  if (NUMERIC_ID.test(raw)) return `District ${Number(raw)}`
  if (NAMED.test(raw)) {
    const named = raw.replace(NAMED_NUMBER, (_, n: string) => `District ${n}`)
    return named.replace(/^district/, 'District')
  }
  if (/\s/.test(raw)) return raw
  return `District ${raw}`
}

/**
 * True for TI's "U" id. Sentences that read "in District 9" need other words
 * for U ("undistricted"), so callers key on the id, never on the display name.
 */
export function isUndistrictedId(id: string | null | undefined): boolean {
  return (id ?? '').trim().toUpperCase() === 'U'
}
