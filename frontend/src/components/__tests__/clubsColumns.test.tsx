/**
 * Column-model contract for the TanStack-migrated club table (#835, epic #821
 * Sprint 1). `clubsColumns` is the `createColumnHelper<ProcessedClubTrend>()`
 * descriptor array that replaces the hand-rolled `COLUMN_CONFIGS.map` header +
 * hand-ordered `<td>` body in ClubsTable. This guards the migration's
 * load-bearing invariants — the things the ~3,500 lines of ClubsTable.*.test
 * assume but don't pin directly:
 *
 *   1. Column id order === the 13-col HANDOFF SortField order (cell order).
 *   2. Each column declares its responsive `meta.priority`
 *      (sticky / desktop / core), the basis for the sticky key column and the
 *      tablet-tier column hiding (ADR-006 §3).
 *   3. Sorting is faithful to the pre-migration switch comparator: numeric,
 *      string (case-insensitive), the custom Tier order, undefined→end, and the
 *      stable name-asc tiebreak — verified through a real TanStack table.
 */

import { describe, it, expect } from 'vitest'
import React from 'react'
import { flexRender, useTable, type SortingState } from '@tanstack/react-table'
import { render, renderHook } from '@testing-library/react'
import { clubsColumns, clubColumnStickyClass } from '../clubsColumns'
import {
  clubsTableFeatures,
  type ClubsTableFeatures,
} from '../clubsTableFeatures'
import { processClubs } from '../../utils/columnFilterUtils'
import type { ProcessedClubTrend } from '../filters/types'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'

const EXPECTED_ID_ORDER = [
  'name',
  'division',
  'area',
  'status',
  'membership',
  'netChange',
  'membersNeeded',
  'newMembers',
  'octoberRenewals',
  'aprilRenewals',
  'dcpGoals',
  'distinguished',
  // Officers trained per round (#3449), beside the DCP columns they feed.
  'trainedR1',
  'trainedR2',
  'clubStatus',
  // Coach (#1954): coach status joined from the daily Coaches report.
  'coach',
  'yearsChartered',
]

const createMockClub = (overrides: Partial<ClubTrend> = {}): ClubTrend => ({
  clubId: 'club-1',
  clubName: 'Test Club',
  divisionId: 'div-1',
  divisionName: 'A',
  areaId: 'area-1',
  areaName: '1',
  distinguishedLevel: 'NotDistinguished',
  currentStatus: 'thriving',
  riskFactors: [],
  membershipTrend: [{ date: '2026-03-01T00:00:00.000Z', count: 20 }],
  dcpGoalsTrend: [{ date: '2026-03-01T00:00:00.000Z', goalsAchieved: 5 }],
  ...overrides,
})

/** Build a sorted row model the way ClubsTable will: name-asc input + a single
 *  sort entry, returning the ordered clubIds. */
function sortedIds(clubs: ClubTrend[], sorting: SortingState): string[] {
  const data = processClubs(clubs).sort((a, b) =>
    a.clubName.toLowerCase().localeCompare(b.clubName.toLowerCase())
  )
  const { result } = renderHook(() =>
    // v9 (#1530): `useReactTable` -> `useTable`, and the row models moved into
    // the shared feature set. Same table, same sort — see clubsTableFeatures.ts.
    useTable<ClubsTableFeatures, ProcessedClubTrend>({
      features: clubsTableFeatures,
      data,
      columns: clubsColumns,
      state: { sorting },
      onSortingChange: () => {},
    })
  )
  return result.current.getRowModel().rows.map(r => r.original.clubId)
}

