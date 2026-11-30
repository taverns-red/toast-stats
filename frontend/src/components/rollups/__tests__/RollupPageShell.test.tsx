/**
 * RollupPageShell: the h1 names the page (#2756), while `title` stays the
 * region scope that the context bar and the section nav use.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { RollupPageShell } from '../RollupPageShell'
import type { ProgramYearControls } from '../../../hooks/useProgramYearControls'
import { getProgramYear } from '../../../utils/programYear'
import { snap } from '../../../test-utils/snapshotDate'

vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))

afterEach(cleanup)

const renderShell = (heading?: string) =>
  render(
    <MemoryRouter initialEntries={['/region/05/education']}>
      <RollupPageShell
        title="Region 05"
        {...(heading ? { heading } : {})}
        eyebrow="Toastmasters Region 05 · Education"
        lede="Education awards across the region."
        trail={[{ label: 'Regions', to: '/regions' }]}
        subnavBase="/region/05"
      >
        <p>body</p>
      </RollupPageShell>
    </MemoryRouter>
  )

describe('RollupPageShell', () => {
  it('puts the heading in the h1 and keeps the title for the section nav', () => {
    renderShell('Region 05 education')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Region 05 education' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('navigation', { name: 'Region 05 sections' })
    ).toBeInTheDocument()
  })

  it('falls back to the title when no heading is given', () => {
    renderShell()
    expect(
      screen.getByRole('heading', { level: 1, name: 'Region 05' })
    ).toBeInTheDocument()
  })
})

// #3299 — with no date picked, the date control names the date on screen,
// worded like the district chip (#3288), not "Latest in PY".
describe('RollupPageShell date control (#3299)', () => {
  const py2526 = getProgramYear(2025)
  const py2627 = getProgramYear(2026)

  const controlsFor = (
    over: Partial<ProgramYearControls> = {}
  ): ProgramYearControls => ({
    selectedProgramYear: py2627,
    setSelectedProgramYear: vi.fn(),
    selectedDate: undefined,
    setSelectedDate: vi.fn(),
    availableProgramYears: [py2627, py2526],
    cachedDates: [snap('2026-11-20'), snap('2026-11-26')],
    effectiveDate: snap('2026-11-26'),
    isLatestSnapshot: true,
    isDatesPending: false,
    ...over,
  })

  const renderWith = (controls: ProgramYearControls) =>
    render(
      <MemoryRouter initialEntries={['/region/05/education']}>
        <RollupPageShell
          title="Region 05"
          heading="Region 05 education"
          eyebrow="Toastmasters Region 05 · Education"
          lede="Education awards across the region."
          trail={[{ label: 'Regions', to: '/regions' }]}
          subnavBase="/region/05"
          controls={controls}
        >
          <p>body</p>
        </RollupPageShell>
      </MemoryRouter>
    )

  it('names the latest date in the chip and the phone sheet', async () => {
    renderWith(controlsFor())
    expect(screen.getByTestId('date-chip')).toHaveTextContent(
      'Nov 26, 2026 · latest'
    )
    expect(screen.queryByText('Latest in PY')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheetDate = screen.getByTestId('context-sheet-date')
    expect(
      within(sheetDate).getByRole('option', { name: 'Nov 26, 2026 · latest' })
    ).toHaveValue('')
  })

  it('names an ended year by its year end', async () => {
    renderWith(
      controlsFor({
        selectedProgramYear: py2526,
        cachedDates: [snap('2026-06-30')],
        effectiveDate: snap('2026-06-30'),
        isLatestSnapshot: false,
      })
    )
    expect(screen.getByTestId('date-chip')).toHaveTextContent(
      'Jun 30, 2026 · year end'
    )
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheetDate = screen.getByTestId('context-sheet-date')
    expect(
      within(sheetDate).getByRole('option', {
        name: 'Jun 30, 2026 · year end',
      })
    ).toHaveValue('')
  })
})
