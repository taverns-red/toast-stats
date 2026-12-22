import type { ClubMeetingInfo } from '../../utils/clubMeetingInfo'

/* #3409 — the longest schedule or mode kept whole on phones. A whole item longer
 * than the line wraps inside its own full-width box and pushes the next fact
 * to a new line, a line the hero can't spare (club 977: "1st Thu (online) |
 * 3rd Thu (in-person) · 7:00 to 8:30 PM"). 32 characters fit the 256 px
 * line of a 320 px phone; "Wednesday · 12:00 to 1:00 PM" is 28. */
const SHORT_ITEM_MAX = 32

/**
 * #1783 — the club hero's "where it meets" line: schedule · mode · place ·
 * website · "Contact on toastmasters.org". Presentational only; the
 * never-email/phone rule and the never-a-meeting-link rule (#1879) are
 * enforced upstream in `buildClubMeetingInfo` — render only its output.
 *
 * Renders nothing for `null` (no FAC enrichment for the viewed date).
 * Styled by `.club-meets*` in app-shell.css with `--rt-*` tokens.
 */
export function ClubWhereItMeets({ info }: { info: ClubMeetingInfo | null }) {
  if (!info) return null

  const external = { target: '_blank', rel: 'noopener noreferrer' } as const

  // #3397 — the hero is the club page's only schedule, so the holiday note
  // goes here too, in the map summary's order (season, then the note).
  const season = info.season ?? null
  const holidayNote = info.holidayNote ?? null
  const hasFacts = !!(
    info.schedule ||
    season ||
    holidayNote ||
    info.mode ||
    info.place
  )
  const hasLinks = !!(
    info.websiteUrl ||
    info.contactUrl ||
    info.scheduleNote ||
    info.placeNote
  )

  // #1843 — two lists: the facts (one ellipsized line on phones; the full
  // place is printed again under the mini-map) and the links (their own
  // 44px row on phones, so neither is truncated away).
  return (
    <div className="club-meets">
      {hasFacts && (
        <ul className="club-meets__facts" aria-label="Where the club meets">
          {/* #3409 — `--short` items never break inside on phones; the
              season and the place can be longer than a line, so they wrap.
              So can a schedule, as TI's day is free text. */}
          {info.schedule && (
            <li
              className={
                info.schedule.length <= SHORT_ITEM_MAX
                  ? 'club-meets__item club-meets__item--short'
                  : 'club-meets__item'
              }
            >
              <svg
                className="club-meets__ico"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                aria-hidden="true"
              >
                <circle cx="8" cy="8" r="6" />
                <path d="M8 4.5V8l2.5 1.5" />
              </svg>
              <span>{info.schedule}</span>
            </li>
          )}
          {season && (
            <li className="club-meets__item">
              <span>{season}</span>
            </li>
          )}
          {holidayNote && (
            <li className="club-meets__item club-meets__item--short">
              <span>{holidayNote}</span>
            </li>
          )}
          {info.mode && (
            <li
              className={
                info.mode.length <= SHORT_ITEM_MAX
                  ? 'club-meets__item club-meets__item--short'
                  : 'club-meets__item'
              }
            >
              <span>{info.mode}</span>
            </li>
          )}
          {info.place && (
            <li className="club-meets__item">
              <svg
                className="club-meets__ico"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                aria-hidden="true"
              >
                <path d="M8 14s4.5-4.2 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 9.8 8 14 8 14z" />
                <circle cx="8" cy="6.5" r="1.5" />
              </svg>
              <span>{info.place}</span>
            </li>
          )}
        </ul>
      )}
      {hasLinks && (
        <ul className="club-meets__links" aria-label="Club links">
          {info.websiteUrl && (
            <li className="club-meets__item club-meets__item--website">
              <a
                className="club-meets__link"
                href={info.websiteUrl}
                {...external}
                aria-label="Club website (opens in a new tab)"
              >
                Website <span aria-hidden="true">↗</span>
              </a>
            </li>
          )}
          {/* #2247 — TI's day/time arrived as "?" text: say so beside
              the link that has the real schedule. */}
          {info.scheduleNote && (
            <li className="club-meets__item">{info.scheduleNote}</li>
          )}
          {/* #2268 — likewise for address parts TI sent as "?" text. */}
          {info.placeNote && (
            <li className="club-meets__item">{info.placeNote}</li>
          )}
          {info.contactUrl && (
            <li className="club-meets__item">
              <a
                className="club-meets__link"
                href={info.contactUrl}
                {...external}
                aria-label="Contact on toastmasters.org (opens in a new tab)"
              >
                Contact on toastmasters.org <span aria-hidden="true">↗</span>
              </a>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
