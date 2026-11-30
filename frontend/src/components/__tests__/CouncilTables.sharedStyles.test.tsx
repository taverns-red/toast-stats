/**
 * Council print-pack tables on the shared table styles (#2676, M8; #2707,
 * #2655 REF-09, #2756 item 3, #2754 item 2).
 *
 * DOM assertions read real elements; CSS assertions read the stylesheet as
 * text (jsdom has no layout engine, R22). The rendered boxes are measured by
 * e2e/council-pack-print.smoke.ts.
 */

import React from 'react'
import { describe, expect, it, afterEach } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import '@testing-library/jest-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CouncilPackDocument } from '../councilPack/CouncilPackDocument'
import type { CouncilPack } from '../../utils/councilPack'
import { getProgramYear } from '../../utils/programYear'

const css = (rel: string): string =>
  readFileSync(
    join(__dirname, '..', '..', 'styles', 'components', rel),
    'utf-8'
  )

const pack: CouncilPack = {
  divisionId: 'B',
  areaId: null,
  recognition: {
    label: 'Net Loss',
    paidClubs: 5,
    clubBase: 6,
    distinguishedClubs: 2,
    requiredDistinguishedClubs: 3,
    gapToDistinguished: 'N/A',
    gapToSelect: 'N/A',
    gapToPresidents: 'N/A',
  },
  areas: [
    {
      areaId: 'B1',
      recognition: 'Net Loss',
      paidClubs: 5,
      clubBase: 6,
      distinguishedClubs: 2,
      requiredDistinguishedClubs: 3,
      visits: {
        completed: 1,
        required: 3,
        percentage: 33,
        meetsThreshold: false,
      },
      missingVisit: [],
      cspTracked: true,
      cspSubmitted: 1,
      cspHeld: 2,
    },
  ],
  visitRound: 1,
  visitDeadline: '2026-11-30',
  closeToDistinguished: { shown: [], total: 0, more: 0 },
  csp: {
    tracked: true,
    submitted: 1,
    held: 2,
    missing: { shown: [], total: 0, more: 0 },
  },
  roster: [
    {
      clubId: 'c1',
      clubName: 'Limestone City Club',
      areaId: 'B1',
      health: 'Intervention required',
      members: 12,
      goals: 3,
      distinguished: '—',
      visit: 'missing',
      csp: 'missing',
    },
  ],
}

const renderPack = (kind: 'area' | 'division' = 'division') =>
  render(
    <MemoryRouter>
      <CouncilPackDocument
        kind={kind}
        districtId="61"
        title="Division B"
        pack={pack}
        programYear={getProgramYear(2025)}
        snapshotDate="2026-03-15"
        asOfDate="2026-03-15"
        sourcePath="/district/61/division/B"
        backTo="/district/61/division/B"
        printedAt={new Date(2026, 2, 16)}
      />
    </MemoryRouter>
  )

describe('print-pack tables take the shared table styles (#2676 M8)', () => {
  afterEach(() => cleanup())

  it('every pack table is .dt.dt-static with a caption', () => {
    const { container } = renderPack()
    const tables = container.querySelectorAll('table')
    expect(tables.length).toBe(2)
    for (const t of tables) {
      expect(t).toHaveClass('dt', 'dt-static')
      expect(t.querySelector('caption')).not.toBeNull()
    }
  })

  it('the captions tell the roster from the areas table', () => {
    const { container } = renderPack()
    const names = [...container.querySelectorAll('caption')].map(c =>
      c.textContent?.trim()
    )
    expect(names).toEqual(['Areas in Division B', 'Clubs in Division B'])
  })
})

