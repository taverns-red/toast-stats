/* The canonical, ordered list of district section routes, plus the single
   builder for their URLs. Lives in config (not a component) so both the UI
   that renders the nav (DistrictSubnav) and non-UI consumers (errorRecovery's
   route-aware smart recovery, #1012) share one source of truth without a util
   importing from a component. */

export interface DistrictSection {
  /** Visible label. */
  label: string
  /** Path segment appended after /district/:id. '' = the Overview hub. */
  segment: string
  /**
   * One sentence on what the section shows (#2161): the district header's
   * lede and the phone context sheet's About. Required, so a new section
   * cannot fall back to another page's description.
   */
  about: string
  /**
   * The page's h1 (#3277), with `{district}` for the district's name, in
   * sentence case. Each tab names itself, so a screen reader announces a
   * different heading on each one. Read it through `districtSectionHeading`.
   */
  heading: string
  /**
   * `false` keeps the section out of the 404 page's "did you mean" chips
   * (#2646): a chip past the 13th wraps to a new row, and the late-arriving
   * list then shifts the page past its CLS budget. Omit for every other use.
   */
  suggestOnNotFound?: false
}

/* ADR-005 §2 + epic #674 AC1 require every item to be a REAL route — a
   destination-less nav item is the exact tab-like fiction the no-tabs decision
   rejects. `/trends` joined in Sprint 6 (#680); order follows ADR-005 §3
   (Overview · Clubs · Divisions · Trends · Rankings). `/analytics` joined then
   too and was retired in #2159: its URL now redirects to Clubs sorted by net
   change. This const is the single extension point. */
export const DISTRICT_SECTIONS: readonly DistrictSection[] = [
  {
    label: 'Overview',
    segment: '',
    heading: '{district}',
    about:
      'Membership, payments, divisions, and ranking trend for the selected program year.',
  },
  // 'What Changed' (#793, epic #797) — a real route, sits next to Overview as
  // the "since I last looked" companion to the current-state hub.
  {
    label: 'What Changed',
    segment: 'changes',
    // "What Changed" keeps its capitals as the feature's name (#3244).
    heading: '{district}: What Changed',
    about:
      // Two lines at 1280px, no more (#2646): a third line moves the section
      // bar under the pointer between tabs.
      'Changes between two dates: membership, payments, DCP goals, distinguished status, clubs added, removed or moved.',
  },
  {
    label: 'Clubs',
    segment: 'clubs',
    heading: '{district} clubs',
    about:
      'Every club in the district, with membership, DCP goals, health and distinguished status. Filter, sort and search.',
  },
  {
    label: 'Divisions',
    segment: 'divisions',
    heading: '{district} divisions',
    about:
      'Division and area standings and their progress toward Distinguished.',
  },
  // 'Grid' (#1230, epic #1228) — the at-a-glance Chiclet/LEO board, one
  // colour-coded tile per club. Sits after Divisions as the dense
  // whole-district companion to the division/area breakdown.
  {
    label: 'Grid',
    segment: 'grid',
    heading: '{district} club grid',
    about: 'One colour-coded tile per club: the whole district at a glance.',
  },
  // 'Map' (#1784, epic #1781) — where the clubs are, pins coloured by health
  // (default), Distinguished level, division or area. Beside Grid: the same
  // whole-district view, laid out geographically.
  {
    label: 'Map',
    segment: 'map',
    heading: '{district} club map',
    about:
      'Where the clubs are, coloured by health, distinguished level, division or area.',
  },
  // 'Growth' (#1794, epic #1781) — the Club Growth funnel: prospective →
  // chartered → coached → suspended. After Map: another whole-district view,
  // before the time-series sections.
  {
    label: 'Growth',
    segment: 'growth',
    heading: '{district} club growth',
    about:
      'The club growth funnel: prospective, chartered, coached and suspended clubs.',
  },
  // 'Education' (#1793, epic #1781) — education awards this program year to
  // date, from the ledger. After Growth: the last whole-district view before
  // the time-series sections.
  {
    label: 'Education',
    segment: 'education',
    heading: '{district} education',
    about:
      'Education awards this program year to date, by level, path, division and area.',
  },
  // 'Meetings' (#1796, epic #1781) — when the clubs meet: weekday × start
  // hour heatmap, in person / online. After Education: the last
  // whole-district view before the time-series sections.
  {
    label: 'Meetings',
    segment: 'meetings',
    heading: '{district} meeting times',
    about: 'When the clubs meet: weekday and start hour, in person and online.',
  },
  // 'Training' (#2296) — club officer training (DCP goal 9) per round.
  // Its own section, deliberately NOT under Education: officer training is
  // not part of the education program (Ron, 2026-10-25).
  {
    label: 'Training',
    segment: 'training',
    heading: '{district} officer training',
    about:
      'Club officer training (DCP goal 9): clubs with 4+ or all seven officers trained in each round, and which clubs are short.',
  },
  {
    label: 'Trends',
    segment: 'trends',
    heading: '{district} trends',
    about:
      'Membership and payment trends over the program year, compared with earlier years.',
  },
  {
    label: 'Rankings',
    segment: 'rankings',
    heading: '{district} rankings',
    about:
      'Where the district ranks worldwide on paid clubs, payments and distinguished clubs.',
  },
  // 'Action List' (#1231, epic #1228) — the area-director "what to do next"
  // destination (close-to-Distinguished gaps, missing club visits, clubs needing
  // intervention). Last in the strip: a task view, not a lateral data view.
  {
    label: 'Action List',
    segment: 'action-list',
    heading: '{district} action list',
    about:
      'What to do next: clubs close to Distinguished, missing club visits and clubs that need intervention.',
  },
  // 'Council' (#2300, in the strip since #2646 / D6) — clubs in good standing
  // and their votes as of a council date. Last: a reference page used a few
  // times a year, so on a phone it sits in the More sheet.
  {
    label: 'Council',
    segment: 'council',
    heading: '{district} council credentials',
    about:
      'Clubs in good standing and their votes as of a District Council date, derived from TI’s club status. Not TI’s official credentials list.',
    suggestOnNotFound: false,
  },
]

/* #1832 (mobile epic #1827, review §5.1) — on a phone held upright the
   sections move to a bottom bar: these four (chosen by real usage), then a
   "More" sheet holding the rest in config order. Landscape phones and ≥768
   keep the full scroll-row. */
export const PHONE_SECTION_BAR_QUERY =
  '(max-width: 767px) and (orientation: portrait)'

/** Segments shown directly in the phone bottom bar, in bar order. */
export const DISTRICT_BAR_PRIMARY_SEGMENTS: readonly string[] = [
  '',
  'clubs',
  'divisions',
  'trends',
]

/**
 * The h1 of a district page (#3277). A route that is not a tab (such as
 * growth/survival) keeps the district's name.
 */
export function districtSectionHeading(
  districtName: string,
  segment: string
): string {
  const section = DISTRICT_SECTIONS.find(s => s.segment === segment)
  return section
    ? section.heading.replace('{district}', districtName)
    : districtName
}

/** Build the URL for a district section. Empty segment = the Overview hub. */
export function buildDistrictSectionUrl(
  districtId: string,
  segment: string
): string {
  return segment
    ? `/district/${districtId}/${segment}`
    : `/district/${districtId}`
}
