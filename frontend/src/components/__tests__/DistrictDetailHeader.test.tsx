import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { DistrictDetailHeader } from '../DistrictDetailHeader'
import { DISTRICT_SECTIONS } from '../../config/districtSections'
import { getProgramYear } from '../../utils/programYear'
import { useLatestAsOfDate } from '../../hooks/useLatestAsOfDate'
import { useDistrictRevision } from '../../hooks/useDistrictRevision'
import { snap } from '../../test-utils/snapshotDate'
import type { SnapshotDate } from '../../types/snapshotDate'
import { USER_PICK } from '../../hooks/useUrlProgramYear'

// Mock the global freshness source so the presentational header stays testable
// without a QueryClientProvider. Default: no reconciliation.
vi.mock('../../hooks/useLatestAsOfDate', () => ({
  useLatestAsOfDate: vi.fn(() => ({
    asOfDate: undefined,
    latestSnapshotDate: undefined,
  })),
}))
const mockUseLatestAsOfDate = vi.mocked(useLatestAsOfDate)

// The "Revised <date>" note reads the month-end revision index (#2475); the
// header test has no QueryClientProvider, so it is mocked here.
vi.mock('../../hooks/useDistrictRevision', () => ({
  useDistrictRevision: vi.fn(() => null),
}))
const mockRevised = vi.mocked(useDistrictRevision)
const REVISION = {
  revisedOn: '2026-04-03',
  from: '2026-03-31@2026-04-02',
  to: '2026-03-31',
}

afterEach(() => cleanup())
beforeEach(() => {
  mockRevised.mockReturnValue(null)
  mockUseLatestAsOfDate.mockReturnValue({
    asOfDate: undefined,
    latestSnapshotDate: undefined,
  })
})

const py2526 = getProgramYear(2025)

/** Typed `undefined` for the optional branded date — an annotation, not a
 *  cast, so the SnapshotDate cast ban stays intact (#1323/#1368). A function,
 *  because a `const` of a union initialised to `undefined` gets narrowed to
 *  `undefined` and `renderHeader`'s `Partial<typeof baseProps>` would then
 *  reject a real date. */
const noDate = (): SnapshotDate | undefined => undefined
const latestOn = (date: string): string | undefined => snap(date)
const latestDate = (): string | undefined => latestOn('2026-04-26')

const baseProps = {
  districtId: '61',
  districtName: 'District 61',
  selectedProgramYear: py2526,
  setSelectedProgramYear: vi.fn(),
  availableProgramYears: [py2526],
  selectedDate: noDate(),
  effectiveDate: noDate(),
  onDateChange: vi.fn(),
  availableDates: [snap('2026-04-26')],
  latestSnapshotDate: latestDate(),
  freshnessPending: false,
}

const renderHeader = (overrides: Partial<typeof baseProps> = {}) =>
  render(
    <MemoryRouter>
      <DistrictDetailHeader {...baseProps} {...overrides} />
    </MemoryRouter>
  )

describe('DistrictDetailHeader DataControlsBar adoption (#531 #528)', () => {
  it('renders the unified DataControlsBar toolbar in the header actions', () => {
    renderHeader()
    expect(
      screen.getByRole('toolbar', { name: /data controls/i })
    ).toBeInTheDocument()
  })

  it('does not render the legacy global-date-selector <select>', () => {
    renderHeader()
    expect(screen.queryByLabelText(/view specific date/i)).toBeNull()
    expect(document.getElementById('global-date-selector')).toBeNull()
  })
})

describe('DistrictDetailHeader mobile sub-line collapse (#890)', () => {
  it('renders a compact PY suffix inside the title (shown on mobile via CSS)', () => {
    renderHeader()
    const suffix = screen.getByTestId('page-header-title-py')
    // Lives inside the H1 title so it collapses onto the title line on mobile.
    const title = screen.getByRole('heading', { level: 1 })
    expect(title).toContainElement(suffix)
    expect(title).toHaveTextContent('District 61')
    expect(suffix).toHaveTextContent(/·\s*PY\s*2025-26/)
  })

  it('keeps the full Program Year eyebrow in the DOM (shown on desktop)', () => {
    renderHeader()
    // Desktop sub-line unchanged — the eyebrow still carries the full label;
    // CSS hides it <768px. Both surfaces render so neither width loses the PY.
    expect(screen.getByText(/Program Year 2025–2026/)).toBeInTheDocument()
  })
})

