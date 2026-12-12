import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DistrictRevisedNote } from '../DistrictRevisedNote'
import { useDistrictRevision } from '../../hooks/useDistrictRevision'

vi.mock('../../hooks/useDistrictRevision', () => ({
  useDistrictRevision: vi.fn(() => null),
}))
const mockHook = vi.mocked(useDistrictRevision)

afterEach(() => cleanup())

const LINK = {
  revisedOn: '2026-11-03',
  from: '2026-10-31@2026-11-02',
  to: '2026-10-31',
}

const renderNote = ({
  districtId = '61',
  viewedDate = '2026-10-31',
  latestSnapshotDate = '2026-10-31',
}: {
  districtId?: string
  viewedDate?: string
  latestSnapshotDate?: string
} = {}) =>
  render(
    <MemoryRouter>
      <DistrictRevisedNote
        districtId={districtId}
        viewedDate={viewedDate}
        latestSnapshotDate={latestSnapshotDate}
      />
    </MemoryRouter>
  )

describe('DistrictRevisedNote (#2475)', () => {
  it('reserves its line on the month end while the revision index loads', () => {
    mockHook.mockReturnValue(null)
    renderNote()
    const note = screen.getByTestId('district-revised-note')
    expect(note).toBeEmptyDOMElement()
  })

  // #3466: jsdom has no layout engine, so these pin the CSS contract. The
  // note used to reserve a 13px line of its own under the lede, which pushed
  // first content past the phone budgets and failed the 14px type floor.
  const appShellCss = () =>
    readFileSync(
      join(__dirname, '../../styles/components/app-shell.css'),
      'utf-8'
    )
  const noteRules = (css: string) =>
    [...css.matchAll(/\.district-revised-note(?:\s+a)?\s*\{([^}]*)\}/g)].map(
      m => m[1] ?? ''
    )

  it('the stylesheet sets the note at 14px or more (type floor)', () => {
    const sizes = noteRules(appShellCss())
      .flatMap(r => [...r.matchAll(/font-size:\s*(\d+)px/g)])
      .map(m => Number(m[1]))
    expect(sizes.length).toBeGreaterThan(0)
    for (const px of sizes) expect(px).toBeGreaterThanOrEqual(14)
  })

  // The 980px+ rule block that holds the note's side-by-side layout.
  const WIDE_NOTE_BLOCK =
    /@media \(min-width: 980px\)\s*\{\s*\.district-revised-note\s*\{[^}]*\}\s*\}/g
  const outsideWide = (css: string) => css.replace(WIDE_NOTE_BLOCK, '')
  const wideRules = (css: string) =>
    noteRules((css.match(WIDE_NOTE_BLOCK) ?? []).join('\n'))

  // Phones and 768-979px keep the note off its own line (#3466 budgets).
  it('the stylesheet reserves no line of its own for the note below 980px', () => {
    const rules = noteRules(outsideWide(appShellCss()))
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) expect(rule).not.toMatch(/min-height/)
  })

  // #3474: side by side, the note sits on its own row under the controls, and
  // an empty row is 0px tall while a filled one is a line, so the action
  // column grew and the section bar moved on pages whose intro is no taller.
  // The reserve is the note's own line height, read from the stylesheet so a
  // later line-height change cannot bring the shift back.
  it('at 980px+ the note reserves exactly one line of its own', () => {
    const css = appShellCss()
    const lineHeight = Number(
      noteRules(outsideWide(css))
        .map(r => r.match(/line-height:\s*(\d+)px/)?.[1])
        .find(Boolean)
    )
    const reserved = wideRules(css)
      .map(r => r.match(/min-height:\s*(\d+)px/)?.[1])
      .filter(Boolean)
      .map(Number)
    expect(lineHeight).toBeGreaterThan(0)
    expect(reserved).toEqual([lineHeight])
  })

  // #3474: responsive.css gives every `span` `line-height: max(1.4, ...)`,
  // which is 21px at 14px. That rule matches the CTA span directly, so it beat
  // the line height the span would inherit from the note (20px) and grew the
  // filled line to 21px: one pixel more than the reserved row. The span must
  // take its parent's line height.
  it('the call-to-action span takes the note line height, not the global span rule', () => {
    const rule = [
      ...appShellCss().matchAll(/\.district-revised-note__cta\s*\{([^}]*)\}/g),
    ]
      .map(m => m[1] ?? '')
      .join('\n')
    expect(rule).toMatch(/line-height:\s*inherit/)
  })

  it('the intro keeps no fixed height for the note', () => {
    expect(appShellCss()).not.toMatch(
      /@media \(min-width: 980px\)\s*\{\s*\.district-detail-page-header__intro/
    )
  })

  it('renders nothing on a date that is not a month end', () => {
    mockHook.mockReturnValue(LINK)
    renderNote({ viewedDate: '2026-11-12', latestSnapshotDate: '2026-11-12' })
    expect(screen.queryByTestId('district-revised-note')).toBeNull()
  })

  it('renders nothing on an older month end: What Changed only offers revisions for the newest', () => {
    mockHook.mockReturnValue(LINK)
    renderNote({ viewedDate: '2026-09-30', latestSnapshotDate: '2026-10-31' })
    expect(screen.queryByTestId('district-revised-note')).toBeNull()
    expect(mockHook).toHaveBeenLastCalledWith('61', undefined)
  })

  it('shows on the newest month end after later daily snapshots land', () => {
    mockHook.mockReturnValue(LINK)
    renderNote({ viewedDate: '2026-10-31', latestSnapshotDate: '2026-11-12' })
    expect(
      screen.getByTestId('district-revised-note')
    ).not.toBeEmptyDOMElement()
    expect(mockHook).toHaveBeenLastCalledWith('61', '2026-10-31')
  })

  it('says in plain words what was revised, when, and where to look', () => {
    // "Nov 3" is the one on-screen spelling of a date (#2648).
    mockHook.mockReturnValue(LINK)
    renderNote()
    expect(
      screen.getByRole('link', {
        name: 'Month-end figures revised Nov 3. See what changed.',
      })
    ).toBeInTheDocument()
  })

  it("opens What Changed on the month end's newest revision", () => {
    mockHook.mockReturnValue(LINK)
    renderNote()
    expect(screen.getByRole('link', { name: /revised/i })).toHaveAttribute(
      'href',
      '/district/61/changes?from=2026-10-31%402026-11-02&to=2026-10-31'
    )
  })

  it('links a letter district (F) by its own id', () => {
    mockHook.mockReturnValue(LINK)
    renderNote({ districtId: 'F' })
    expect(screen.getByRole('link', { name: /revised/i })).toHaveAttribute(
      'href',
      '/district/F/changes?from=2026-10-31%402026-11-02&to=2026-10-31'
    )
  })
})
