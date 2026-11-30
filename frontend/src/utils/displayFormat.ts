/* Shared display spellings (#2648). The same quantity used to be written many
   ways on one screen; each helper here is the single spelling. Display only:
   nothing here resolves a program year or reads data. Dates live in
   `dateFormatting.formatDateText`. */

import {
  districtDisplayName,
  isUndistrictedId,
} from '@taverns-red/shared-contracts'

const MINUS = '−'

/** "+312", "−2,501", "0": true minus sign, thousands separators. `zero` lets a
 *  caller choose how no change reads (the club trend uses "±0"). */
export function signedDelta(n: number, zero = '0'): string {
  if (!Number.isFinite(n) || n === 0) return zero
  return `${n > 0 ? '+' : MINUS}${Math.abs(n).toLocaleString()}`
}

/** "+3.0%", "−2.0%", "0.0%": one decimal, true minus sign. */
export function signedPercent(percent: number): string {
  if (!Number.isFinite(percent)) return '0.0%'
  const text = Math.abs(percent).toFixed(1)
  if (Number(text) === 0) return '0.0%'
  return `${percent > 0 ? '+' : MINUS}${text}%`
}

/** "PY 2026–27" ('long') or "PY 26–27" ('short'), en dash. Takes the
 *  start year or any "2026-2027" / "2026-27" label; an unparseable label is
 *  returned unchanged. */
export function formatPY(
  py: string | number,
  style: 'long' | 'short' = 'long'
): string {
  let start: number
  if (typeof py === 'number') {
    start = py
  } else {
    const m = /^(\d{4})\s*[-–—]\s*\d{2,4}$/.exec(py.trim())
    if (!m) return py
    start = Number(m[1])
  }
  const end = String((start + 1) % 100).padStart(2, '0')
  const from = style === 'short' ? String(start % 100).padStart(2, '0') : start
  return `PY ${from}–${end}`
}

const isNumericId = (id: string) => /^\d+$/.test(id.trim())

/** District link text: "D93". The undistricted bucket ("U") is named. */
export function formatDistrict(id: string): string {
  const raw = id.trim()
  if (raw === 'U') return 'Undistricted'
  return `D${isNumericId(raw) ? Number(raw) : raw}`
}

/** The accessible name that goes with `formatDistrict`: "District 93". */
export function districtAriaLabel(id: string): string {
  return districtDisplayName(id)
}

/* Sentences built around a district's name (#3335). Each one is here, not at
   its call site, because U ("Undistricted") needs different words. */

/** "in District 9", or "undistricted" for U. `name` overrides the formatted
 *  id (a stored name). */
export function inDistrict(
  id: string,
  name: string = districtDisplayName(id)
): string {
  return isUndistrictedId(id) ? 'undistricted' : `in ${name}`
}

/** "All clubs in District 9", or "All undistricted clubs" for U. */
export function allClubsIn(id: string): string {
  return isUndistrictedId(id)
    ? 'All undistricted clubs'
    : `All clubs ${inDistrict(id)}`
}

/** The club page's notice for a club that left the URL's district. */
export function clubMovedMessage(m: {
  club: string
  fromId: string
  fromName: string
  toId: string
  toName: string
  after: string | null
}): string {
  const left = `${m.club} is no longer ${inDistrict(m.fromId, m.fromName)}`
  return m.after
    ? `${left} — it moved to ${m.toName} after ${m.after}.`
    : `${left} — it is now ${inDistrict(m.toId, m.toName)}.`
}

/** The error page's lead above a district's subpage links. */
export function districtPagesQuestion(id: string | undefined): string {
  return isUndistrictedId(id)
    ? 'Did you mean one of the Undistricted pages?'
    : `Did you mean one of ${districtDisplayName(id)}'s pages?`
}

/** The accessible name of the "my district" star. */
export function myDistrictToggleLabel(id: string, isMine: boolean): string {
  const name = districtDisplayName(id)
  if (isUndistrictedId(id)) {
    return isMine ? `Remove ${name} as my district` : `Make ${name} my district`
  }
  return isMine ? `Unset ${name} as my district` : `Set ${name} as my district`
}