describe('DistrictDetailHeader revised note (#2475)', () => {
  // Only a month end can be revised, so these views sit on one.
  const monthEnd = { latestSnapshotDate: latestOn('2026-03-31') }

  it("links to the month end's revision diff when the district has a revision", () => {
    mockRevised.mockReturnValue(REVISION)
    renderHeader(monthEnd)
    expect(screen.getByRole('link', { name: /revised/i })).toHaveAttribute(
      'href',
      '/district/61/changes?from=2026-03-31%402026-04-02&to=2026-03-31'
    )
  })

  it('shows no link when the district has no revision', () => {
    renderHeader(monthEnd)
    expect(screen.queryByRole('link', { name: /revised/i })).toBeNull()
  })

  it('reserves no line on a view that is not a month end', () => {
    mockRevised.mockReturnValue(REVISION)
    renderHeader()
    expect(screen.queryByTestId('district-revised-note')).toBeNull()
  })

  it('leaves the freshness pill untouched (fixed width, #2472)', () => {
    mockRevised.mockReturnValue(REVISION)
    renderHeader(monthEnd)
    const bar = screen.getByRole('toolbar', { name: /data controls/i })
    expect(within(bar).queryByText(/revised/i)).toBeNull()
  })

  // #3466: a line of its own under the lede pushed first content past the
  // phone budgets during every month-end close. The note now rides in the
  // header's action row, beside the freshness pill, which is hidden on phones.
  it('sits in the action row beside the freshness pill, not on a line under the lede', () => {
    mockRevised.mockReturnValue(REVISION)
    const { container } = renderHeader(monthEnd)
    const note = screen.getByTestId('district-revised-note')
    const actions = container.querySelector(
      '.district-detail-page-header__actions'
    )
    const intro = container.querySelector('.district-detail-page-header__intro')
    expect(actions).toContainElement(note)
    expect(intro).not.toContainElement(note)
  })

  // #3466: phones hide the action row, so the context sheet carries the link.
  it('the phone context sheet carries the link to What Changed', async () => {
    mockRevised.mockReturnValue(REVISION)
    renderHeader(monthEnd)
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheetNote = screen.getByTestId('context-sheet-revised-note')
    expect(within(sheetNote).getByRole('link')).toHaveAttribute(
      'href',
      '/district/61/changes?from=2026-03-31%402026-04-02&to=2026-03-31'
    )
  })
})

describe('DistrictDetailHeader action cluster consolidation (#676)', () => {
  it('moves Export + Share behind a single overflow menu, not inline buttons', () => {
    renderHeader()
    // Secondary actions are collapsed — no standalone Export/Share buttons.
    expect(screen.queryByRole('button', { name: /export/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^share$/i })).toBeNull()
    // A single overflow trigger replaces them.
    expect(
      screen.getByRole('button', { name: /more actions/i })
    ).toBeInTheDocument()
  })

  it('reveals Export CSV + Copy link when the overflow menu opens', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(screen.getByRole('button', { name: /more actions/i }))
    expect(
      screen.getByRole('menuitem', { name: /export csv/i })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('menuitem', { name: /copy link/i })
    ).toBeInTheDocument()
  })

  it('keeps the PY and snapshot-date controls inline (no regression)', () => {
    renderHeader()
    expect(
      screen.getByRole('toolbar', { name: /data controls/i })
    ).toBeInTheDocument()
    expect(screen.getByTestId('py-chip')).toBeInTheDocument()
    expect(screen.getByTestId('date-chip')).toBeInTheDocument()
  })
})

