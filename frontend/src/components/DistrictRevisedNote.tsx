import React from 'react'
import { Link } from 'react-router-dom'
import { useDistrictRevision } from '../hooks/useDistrictRevision'
import { formatShortDate } from '../utils/dateFormatting'
import { newestMonthEndOnOrBefore } from '../utils/snapshotPoints'

interface DistrictRevisedNoteProps {
  districtId: string
  viewedDate: string | undefined
  /** The district's newest snapshot date, to find its newest month end. */
  latestSnapshotDate: string | undefined
  /** Where it sits: the desktop header's action row (default) or the phone
   * context sheet, which has its own test id and class. */
  placement?: 'header' | 'sheet'
}

/**
 * "Month-end figures revised <date>. See what changed." linking to What
 * Changed on that month end's newest revision (#2475). It is separate from
 * the freshness pill, which has a fixed width (#2472).
 *
 * What Changed offers revisions only for the newest month end, so the note
 * appears only when that is the date on screen. It takes no line of its own
 * (#3466): on desktop it shares the header's action row with the freshness
 * pill, and on phones, where that row is hidden, the context sheet carries
 * it. A line under the lede pushed first content past the phone budgets on
 * every district page during TI's month-end close.
 */
export const DistrictRevisedNote: React.FC<DistrictRevisedNoteProps> = ({
  districtId,
  viewedDate,
  latestSnapshotDate,
  placement = 'header',
}) => {
  const monthEnd =
    viewedDate &&
    latestSnapshotDate &&
    viewedDate === newestMonthEndOnOrBefore(latestSnapshotDate)
      ? viewedDate
      : undefined
  const revision = useDistrictRevision(districtId, monthEnd)
  if (!monthEnd) return null
  const query = revision
    ? new URLSearchParams({ from: revision.from, to: revision.to }).toString()
    : ''
  const sheet = placement === 'sheet'
  return (
    <p
      className={
        sheet
          ? 'district-revised-note context-sheet__revised'
          : 'district-revised-note'
      }
      data-testid={
        sheet ? 'context-sheet-revised-note' : 'district-revised-note'
      }
    >
      {revision && (
        <Link to={`/district/${districtId}/changes?${query}`}>
          Month-end figures revised {formatShortDate(revision.revisedOn)}.{' '}
          {/* Kept whole, so a two-line wrap breaks between the sentences. */}
          <span className="district-revised-note__cta">See what changed.</span>
        </Link>
      )}
    </p>
  )
}
