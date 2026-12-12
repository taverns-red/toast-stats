/**
 * The region district rankings as CSV rows: the columns the user has on, in
 * table order, one row per district in the order the table shows. Numbers
 * stay numbers so a spreadsheet can sort and total them. Trend is a sparkline
 * with no text value, so it is left out. regionRankingsCsv.test.ts covers
 * every column.
 */

import { districtDisplayName } from '@taverns-red/shared-contracts'
import { arrayToCSV, downloadCSV } from '../utils/csvExport'
import type { CountdownCell } from '../utils/distinguishedCountdown'
import { netClubGrowth } from './regionRankingsCells'
import {
  achievedTierOf,
  countdownOf,
  paymentsChange,
  TIER_LABEL,
} from './regionRankingsValues'
import {
  regionRankingsColumnMeta,
  type RegionRankingsColumnId,
} from './regionRankingsColumnMeta'
import type {
  RegionRankedDistrict,
  RegionRankingsTableMeta,
} from './regionRankingsTableFeatures'

type Cell = string | number

const countdownText = (cell: CountdownCell | null | undefined): Cell => {
  if (!cell) return ''
  if (cell.kind === 'count') return cell.value
  if (cell.kind === 'met') return 'Met'
  return cell.met ? 'Yes' : ''
}

/** The cells one column contributes (District contributes two). */
const cellsFor = (
  id: RegionRankingsColumnId,
  d: RegionRankedDistrict,
  meta: RegionRankingsTableMeta
): Cell[] => {
  const countdown = countdownOf(d, meta)
  switch (id) {
    case 'district':
      return [`D${d.districtId}`, districtDisplayName(d.districtName)]
    case 'rank':
      return [d.regionRank]
    case 'worldRank':
      return [d.overallRank]
    case 'score':
      return [d.aggregateScore]
    case 'paidBase':
      return [d.paidClubBase ?? 0]
    case 'paidClubs':
      return [d.paidClubs ?? 0]
    case 'paidDelta':
      return [netClubGrowth(d, meta)]
    case 'paymentsBase':
      return [d.paymentBase ?? 0]
    case 'payments':
      return [d.totalPayments ?? 0]
    case 'paymentsDelta':
      return [paymentsChange(d)]
    case 'distBase':
      return [0]
    case 'distinguished':
      return [d.distinguishedClubs ?? 0, d.distinguishedProvisional ?? '']
    case 'distDelta':
      return [d.distinguishedClubs ?? 0]
    case 'toPaid':
      return [countdownText(countdown?.paidClubsRemaining)]
    case 'toPayments':
      return [countdownText(countdown?.paymentsRemaining)]
    case 'toDist':
      return [countdownText(countdown?.distinguishedClubsRemaining)]
    case 'education':
      return [countdownText(countdown?.educationTraining)]
    case 'cgd':
      return [countdownText(countdown?.clubGrowth)]
    case 'tier': {
      const tier = achievedTierOf(d, meta)
      return [tier ? TIER_LABEL[tier] : '']
    }
    case 'trend':
      return []
  }
}

const headersFor = (id: RegionRankingsColumnId): string[] =>
  id === 'district'
    ? ['District', 'District name']
    : id === 'distinguished'
      ? [
          regionRankingsColumnMeta[id].label,
          'Distinguished Qualifying Today (Not Yet Confirmed)',
        ]
      : id === 'trend'
        ? []
        : [regionRankingsColumnMeta[id].label]

/** `region-01-district-rankings-2026-12-10.csv`; no date segment without one. */
export const regionRankingsCsvFilename = (
  region: string,
  asOfDate: string | undefined
): string => {
  const dateLabel = (asOfDate ?? '').replace(/[^0-9a-z-]/gi, '')
  return `region-${region}-district-rankings${dateLabel ? `-${dateLabel}` : ''}.csv`
}

/** Saves the rankings as the table and the phone sheet show them. */
export const downloadRegionRankingsCsv = (
  region: string,
  asOfDate: string | undefined,
  columnIds: readonly RegionRankingsColumnId[],
  rows: readonly RegionRankedDistrict[],
  meta: RegionRankingsTableMeta
): void =>
  downloadCSV(
    arrayToCSV(regionRankingsCsvRows(columnIds, rows, meta)),
    regionRankingsCsvFilename(region, asOfDate)
  )

export const regionRankingsCsvRows = (
  columnIds: readonly RegionRankingsColumnId[],
  rows: readonly RegionRankedDistrict[],
  meta: RegionRankingsTableMeta
): Cell[][] => [
  columnIds.flatMap(headersFor),
  ...rows.map(d => columnIds.flatMap(id => cellsFor(id, d, meta))),
]