describe('DistrictDetailHeader freshness parity (#1310)', () => {
  it('shows the month-end reconciliation pill when the global as-of date has advanced past the district month-end', () => {
    mockUseLatestAsOfDate.mockReturnValue({
      asOfDate: '2026-07-02',
      latestSnapshotDate: snap('2026-06-30'),
    })
    // Viewing the district's latest snapshot (no explicit date), and that latest
    // === the global pinned month-end → reconciliation is live.
    renderHeader({
      selectedDate: undefined,
      latestSnapshotDate: snap('2026-06-30'),
    })
    const pill = screen.getByTestId('freshness-pill')
    // #2472: the visible label is "Reconciling · <as-of date>".
    expect(pill).toHaveTextContent(/Reconciling · Jul 2, 2026/)
    // #3280: the meaning opens from the pill's tooltip.
    fireEvent.focus(within(pill).getByRole('button'))
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      /month-end reconciliation/i
    )
    expect(pill.getAttribute('data-reconciling')).toBe('true')
  })

  it('does NOT flag reconciliation for a district whose latest snapshot lags the global scrape', () => {
    mockUseLatestAsOfDate.mockReturnValue({
      asOfDate: '2026-07-02',
      latestSnapshotDate: snap('2026-06-30'),
    })
    // District's newest is May 31 — it lags behind the global June month-end, so
    // the July as-of date must not paint a spurious "May reconciliation".
    renderHeader({
      selectedDate: undefined,
      latestSnapshotDate: snap('2026-05-31'),
    })
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).not.toHaveTextContent(/month-end reconciliation/i)
    expect(pill.getAttribute('data-reconciling')).toBeNull()
    expect(pill).toHaveTextContent(/Data fresh · May 31, 2026/)
  })

  it('does NOT flag reconciliation when viewing a finalized historical date', () => {
    mockUseLatestAsOfDate.mockReturnValue({
      asOfDate: '2026-07-02',
      latestSnapshotDate: snap('2026-06-30'),
    })
    // A specific past date is selected (not the latest) → isLatest false. The
    // pill reflects the VIEWED date, matching DistrictsPage.
    renderHeader({
      selectedDate: snap('2026-05-31'),
      latestSnapshotDate: snap('2026-06-30'),
    })
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).not.toHaveTextContent(/month-end reconciliation/i)
    expect(pill.getAttribute('data-reconciling')).toBeNull()
    // #2635: a finalized past date is not the newest snapshot, so the pill
    // reads "Data as of", never "Data fresh".
    expect(pill).toHaveTextContent(/Data as of · May 31, 2026/)
    expect(pill).not.toHaveTextContent(/Data fresh/)
  })

  // #2635 — the pages hand the header the date on screen as `effectiveDate`
  // while `selectedDate` stays undefined at the PY's latest. #3288: the chip
  // names that date ("Apr 26, 2026 · latest"), not "Latest in PY".
  it('the PY latest (no explicit date) on the newest snapshot reads "Data fresh" and names the date', () => {
    renderHeader({
      selectedDate: undefined,
      effectiveDate: snap('2026-04-26'),
      latestSnapshotDate: snap('2026-04-26'),
    })
    expect(screen.getByTestId('freshness-pill')).toHaveTextContent(
      /Data fresh · Apr 26, 2026/
    )
    expect(screen.getByTestId('date-chip')).toHaveTextContent(
      'Apr 26, 2026 · latest'
    )
    expect(screen.queryByText('Latest in PY')).not.toBeInTheDocument()
  })

  // #3288 — an ended year's last date is its year end, not "latest", which
  // would read as current data. The year has ended when its last date is not
  // the district's newest snapshot.
  it('an ended PY names its year end in the chip and the phone sheet', async () => {
    const py2425 = getProgramYear(2024)
    renderHeader({
      selectedProgramYear: py2425,
      availableProgramYears: [py2526, py2425],
      selectedDate: undefined,
      effectiveDate: snap('2025-06-30'),
      availableDates: [snap('2025-06-30')],
      latestSnapshotDate: snap('2026-04-26'),
    })
    expect(screen.getByTestId('date-chip')).toHaveTextContent(
      'Jun 30, 2025 · year end'
    )
    expect(screen.queryByText(/Jun 30, 2025 · latest/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheetDate = screen.getByTestId('context-sheet-date')
    expect(
      within(sheetDate).getByRole('option', {
        name: 'Jun 30, 2025 · year end',
      })
    ).toHaveValue('')
  })

  // #3288 — with a date picked, the "latest" choice must not name the picked
  // date: the header only knows the date on screen, not the year's newest.
  it('a picked date does not relabel the "latest" choice with itself', async () => {
    renderHeader({
      selectedDate: snap('2026-03-15'),
      effectiveDate: snap('2026-03-15'),
      availableDates: [snap('2026-04-26'), snap('2026-03-15')],
      latestSnapshotDate: snap('2026-04-26'),
    })
    const select = screen.getByTestId('date-chip-select')
    const latestChoice = within(select)
      .getAllByRole('option')
      .find(o => o.getAttribute('value') === '')
    expect(latestChoice).toHaveTextContent('Latest in PY')
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheetChoice = within(screen.getByTestId('context-sheet-date'))
      .getAllByRole('option')
      .find(o => o.getAttribute('value') === '')
    expect(sheetChoice).toHaveTextContent('Latest in PY')
  })

  // #3288 — before the date resolves the chip holds the dated face's width,
  // so the date lands without shifting the toolbar.
  it('reserves the dated chip width while the date is still resolving', () => {
    renderHeader({ selectedDate: undefined, effectiveDate: undefined })
    const chip = screen.getByTestId('date-chip')
    expect(chip).toHaveTextContent('Latest')
    expect(
      chip.querySelector('[data-testid="date-chip-sizer"]')
    ).toBeInTheDocument()
  })

  it('a prior PY latest (no explicit date) reads "Data as of", not "Data fresh"', () => {
    renderHeader({
      selectedDate: undefined,
      effectiveDate: snap('2026-03-15'),
      latestSnapshotDate: snap('2026-04-26'),
    })
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).toHaveTextContent(/Data as of · Mar 15, 2026/)
    expect(pill).not.toHaveTextContent(/Data fresh/)
  })

  // #3381 — the phone sheet's freshness line follows the pill's rule: a date
  // that is not the newest snapshot reads "Data as of", never "Data fresh".
  it('the phone sheet says "Data as of", not "Data fresh", on a picked past date', async () => {
    renderHeader({
      selectedDate: snap('2026-03-15'),
      effectiveDate: snap('2026-03-15'),
      availableDates: [snap('2026-04-26'), snap('2026-03-15')],
      latestSnapshotDate: snap('2026-04-26'),
    })
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const line = screen.getByTestId('context-sheet-freshness')
    expect(line).toHaveTextContent('Data as of · Mar 15, 2026')
    expect(line).not.toHaveTextContent(/Data fresh/)
  })

  it('the phone sheet says "Data as of" on an ended PY', async () => {
    const py2425 = getProgramYear(2024)
    renderHeader({
      selectedProgramYear: py2425,
      availableProgramYears: [py2526, py2425],
      selectedDate: undefined,
      effectiveDate: snap('2025-06-30'),
      availableDates: [snap('2025-06-30')],
      latestSnapshotDate: snap('2026-04-26'),
    })
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const line = screen.getByTestId('context-sheet-freshness')
    expect(line).toHaveTextContent('Data as of · Jun 30, 2025')
    expect(line).not.toHaveTextContent(/Data fresh/)
  })

  it('the phone sheet still says "Data fresh" on the newest snapshot', async () => {
    renderHeader({
      selectedDate: undefined,
      effectiveDate: snap('2026-04-26'),
      latestSnapshotDate: snap('2026-04-26'),
    })
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    expect(screen.getByTestId('context-sheet-freshness')).toHaveTextContent(
      'Data fresh · Apr 26, 2026'
    )
  })

  // #1647 — at 412px the toolbar laid out on one row while the date index
  // loaded, then wrapped to three once the freshness pill arrived (+104px),
  // shifting everything below. The page says when the date is still pending,
  // and the header reserves the pill's slot (the #922 placeholder).
  it('reserves the freshness pill slot while the snapshot date is pending', () => {
    renderHeader({ latestSnapshotDate: undefined, freshnessPending: true })
    expect(screen.getByTestId('freshness-pill-skeleton')).toBeInTheDocument()
  })

  it('does not reserve a pill slot once the date has resolved', () => {
    renderHeader({ freshnessPending: false })
    expect(
      screen.queryByTestId('freshness-pill-skeleton')
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('freshness-pill')).toBeInTheDocument()
  })
})

