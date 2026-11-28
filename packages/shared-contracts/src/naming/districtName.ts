/**
 * The one spelling of a district's name for readers (#3136): "District 9",
 * never "District 09". TI's own pages disagree (the dashboards pad, the
 * district list doesn't), so Ron chose the unpadded form. Display only: ids
 * in URLs, data keys and file names stay as TI sends them.
 * Enforced by `districtDisplayName.test.ts` and, in the frontend,
 * `districtNumberFormat.guard.test.ts`.
 */

const NUMERIC_ID = /^\d+$/
const LETTER_ID = /^[A-Z]$/
const PADDED_NAME = /^District\s+0+(?=\d)/i

/**
 * Takes a district id ("09", "61", "F", "U") or a stored name ("District 09")
 * and returns the reader-facing name. Anything else, such as a descriptive
 * name, comes back unchanged. A missing route param gives ''.
 */
export function districtDisplayName(
  idOrName: string | null | undefined
): string {
  const raw = (idOrName ?? '').trim()
  if (NUMERIC_ID.test(raw)) return `District ${Number(raw)}`
  if (LETTER_ID.test(raw)) return `District ${raw}`
  return raw.replace(PADDED_NAME, 'District ')
}
