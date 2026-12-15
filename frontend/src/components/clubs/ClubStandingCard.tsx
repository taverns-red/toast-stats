import React from 'react'
import { Link } from 'react-router-dom'
import type { GlobalClubRaceDistribution } from '@taverns-red/shared-contracts'
import {
  formatGroupRank,
  formatSpreadStanding,
  NOT_AVAILABLE,
  spreadStanding,
  STANDING_MEASURES,
  type GroupRanks,
  type LocalStanding,
  type StandingMeasure,
} from '../../utils/clubStanding'
import { signedDelta } from '../../utils/displayFormat'

/* #3448 — "Where this club stands": the club against its Area, Division,
   District and the world on membership kept, net growth, Level awards and
   members (#3587).
   A real table (scope × measure), so a screen reader names both with every
   figure and nothing relies on colour. Below 430px five columns are too
   narrow, so CSS shows one stacked table per measure instead (review of
   #3514); display: none keeps the hidden layout out of the accessibility
   tree. The worldwide rows hold their height in every state (loading,
   missing, ready), so the late read never moves the page. */

export interface ClubStandingCardProps {
  standing: LocalStanding
  districtLabel: string
  /** The worldwide file's distribution; null while loading or when absent. */
  distribution: GlobalClubRaceDistribution | null
  worldStatus: 'loading' | 'unavailable' | 'ready'
}

const MEASURE_LABELS: Record<StandingMeasure, string> = {
  membershipKept: 'Membership kept',
  netGrowth: 'Net growth',
  levelAwards: 'Level awards',
  members: 'Members',
}

/** The worldwide spread for each measure; `distribution` keys differ.
 *  null: the world file has no spread for it yet, so its cell reads "Not
 *  available" (ClubStandingCard.test.tsx). */
const SPREAD_KEYS = {
  membershipKept: 'membershipKeptPercent',
  netGrowth: 'netGrowth',
  levelAwards: 'levelAwards',
  members: null,
} as const satisfies Record<
  StandingMeasure,
  keyof GlobalClubRaceDistribution | null
>

function spreadFor(
  distribution: GlobalClubRaceDistribution | null,
  measure: StandingMeasure
) {
  const key = SPREAD_KEYS[measure]
  return key === null ? undefined : distribution?.[key]
}

function clubValue(measure: StandingMeasure, value: number | null): string {
  if (value === null) return NOT_AVAILABLE
  if (measure === 'membershipKept') return `${value}%`
  if (measure === 'netGrowth') return signedDelta(value)
  return value.toLocaleString()
}

const GroupRow: React.FC<{ label: string; ranks: GroupRanks }> = ({
  label,
  ranks,
}) => (
  <tr>
    <th scope="row">{label}</th>
    {STANDING_MEASURES.map(measure => (
      <td key={measure}>{formatGroupRank(ranks[measure])}</td>
    ))}
  </tr>
)

/** One measure on its own, for the stacked layout on narrow phones. */
const MeasureStack: React.FC<{
  measure: StandingMeasure
  standing: LocalStanding
  districtLabel: string
  world: string
}> = ({ measure, standing, districtLabel, world }) => (
  <table className="club-standing__stack">
    <caption>{MEASURE_LABELS[measure]}</caption>
    <tbody>
      <tr className="club-standing__own">
        <th scope="row">This club</th>
        <td>{clubValue(measure, standing.club[measure])}</td>
      </tr>
      <tr>
        <th scope="row">{standing.areaLabel}</th>
        <td>{formatGroupRank(standing.area[measure])}</td>
      </tr>
      <tr>
        <th scope="row">{standing.divisionLabel}</th>
        <td>{formatGroupRank(standing.division[measure])}</td>
      </tr>
      <tr>
        <th scope="row">{districtLabel}</th>
        <td>{formatGroupRank(standing.district[measure])}</td>
      </tr>
      <tr className="club-standing__world">
        <th scope="row">Worldwide</th>
        <td>{world}</td>
      </tr>
    </tbody>
  </table>
)

export const ClubStandingCard: React.FC<ClubStandingCardProps> = ({
  standing,
  districtLabel,
  distribution,
  worldStatus,
}) => {
  // An older file has none of the spreads: one plain note for the row.
  const hasSpreads = STANDING_MEASURES.some(
    measure => !!spreadFor(distribution, measure)
  )
  const worldNote =
    worldStatus === 'loading'
      ? 'Loading…'
      : worldStatus === 'unavailable' || !hasSpreads
        ? 'Not available for this date'
        : null

  const worldFigure = (measure: StandingMeasure): string =>
    formatSpreadStanding(
      spreadStanding(spreadFor(distribution, measure), standing.club[measure])
    )

  return (
    <section
      className="club-panel club-standing"
      aria-labelledby="club-standing-title"
      data-testid="club-standing"
    >
      <div className="club-panel__head">
        <h2 id="club-standing-title">Where this club stands</h2>
      </div>
      <div className="club-panel__body">
        <div className="club-standing__wide">
          <table className="club-standing__table">
            {/* Fixed widths: the worldwide row's note and its three figures
                share the same columns, so its arrival cannot resize them. */}
            <colgroup>
              <col />
              {STANDING_MEASURES.map(measure => (
                <col key={measure} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Club or group</span>
                </th>
                {STANDING_MEASURES.map(measure => (
                  <th key={measure} scope="col">
                    {MEASURE_LABELS[measure]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="club-standing__own">
                <th scope="row">This club</th>
                {STANDING_MEASURES.map(measure => (
                  <td key={measure}>
                    {clubValue(measure, standing.club[measure])}
                  </td>
                ))}
              </tr>
              <GroupRow label={standing.areaLabel} ranks={standing.area} />
              <GroupRow
                label={standing.divisionLabel}
                ranks={standing.division}
              />
              <GroupRow label={districtLabel} ranks={standing.district} />
              <tr className="club-standing__world">
                <th scope="row">Worldwide</th>
                {worldNote !== null ? (
                  <td colSpan={STANDING_MEASURES.length}>{worldNote}</td>
                ) : (
                  STANDING_MEASURES.map(measure => (
                    <td key={measure}>{worldFigure(measure)}</td>
                  ))
                )}
              </tr>
            </tbody>
          </table>
        </div>
        <div className="club-standing__stacks">
          {STANDING_MEASURES.map(measure => (
            <MeasureStack
              key={measure}
              measure={measure}
              standing={standing}
              districtLabel={districtLabel}
              world={worldNote ?? worldFigure(measure)}
            />
          ))}
        </div>
        <p className="club-standing__note">
          Membership kept is active members as a share of the club’s July 1
          membership base. It is our measure, not a Toastmasters renewal rate.
          Level awards count this program year. Members is the number of active
          members the club had on this date. Clubs without a figure are left
          out, and tied clubs share a place.{' '}
          <Link to="/methodology#club-standing" className="club-standing__link">
            How we work these out
          </Link>
        </p>
      </div>
    </section>
  )
}

export default ClubStandingCard