describe('DistrictDetailHeader phone context bar (#1831)', () => {
  const renderAt = (path: string, overrides: Partial<typeof baseProps> = {}) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <DistrictDetailHeader {...baseProps} {...overrides} />
      </MemoryRouter>
    )

  it('backs up to Districts from the district hub', () => {
    renderAt('/district/61')
    const bar = screen.getByTestId('context-bar')
    expect(
      within(bar).getByRole('link', { name: 'Back to Districts' })
    ).toHaveAttribute('href', '/')
  })

  it('backs up ONE level — to the district hub — from a section route', () => {
    renderAt('/district/61/clubs')
    const bar = screen.getByTestId('context-bar')
    expect(
      within(bar).getByRole('link', { name: 'Back to District 61' })
    ).toHaveAttribute('href', '/district/61')
  })

  it('shows the selected PY and the viewed date in the chip (R3 props)', () => {
    renderAt('/district/61', {
      selectedDate: snap('2026-04-12'),
      availableDates: [snap('2026-04-12'), snap('2026-04-26')],
    })
    expect(screen.getByTestId('context-bar-chip')).toHaveTextContent(
      'PY 25–26 · Apr 12'
    )
  })

  it('falls back to the latest snapshot date when no date is selected', () => {
    renderAt('/district/61')
    expect(screen.getByTestId('context-bar-chip')).toHaveTextContent(
      'PY 25–26 · Apr 26'
    )
  })

  it('keeps the H1 in the DOM for a11y/SEO', () => {
    renderAt('/district/61/clubs')
    expect(
      screen.getByRole('heading', { level: 1, name: /District 61/ })
    ).toBeInTheDocument()
  })

  it('sheet: PY/date drive the same setters, plus actions, About and the full trail', async () => {
    const setPy = vi.fn()
    const onDate = vi.fn()
    const py2425 = getProgramYear(2024)
    renderAt('/district/61/clubs', {
      setSelectedProgramYear: setPy,
      onDateChange: onDate,
      availableProgramYears: [py2526, py2425],
    })
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheet = screen.getByRole('dialog', { name: 'District 61' })

    await userEvent.selectOptions(
      within(sheet).getByLabelText('Program year'),
      '2024'
    )
    expect(setPy).toHaveBeenCalledWith(py2425, USER_PICK)
    await userEvent.selectOptions(
      within(sheet).getByLabelText('Snapshot date'),
      '2026-04-26'
    )
    expect(onDate).toHaveBeenCalledWith('2026-04-26', USER_PICK)

    expect(
      within(sheet).getByRole('button', { name: 'Export CSV' })
    ).toBeInTheDocument()
    expect(
      within(sheet).getByRole('button', { name: 'Copy link' })
    ).toBeInTheDocument()
    // The About line is the Clubs section's own description (#2161), not the
    // hub's.
    const clubs = DISTRICT_SECTIONS.find(sec => sec.segment === 'clubs')!
    expect(within(sheet).getByText(clubs.about)).toBeInTheDocument()
    expect(within(sheet).queryByText(/Membership, payments/)).toBeNull()

    const trail = within(sheet).getByRole('navigation', { name: 'Breadcrumb' })
    expect(
      within(trail)
        .getAllByRole('listitem')
        .map(li => li.textContent)
    ).toEqual(['Districts', 'District 61', 'Clubs'])
  })
})