describe('print roster health column does not wrap (#2707)', () => {
  afterEach(() => cleanup())

  it('the health cell carries the nowrap class', () => {
    const { container } = renderPack()
    const roster = container.querySelector(
      '[data-testid="council-pack-roster"]'
    )
    const cell = [...roster!.querySelectorAll('tbody td')].find(
      td => td.textContent === 'Intervention required'
    )
    expect(cell).toBeDefined()
    expect(cell).toHaveClass('council-pack__nowrap')
  })

  it('the health column is wide enough for "Intervention required"', () => {
    // 8.5pt text: the label is about 110px; the box is 698px wide, so the
    // column needs at least 17% (119px) before cell padding.
    const m = /\.council-pack__col-health\s*\{[^}]*width:\s*([\d.]+)%/.exec(
      css('council-pack.css')
    )
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(17)
  })
})

describe('print-pack headings and link use the shared styles', () => {
  it('the screen title and section headings take the heading ramp (#2756)', () => {
    const src = css('council-pack.css')
    const title = /\.council-pack__title\s*\{([^}]*)\}/.exec(src)
    expect(title?.[1]).toMatch(/font-size:\s*var\(--heading-page-size\)/)
    const h2 = /\.council-pack__section h2\s*\{([^}]*)\}/.exec(src)
    expect(h2?.[1]).toMatch(/font-size:\s*var\(--heading-section-size\)/)
  })
})

// "Print pack" takes the shared secondary button class rather than its own
// look (#3316, #2754 item 2). The pages are read as text: a unit test may
// not mount a page (R22). e2e/division-area-tables.smoke.ts measures the box.
describe('"Print pack" is the shared secondary button (#3316)', () => {
  const page = (rel: string): string =>
    readFileSync(join(__dirname, '..', '..', 'pages', rel), 'utf-8')

  it.each(['DivisionPage.tsx', 'AreaPage.tsx'])(
    '%s gives the Print pack link the tm-btn-secondary class',
    file => {
      const m = /<Link\b([^>]*)>\s*Print pack\s*<\/Link>/.exec(page(file))
      expect(m, 'Print pack link').not.toBeNull()
      expect(m![1]).toMatch(/className="[^"]*\btm-btn-secondary\b[^"]*"/)
    }
  )

  it('the shared class is a 44px flex box', () => {
    const btn = /\.tm-btn-secondary\s*\{([^}]*)\}/.exec(css('buttons.css'))
    expect(btn?.[1]).toMatch(/display:\s*inline-flex/)
    expect(btn?.[1]).toMatch(/min-height:\s*var\(--tm-touch-target\)/)
    const token = readFileSync(
      join(__dirname, '..', '..', 'styles', 'tokens', 'spacing.css'),
      'utf-8'
    )
    expect(token).toMatch(/--tm-touch-target:\s*44px/)
  })

  it('no unlayered council-pack rule restyles the link over the shared class', () => {
    // council-pack.css is unlayered, so any box rule here beats the layered
    // .tm-btn-secondary and the link stops looking like the other buttons.
    const rules = [
      ...css('council-pack.css').matchAll(
        /([^{}]*\.council-pack-link a[^{}]*)\{([^{}]*)\}/g
      ),
    ]
    for (const [, , body] of rules) {
      expect(body).not.toMatch(
        /\b(border|background(-color)?|color|padding|min-height|font-size|font-weight)\s*:/
      )
    }
  })

  // The area workbook button sits beside Print pack, so the row has one
  // secondary style, not a blue button next to a grey one (#2754).
  it('AreaPage gives the area workbook button the tm-btn-secondary class', () => {
    const m = /<button\b([^>]*)>\s*Download area workbook\s*<\/button>/.exec(
      page('AreaPage.tsx')
    )
    expect(m, 'area workbook button').not.toBeNull()
    expect(m![1]).toMatch(/className="[^"]*\btm-btn-secondary\b[^"]*"/)
  })

  it('no unlayered council-pack rule restyles the area workbook button', () => {
    const rules = [
      ...css('council-pack.css').matchAll(
        /([^{}]*\.area-workbook-button[^{}]*)\{([^{}]*)\}/g
      ),
    ]
    for (const [, , body] of rules) {
      expect(body).not.toMatch(
        /\b(border(-color)?|background(-color)?|color|padding|min-height|font-size|font-weight|opacity)\s*:/
      )
    }
  })
})