describe('clubsColumns — TanStack column model (#835)', () => {
  it('exposes the 17 columns in the HANDOFF SortField order', () => {
    expect(clubsColumns.map(c => c.id)).toEqual(EXPECTED_ID_ORDER)
  })

  it('pins only the Club column (sticky); which columns show is clubsColumnMeta (#2676)', () => {
    const sticky = clubsColumns
      .map(c => c.id as string)
      .filter(id => clubColumnStickyClass(id) !== '')
    expect(sticky).toEqual(['name'])
    expect(clubColumnStickyClass('name')).toBe('clubs-table__sticky-col')
  })

  it('sorts by name ascending by default', () => {
    const ids = sortedIds(
      [
        createMockClub({ clubId: 'z', clubName: 'Zeta' }),
        createMockClub({ clubId: 'a', clubName: 'Alpha' }),
        createMockClub({ clubId: 'b', clubName: 'Beta' }),
      ],
      [{ id: 'name', desc: false }]
    )
    expect(ids).toEqual(['a', 'b', 'z'])
  })

  it('sorts the Tier column by the custom Distinguished order', () => {
    const ids = sortedIds(
      [
        createMockClub({
          clubId: 'none',
          distinguishedLevel: 'NotDistinguished',
        }),
        createMockClub({ clubId: 'smedley', distinguishedLevel: 'Smedley' }),
        createMockClub({ clubId: 'dist', distinguishedLevel: 'Distinguished' }),
        createMockClub({ clubId: 'select', distinguishedLevel: 'Select' }),
        createMockClub({ clubId: 'pres', distinguishedLevel: 'President' }),
      ],
      [{ id: 'distinguished', desc: false }]
    )
    // Ascending by the precomputed `distinguishedOrder` (the field the
    // pre-migration switch sorted on): None(0) < Distinguished(1) < Select(2)
    // < President(3) < Smedley(4). This is the SHIPPED order — distinct from
    // the unused `COLUMN_CONFIGS.sortCustom` map.
    expect(ids).toEqual(['none', 'dist', 'select', 'pres', 'smedley'])
  })

  it('sorts Coach active, then completed, then none (#1954)', () => {
    const clubs = [
      createMockClub({ clubId: 'none', clubName: 'A' }),
      createMockClub({
        clubId: 'done',
        clubName: 'B',
        coach: { status: 'completed', since: '2025-12-09' },
      }),
      createMockClub({
        clubId: 'live',
        clubName: 'C',
        coach: { status: 'active', since: '2026-07-25' },
      }),
    ]
    expect(sortedIds(clubs, [{ id: 'coach', desc: false }])).toEqual([
      'live',
      'done',
      'none',
    ])
  })

  it('sorts undefined renewals to the end regardless of direction', () => {
    const clubs = [
      createMockClub({ clubId: 'has5', clubName: 'A', octoberRenewals: 5 }),
      createMockClub({
        clubId: 'undef',
        clubName: 'B',
        octoberRenewals: undefined,
      }),
      createMockClub({ clubId: 'has9', clubName: 'C', octoberRenewals: 9 }),
    ]
    expect(
      sortedIds(clubs, [{ id: 'octoberRenewals', desc: false }]).at(-1)
    ).toBe('undef')
    expect(
      sortedIds(clubs, [{ id: 'octoberRenewals', desc: true }]).at(-1)
    ).toBe('undef')
  })

  it.each(['trainedR1', 'trainedR2'])(
    'sorts %s by officers trained, with clubs that have no figure last (#3449)',
    id => {
      const clubs = [
        createMockClub({
          clubId: 'five',
          clubName: 'A',
          officersTrained: { round1: 5, round2: 5 },
        }),
        createMockClub({ clubId: 'none', clubName: 'B' }),
        createMockClub({
          clubId: 'two',
          clubName: 'C',
          officersTrained: { round1: 2, round2: 2 },
        }),
      ]
      expect(sortedIds(clubs, [{ id, desc: false }])).toEqual([
        'two',
        'five',
        'none',
      ])
      expect(sortedIds(clubs, [{ id, desc: true }])).toEqual([
        'five',
        'two',
        'none',
      ])
    }
  )

  it('shows each round’s count, or a dash when the club has no figure (#3449)', () => {
    const { result } = renderHook(() =>
      useTable<ClubsTableFeatures, ProcessedClubTrend>({
        features: clubsTableFeatures,
        data: processClubs([
          createMockClub({
            clubId: 'x',
            clubName: 'A',
            officersTrained: { round1: 5, round2: 0 },
          }),
          createMockClub({ clubId: 'y', clubName: 'B' }),
        ]),
        columns: clubsColumns,
        state: { sorting: [] },
        onSortingChange: () => {},
      })
    )
    const text = (rowIndex: number, id: string): string => {
      const cell = result.current
        .getRowModel()
        .rows[rowIndex]!.getAllCells()
        .find(c => c.column.id === id)!
      const { container } = render(
        <>{flexRender(cell.column.columnDef.cell, cell.getContext())}</>
      )
      return container.textContent ?? ''
    }
    expect(text(0, 'trainedR1')).toBe('5')
    expect(text(0, 'trainedR2')).toBe('0')
    expect(text(1, 'trainedR1')).toBe('—')
    expect(text(1, 'trainedR2')).toBe('—')
  })

  it.each([
    [
      'trainedR1',
      'Trained R1',
      'Officers trained in Round 1 (Jun–Aug), out of 7',
    ],
    [
      'trainedR2',
      'Trained R2',
      'Officers trained in Round 2 (Nov–Feb), out of 7',
    ],
  ])(
    '%s header reads "%s" and says what it counts (#3449)',
    (id, short, full) => {
      const column = clubsColumns.find(c => c.id === id)!
      const header = column.header
      // Rendered inside a button, as the sortable header renders it.
      const { container, getByRole } = render(
        <button type="button">
          {typeof header === 'function'
            ? (header as () => React.ReactNode)()
            : header}
        </button>
      )
      expect(container.querySelector(`[title="${full}"]`)).not.toBeNull()
      // WCAG 2.5.3 Label in Name: the name starts with the visible words, so
      // a voice user saying "Trained R1" reaches the button.
      expect(getByRole('button')).toHaveAccessibleName(
        `${short}: ${full.charAt(0).toLowerCase()}${full.slice(1)}`
      )
    }
  )

  it('breaks ties with a stable name-ascending order even under desc primary', () => {
    // All same membership → ties fall back to the name-asc input order.
    const clubs = [
      createMockClub({
        clubId: 'c',
        clubName: 'Cair',
        membershipTrend: [{ date: '2026-03-01T00:00:00.000Z', count: 10 }],
      }),
      createMockClub({
        clubId: 'a',
        clubName: 'Aar',
        membershipTrend: [{ date: '2026-03-01T00:00:00.000Z', count: 10 }],
      }),
      createMockClub({
        clubId: 'b',
        clubName: 'Bar',
        membershipTrend: [{ date: '2026-03-01T00:00:00.000Z', count: 10 }],
      }),
    ]
    expect(sortedIds(clubs, [{ id: 'membership', desc: true }])).toEqual([
      'a',
      'b',
      'c',
    ])
  })
})