/* #2161 — the subtitle used to be one hard-coded hub description shown on
   every subpage. Each section now carries its own `about` in
   DISTRICT_SECTIONS, and the header shows the current one. */
describe('DistrictDetailHeader per-section lede (#2161)', () => {
  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <DistrictDetailHeader {...baseProps} />
      </MemoryRouter>
    )

  it('gives every section a non-empty description of its own', () => {
    for (const sec of DISTRICT_SECTIONS) {
      expect(sec.about.trim(), sec.label).not.toBe('')
    }
    const abouts = DISTRICT_SECTIONS.map(sec => sec.about)
    expect(new Set(abouts).size).toBe(abouts.length)
  })

  it('keeps the hub description on the Overview', () => {
    renderAt('/district/61')
    expect(screen.getByTestId('district-detail-lede')).toHaveTextContent(
      DISTRICT_SECTIONS.find(sec => sec.segment === '')!.about
    )
  })

  it.each(
    DISTRICT_SECTIONS.filter(sec => sec.segment !== '').map(sec => [
      sec.label,
      sec,
    ])
  )('shows the %s description on that section', (_label, sec) => {
    cleanup()
    renderAt(`/district/61/${sec.segment}`)
    expect(screen.getByTestId('district-detail-lede')).toHaveTextContent(
      sec.about
    )
  })

  it('shows no lede on a route that is not a section, rather than a wrong one', () => {
    renderAt('/district/61/growth/survival')
    expect(screen.queryByTestId('district-detail-lede')).toBeNull()
    expect(screen.queryByText(/Membership, payments/)).toBeNull()
  })
})

