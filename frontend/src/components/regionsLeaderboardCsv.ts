/**
 * The /regions leaderboard as CSV rows: the columns the table shows at this
 * width, one row per region in the order the table shows. Numbers stay
 * numbers. Trend is a sparkline with no text value, so it is left out.
 * regionsLeaderboardCsv.test.ts covers every column.
 */

import { districtDisplayName } from '@taverns-red/shared-contracts'
import type { RegionRollup } from '../utils/aggregateRegions'
import { arrayToCSV, downloadCSV } from '../utils/csvExport'
import {
  distinguishedPercentOf,
  trainingReading,
  type TrainingMetric,
  type TrainingSource,
} from './regionsLeaderboardValues'

type Cell = string | number

export interface LeaderboardCsvContext {
  training: TrainingSource
  provisionalByRegion: ReadonlyMap<string, number> | undefined
}

/** A shown column: its id and the header text the table gives it. */
export interface LeaderboardCsvColumn {
  id: string
  header: string
}

/** The round and metric a training column id stands for; `r2` is the one
 *  narrow column of a round that has no figures yet (4+ is all it shows). */
const trainingColumn = (
  id: string
): { round: 1 | 2; metric: TrainingMetric } | null => {
  const m = /^r([12])(Dcp|AllSeven)?$/.exec(id)
  return m
    ? {
        round: Number(m[1]) as 1 | 2,
        metric: (m[2] as TrainingMetric | undefined) ?? 'Dcp',
      }
    : null
}

const trainingCell = (
  id: string,
  r: RegionRollup,
  ctx: LeaderboardCsvContext
): Cell => {
  const col = trainingColumn(id)!
  const reading = trainingReading(ctx.training, r.region, col.round, col.metric)
  switch (reading.kind) {
    case 'notStarted':
      return 'not started'
    case 'notAvailable':
      return 'not available'
    case 'figure':
      return reading.pct === null ? '' : Math.round(reading.pct)
    default:
      return ''
  }
}

const cellsFor = (
  { id }: LeaderboardCsvColumn,
  r: RegionRollup,
  ctx: LeaderboardCsvContext
): Cell[] => {
  switch (id) {
    case 'region':
      return [
        Number(r.region),
        `D${r.leadingDistrictId}`,
        districtDisplayName(r.leadingDistrictName),
      ]
    case 'districts':
      return [r.districtCount]
    case 'paidClubs':
      return [r.paidClubs]
    case 'payments':
      return [r.totalPayments]
    case 'distinguished':
      return [
        r.distinguishedClubs,
        ctx.provisionalByRegion?.get(r.region) ?? '',
        distinguishedPercentOf(r),
      ]
    case 'score':
      return [r.aggregateScore]
    default:
      return trainingColumn(id) ? [trainingCell(id, r, ctx)] : []
  }
}

/** The on-screen header keeps a non-breaking space in a date so it does not
 *  wrap; a file wants plain spaces (RegionsLeaderboard.export.test.tsx). */
const plain = (text: string): string => text.replace(/\u00a0/g, ' ')

const headersFor = ({ id, header: raw }: LeaderboardCsvColumn): string[] => {
  const header = plain(raw)
  return id === 'region'
    ? ['Region', 'Leading district', 'Leading district name']
    : id === 'distinguished'
      ? [
          header,
          'Distinguished Qualifying Today (Not Yet Confirmed)',
          'Distinguished %',
        ]
      : id === 'trend'
        ? []
        : [header]
}

export const regionsLeaderboardCsvRows = (
  columns: readonly LeaderboardCsvColumn[],
  rows: readonly RegionRollup[],
  ctx: LeaderboardCsvContext
): Cell[][] => [
  columns.flatMap(headersFor),
  ...rows.map(r => columns.flatMap(c => cellsFor(c, r, ctx))),
]

/** `region-rankings-2026-10-25.csv`; no date segment without one. */
export const regionsLeaderboardCsvFilename = (
  asOfDate: string | undefined
): string => {
  const dateLabel = (asOfDate ?? '').replace(/[^0-9a-z-]/gi, '')
  return `region-rankings${dateLabel ? `-${dateLabel}` : ''}.csv`
}

export const downloadRegionsLeaderboardCsv = (
  asOfDate: string | undefined,
  columns: readonly LeaderboardCsvColumn[],
  rows: readonly RegionRollup[],
  ctx: LeaderboardCsvContext
): void =>
  downloadCSV(
    arrayToCSV(regionsLeaderboardCsvRows(columns, rows, ctx)),
    regionsLeaderboardCsvFilename(asOfDate)
  )
