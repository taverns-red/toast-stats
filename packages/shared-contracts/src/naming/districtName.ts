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

/**
 * Takes a district id ("09", "61", "F", "U") or a stored name ("District 09")
 * and returns the reader-facing name. A name of several words that does not
 * start with "District" is descriptive and comes back unchanged. A missing
 * route param gives ''.
 */
export function districtDisplayName(
  idOrName: string | null | undefined
): string {
  const raw = (idOrName ?? '').trim()
  if (raw === '') return ''
  if (NUMERIC_ID.test(raw)) return `District ${Number(raw)}`
  if (NAMED.test(raw)) {
    const named = raw.replace(NAMED_NUMBER, (_, n: string) => `District ${n}`)
    return named.replace(/^district/, 'District')
  }
  if (/\s/.test(raw)) return raw
  return `District ${raw}`
}