/* #3277: the h1 names the tab, so a screen-reader user hears a different
   heading on each one. The hub is the district itself. */
describe('DistrictDetailHeader h1 names the tab (#3277)', () => {
  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <DistrictDetailHeader {...baseProps} />
      </MemoryRouter>
    )

  it.each([
    ['/district/61', 'District 61'],
    ['/district/61/clubs', 'District 61 clubs'],
    ['/district/61/divisions', 'District 61 divisions'],
    ['/district/61/grid', 'District 61 club grid'],
    ['/district/61/map', 'District 61 club map'],
    ['/district/61/growth', 'District 61 club growth'],
    ['/district/61/education', 'District 61 education'],
    ['/district/61/meetings', 'District 61 meeting times'],
    ['/district/61/training', 'District 61 officer training'],
    ['/district/61/trends', 'District 61 trends'],
    ['/district/61/rankings', 'District 61 rankings'],
    ['/district/61/action-list', 'District 61 action list'],
  ])('%s: the h1 reads "%s"', (path, name) => {
    renderAt(path)
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(name)
  })

  it('keeps the district name on a route that is not a tab', () => {
    renderAt('/district/61/growth/survival')
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(
      'District 61'
    )
  })
})

describe('DistrictDetailHeader link to the section video (#2658)', () => {
  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <DistrictDetailHeader {...baseProps} />
      </MemoryRouter>
    )

  it.each([
    ['the hub', '/district/61', '/videos#video-v1'],
    ['Clubs', '/district/61/clubs', '/videos#video-v3'],
    ['Action List', '/district/61/action-list', '/videos#video-v2'],
    ['Grid', '/district/61/grid', '/videos#video-v6'],
    ['Rankings', '/district/61/rankings', '/videos#video-v9'],
  ])('links %s to its video card', (_name, path, href) => {
    renderAt(path)
    expect(
      screen.getByRole('link', { name: 'Watch how (30s)' })
    ).toHaveAttribute('href', href)
  })

  it('adds no link where no video demonstrates the page', () => {
    renderAt('/district/61/training')
    expect(screen.queryByRole('link', { name: /watch how/i })).toBeNull()
  })
})

describe('DistrictDetailHeader link to the videos page (#3167)', () => {
  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <DistrictDetailHeader {...baseProps} />
      </MemoryRouter>
    )

  it.each([
    ['the hub', '/district/61'],
    ['a page with a video', '/district/61/clubs'],
    ['a page with no video', '/district/61/training'],
  ])('links the videos page from the header on %s', (_name, path) => {
    renderAt(path)
    expect(
      screen.getByRole('link', { name: 'All how-to videos' })
    ).toHaveAttribute('href', '/videos')
  })

  it('links the videos page from the About this page sheet on a phone', async () => {
    renderAt('/district/61/training')
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheet = screen.getByRole('dialog')
    expect(
      within(sheet).getByRole('link', { name: 'All how-to videos' })
    ).toHaveAttribute('href', '/videos')
  })
})
