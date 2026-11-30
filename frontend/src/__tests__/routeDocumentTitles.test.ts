/**
 * #2640 (WCAG 2.4.2): every routed page sets its own document title.
 *
 * A page that never calls `useDocumentTitle` leaves the generic
 * "Toast Stats — Toastmasters District Performance" in the tab, history,
 * bookmarks and screen-reader page announcements. This guard reads the route
 * table in `App.tsx` and fails for any routed page (and the router's
 * `errorElement`) whose source has no `useDocumentTitle(` call, so a new page
 * cannot ship untitled.
 *
 * It is a static source check on purpose: unit tests may not full-page-mount
 * (R22), and a mount would need every page's data mocked.
 */
import { describe, it, expect } from 'vitest'
import appSource from '../App.tsx?raw'
import { DISTRICT_SECTIONS } from '../config/districtSections'

const sources = import.meta.glob(
  ['../pages/*.tsx', '../components/ErrorPage.tsx', '!../pages/*.test.tsx'],
  { query: '?raw', import: 'default', eager: true }
) as Record<string, string>

/** Pages that deliberately keep the branded default title. */
const KEEPS_DEFAULT_TITLE: Record<string, string> = {
  DistrictsPage: 'the landing page: the default title is its title',
}

/** Every page module App.tsx imports, plus the router's errorElement. */
function routedModules(): string[] {
  const names = new Set<string>()
  for (const m of appSource.matchAll(/['"]\.\/pages\/(\w+)['"]/g)) {
    names.add(m[1] as string)
  }
  names.add('ErrorPage')
  return [...names]
}

function sourceOf(name: string): string | undefined {
  return Object.entries(sources).find(([path]) =>
    path.endsWith(`/${name}.tsx`)
  )?.[1]
}

describe('every route sets a specific document title (#2640)', () => {
  const modules = routedModules()

  it('finds the routed pages in App.tsx', () => {
    expect(modules.length).toBeGreaterThan(30)
    for (const name of modules) expect(sourceOf(name), name).toBeDefined()
  })

  it.each(modules.filter(n => !(n in KEEPS_DEFAULT_TITLE)))(
    '%s calls useDocumentTitle',
    name => {
      expect(sourceOf(name)).toMatch(/\buseDocumentTitle\(/)
    }
  )

  // "Worldwide", never "World".
  it.each([
    ['DivisionPrintPage', 'Print Pack'],
    ['AreaPrintPage', 'Print Pack'],
    ['AwardsPage', 'District Awards'],
    ['ClubsWorldPage', 'Clubs Worldwide'],
  ])('%s title reads in Title Case / Worldwide: %s', (name, expected) => {
    expect(sourceOf(name)).toContain(expected)
  })

  // Region and world rollup subpages use their h1, in sentence case, as the
  // tab title (#2756). "What Changed" keeps its capitals as the feature's
  // name (#3244, docs/product-spec.md). The page mounts in
  // src/pages/__tests__ check the rendered h1 and document.title match.
  it.each([
    ['RegionHealthPage', '${title} health & compliance'],
    ['WorldHealthPage', 'Worldwide health & compliance'],
    ['RegionTrainingPage', '${title} officer training'],
    ['WorldMapPage', 'Worldwide club map'],
    ['RankingsChangesPage', 'Worldwide: What Changed'],
  ])('%s title is its h1: %s', (name, expected) => {
    expect(sourceOf(name)).toContain(expected)
  })

  // Each district tab's title is its h1 (#3425), built by the same
  // districtSectionHeading that DistrictDetailHeader and DistrictSectionIntro
  // use (#3277), so the two can't drift apart again. heading-order.smoke.ts
  // checks the rendered h1 and title match.
  const DISTRICT_TAB_PAGES: Readonly<Record<string, string>> = {
    '': 'DistrictDetailPage',
    changes: 'DistrictChangesPage',
    clubs: 'DistrictClubsPage',
    divisions: 'DistrictDivisionsPage',
    grid: 'DistrictGridPage',
    map: 'DistrictMapPage',
    growth: 'DistrictGrowthPage',
    education: 'DistrictEducationPage',
    meetings: 'DistrictMeetingsPage',
    training: 'DistrictTrainingPage',
    trends: 'DistrictTrendsPage',
    rankings: 'DistrictRankingsPage',
    'action-list': 'DistrictActionListPage',
    council: 'DistrictCouncilPage',
  }

  it('maps every district tab to its page', () => {
    expect(Object.keys(DISTRICT_TAB_PAGES).sort()).toEqual(
      DISTRICT_SECTIONS.map(s => s.segment).sort()
    )
  })

  it.each(Object.entries(DISTRICT_TAB_PAGES))(
    "the '%s' tab (%s) titles itself with its h1",
    (segment, name) => {
      const call = new RegExp(
        String.raw`useDocumentTitle\(\s*districtName\s*\?\s*districtSectionHeading\(\s*districtName,\s*'${segment}'\s*\)\s*:\s*null\s*\)`
      )
      expect(sourceOf(name)).toMatch(call)
    }
  )

  it('lists no exemption that has since been titled', () => {
    for (const name of Object.keys(KEEPS_DEFAULT_TITLE)) {
      expect(sourceOf(name), name).not.toMatch(/\buseDocumentTitle\(/)
    }
  })
})
