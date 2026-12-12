import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { DataControlsBar } from '../DataControlsBar'
import { getProgramYear } from '../../utils/programYear'
import { snap } from '../../test-utils/snapshotDate'
import { USER_PICK } from '../../hooks/useUrlProgramYear'

afterEach(() => cleanup())

const py2425 = getProgramYear(2024)
const py2526 = getProgramYear(2025)
const py2627 = getProgramYear(2026)
const availableProgramYears = [py2627, py2526, py2425]

const baseProps = {
  latestSnapshotDate: snap('2026-04-26'),
  availableProgramYears,
  selectedProgramYear: py2526,
  onProgramYearChange: vi.fn(),
  availableDates: [snap('2026-04-26'), snap('2026-03-15'), snap('2026-02-01')],
  selectedDate: undefined,
  onDateChange: vi.fn(),
}

describe('DataControlsBar (#529 #528)', () => {
  it('renders the freshness pill with a green dot and the latest snapshot date', () => {
    render(<DataControlsBar {...baseProps} />)
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).toHaveTextContent(/Data fresh/i)
    expect(pill).toHaveTextContent(/Apr 26, 2026/)
    // The dot is decorative — find via test id.
    expect(pill.querySelector('[data-testid="freshness-dot"]')).not.toBeNull()
  })

  it('shows the as-of date (not the pinned snapshot date) when provided (#1296)', () => {
    render(
      <DataControlsBar
        {...baseProps}
        latestSnapshotDate="2026-06-30"
        asOfDate="2026-07-02"
      />
    )
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).toHaveTextContent(/Jul 2, 2026/)
    expect(pill).not.toHaveTextContent(/Jun 30/)
  })

  // #1310 — DataControlsBar now OWNS the freshness derivation: given the raw
  // facts (asOfDate, the pinned snapshotDate, and whether we're viewing the
  // latest snapshot) it calls computeFreshness itself, so no consumer can pass
  // an inconsistent reconciliation state. The month label is derived from the
  // pinned snapshot date, not supplied by the caller.
  it('derives the month-end reconciliation state (amber dot, tooltip) from isLatest (#1310)', () => {
    render(
      <DataControlsBar
        {...baseProps}
        latestSnapshotDate="2026-06-30"
        asOfDate="2026-07-02"
        isLatest
      />
    )
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).toHaveTextContent(/Jul 2, 2026/)
    expect(pill.getAttribute('data-reconciling')).toBe('true')
    // #3280: the meaning opens from the pill, not a title attribute.
    fireEvent.focus(screen.getByRole('button', { name: /Reconciling/ }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      /June 2026 month-end reconciliation/
    )
    const dot = pill.querySelector('[data-testid="freshness-dot"]')
    expect(dot?.className).toMatch(/amber/)
  })

  // #2472 — every layout reserves FRESHNESS_PILL_WIDTH, sized for the
  // "Data fresh · <date>" label: the landing header's intro measure at 1024
  // and the club hero's one-row toolbar at 768 (and its skeleton) assume it.
  // The reconciling label read "As of <date> · month-end reconciliation", ~110px
  // wider, so each month's reconciliation window squeezed the landing intro to
  // 259px and wrapped the club hero's pickers (CLS 0.12). The visible label has
  // to fit the same slot; the full explanation stays in the accessible text.
  it('keeps the reconciling label within the fresh label’s length, full wording for screen readers (#2472)', () => {
    const visibleLabel = (pill: HTMLElement): string => {
      const copy = pill.cloneNode(true) as HTMLElement
      copy.querySelectorAll('.sr-only').forEach(n => n.remove())
      return (copy.textContent ?? '').trim()
    }
    const { unmount } = render(
      <DataControlsBar
        {...baseProps}
        latestSnapshotDate="2026-10-31"
        asOfDate="2026-11-01"
      />
    )
    const fresh = visibleLabel(screen.getByTestId('freshness-pill'))
    unmount()

    render(
      <DataControlsBar
        {...baseProps}
        latestSnapshotDate="2026-10-31"
        asOfDate="2026-11-01"
        isLatest
      />
    )
    const pill = screen.getByTestId('freshness-pill')
    expect(pill.getAttribute('data-reconciling')).toBe('true')
    const reconciling = visibleLabel(pill)
    expect(reconciling).toMatch(/Nov 1, 2026/)
    expect(reconciling.length).toBeLessThanOrEqual(fresh.length + 1)
    // Everyone still gets the month and what the state means, from the
    // pill's tooltip, which describes the pill while open (#3280).
    const trigger = screen.getByRole('button', { name: /Reconciling/ })
    fireEvent.focus(trigger)
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent(/October 2026 month-end reconciliation/)
    expect(trigger).toHaveAttribute('aria-describedby', tip.id)
  })

  // A finalized historical month-end selected via the date picker must NEVER be
  // mislabelled as reconciling, even if an as-of date in a later month is passed
  // — the guard is isLatest=false (computeFreshness enforces it, #1310).
  it('does NOT flag reconciliation for a historical snapshot (isLatest=false) (#1310)', () => {
    render(
      <DataControlsBar
        {...baseProps}
        latestSnapshotDate="2026-06-30"
        asOfDate="2026-07-02"
        isLatest={false}
      />
    )
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).not.toHaveTextContent(/month-end reconciliation/i)
    expect(pill.getAttribute('data-reconciling')).toBeNull()
  })

  // #2635 — "Data fresh" on a snapshot that is not the latest told visitors old
  // figures were current (REF-27: "● Data fresh · Jan 15, 2019").
  it('says "Data as of" with a neutral dot when the snapshot is not the latest (#2635)', () => {
    render(
      <DataControlsBar
        {...baseProps}
        latestSnapshotDate="2026-03-15"
        isLatest={false}
      />
    )
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).toHaveTextContent(/Data as of · Mar 15, 2026/)
    expect(pill).not.toHaveTextContent(/Data fresh/i)
    const dot = pill.querySelector('[data-testid="freshness-dot"]')
    expect(dot?.className).not.toMatch(/green|amber/)
  })

  it('keeps "Data fresh" with a green dot on the latest snapshot (#2635)', () => {
    render(<DataControlsBar {...baseProps} isLatest />)
    const pill = screen.getByTestId('freshness-pill')
    expect(pill).toHaveTextContent(/Data fresh/i)
    const dot = pill.querySelector('[data-testid="freshness-dot"]')
    expect(dot?.className).toMatch(/green/)
  })

  it('renders the PY chip showing the selected program year as "PY YYYY–YY"', () => {
    render(<DataControlsBar {...baseProps} />)
    const py = screen.getByTestId('py-chip')
    expect(py).toHaveTextContent(/PY 2025–26/)
  })

  it('fires onProgramYearChange when a different PY is selected', () => {
    const onProgramYearChange = vi.fn()
    render(
      <DataControlsBar
        {...baseProps}
        onProgramYearChange={onProgramYearChange}
      />
    )
    const select = screen.getByTestId('py-chip-select')
    fireEvent.change(select, { target: { value: '2024' } })
    expect(onProgramYearChange).toHaveBeenCalledWith(py2425, USER_PICK)
  })

  it('renders the date chip showing "Latest in PY" when selectedDate is undefined', () => {
    render(<DataControlsBar {...baseProps} />)
    const date = screen.getByTestId('date-chip')
    expect(date).toHaveTextContent(/Latest in PY/i)
  })

  it('renders the date chip showing the formatted date when selectedDate is set', () => {
    render(<DataControlsBar {...baseProps} selectedDate={snap('2026-03-15')} />)
    expect(screen.getByTestId('date-chip')).toHaveTextContent(/Mar 15, 2026/)
  })

  it('fires onDateChange with undefined when "Latest in PY" is selected', () => {
    const onDateChange = vi.fn()
    render(
      <DataControlsBar
        {...baseProps}
        selectedDate={snap('2026-03-15')}
        onDateChange={onDateChange}
      />
    )
    const select = screen.getByTestId('date-chip-select')
    fireEvent.change(select, { target: { value: '' } })
    expect(onDateChange).toHaveBeenCalledWith(undefined, USER_PICK)
  })

  it('fires onDateChange with the selected ISO date when a specific date is chosen', () => {
    const onDateChange = vi.fn()
    render(<DataControlsBar {...baseProps} onDateChange={onDateChange} />)
    const select = screen.getByTestId('date-chip-select')
    fireEvent.change(select, { target: { value: '2026-02-01' } })
    expect(onDateChange).toHaveBeenCalledWith('2026-02-01', USER_PICK)
  })

  it('hides the freshness pill when latestSnapshotDate is undefined', () => {
    render(<DataControlsBar {...baseProps} latestSnapshotDate={undefined} />)
    expect(screen.queryByTestId('freshness-pill')).toBeNull()
  })

  // #922 — on a cold load the rankings query usually wins the race against
  // the dates/index query, so the toolbar first paints without the pill and
  // rewraps (one row shorter on mobile) when it lands ~tens of ms later —
  // a real-user CLS hit the shell skeleton alone can't fix. While the date
  // is merely PENDING (vs truly absent), reserve the pill's slot.
  it('reserves the pill slot with an aria-hidden placeholder while the date is pending (#922)', () => {
    render(
      <DataControlsBar
        {...baseProps}
        latestSnapshotDate={undefined}
        freshnessPending
      />
    )
    expect(screen.queryByTestId('freshness-pill')).toBeNull()
    const skel = screen.getByTestId('freshness-pill-skeleton')
    expect(skel.getAttribute('aria-hidden')).toBe('true')
  })

  it('does not render the pill placeholder once the date has resolved', () => {
    render(<DataControlsBar {...baseProps} freshnessPending={false} />)
    expect(screen.getByTestId('freshness-pill')).not.toBeNull()
    expect(screen.queryByTestId('freshness-pill-skeleton')).toBeNull()
  })

  it('does not render the pill placeholder when the date is truly absent (pending settled empty)', () => {
    render(<DataControlsBar {...baseProps} latestSnapshotDate={undefined} />)
    expect(screen.queryByTestId('freshness-pill-skeleton')).toBeNull()
  })

  it('groups all three chips inside one container with role=toolbar', () => {
    render(<DataControlsBar {...baseProps} />)
    const bar = screen.getByRole('toolbar', { name: /data controls/i })
    expect(bar).toContainElement(screen.getByTestId('freshness-pill'))
    expect(bar).toContainElement(screen.getByTestId('py-chip'))
    expect(bar).toContainElement(screen.getByTestId('date-chip'))
  })

  // #886 (epic #888 Sprint 2) — Family A touch-target floor. The <select> IS
  // the tap target (a full-bleed inset-0 opacity-0 overlay). inset-0 sizes it
  // to the label's PADDING box (44px − 2px border = 42px), so the floor must
  // live on the select itself: min-h-[44px] + appearance-none (the latter opts
  // out of native sizing so WebKit honours min-height — L111). The visible
  // label also carries min-h-[44px] so the chip matches the tap area. jsdom
  // can't measure geometry (L66) — this asserts the class contract; live
  // per-engine geometry is proven by the dual-engine preview smoke.
  it('declares the 44px touch-target floor on the PY and date chip selects', () => {
    render(<DataControlsBar {...baseProps} />)
    expect(screen.getByTestId('py-chip').className).toContain('min-h-[44px]')
    expect(screen.getByTestId('date-chip').className).toContain('min-h-[44px]')
    for (const id of ['py-chip-select', 'date-chip-select']) {
      const cls = screen.getByTestId(id).className
      expect(cls, `${id} floor`).toContain('min-h-[44px]')
      expect(cls, `${id} appearance-none`).toContain('appearance-none')
    }
  })

  // #2171 — the freshness indicator is plain text with its status dot, not a
  // pill; the PY/date pickers are compact 32px controls (the visible face)
  // inside the 44px tap target, so the touch floor above still holds.
  it('renders the freshness indicator as plain text, not a pill (#2171)', () => {
    render(<DataControlsBar {...baseProps} />)
    const fresh = screen.getByTestId('freshness-pill')
    expect(fresh).toHaveClass('data-controls__fresh')
    expect(fresh.className).not.toMatch(/rounded-full|\bborder\b|bg-white/)
    expect(fresh.querySelector('[data-testid="freshness-dot"]')).not.toBeNull()
  })

  // #3440 — the district and region headers render before their date and
  // program-year list land, so `resolvedYearEnded` starts false and flips for
  // an ended year. A sizer that followed it would grow the chip by 17px when
  // the date resolves. By default the sizer is the widest label either way.
  it('keeps one sizer when resolvedYearEnded flips after load', () => {
    const { rerender } = render(
      <DataControlsBar
        {...baseProps}
        selectedProgramYear={py2425}
        namesResolvedDate
        resolvedYearEnded={false}
      />
    )
    const before = screen.getByTestId('date-chip-sizer').textContent
    rerender(
      <DataControlsBar
        {...baseProps}
        selectedProgramYear={py2425}
        namesResolvedDate
        resolvedDate="2025-06-30"
        resolvedYearEnded
      />
    )
    expect(screen.getByTestId('date-chip-sizer').textContent).toBe(before)
    expect(before).toBe('May 30, 2026 · year end')
  })

  it('draws each picker as a compact face with a caret (#2171)', () => {
    render(<DataControlsBar {...baseProps} />)
    for (const id of ['py-chip', 'date-chip']) {
      const label = screen.getByTestId(id)
      expect(label.className, `${id} has no pill fill`).not.toMatch(
        /rounded-full|bg-white/
      )
      const face = label.querySelector('.data-controls__face')
      expect(face, `${id} face`).not.toBeNull()
      expect(face?.querySelector('.data-controls__caret')).toHaveTextContent(
        '▾'
      )
    }
  })
})
