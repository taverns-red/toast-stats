import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  signedDelta,
  signedPercent,
  formatPY,
  formatDistrict,
  districtAriaLabel,
  inDistrict,
  allClubsIn,
  districtPagesQuestion,
  myDistrictToggleLabel,
  clubMovedMessage,
  viewClubIn,
  clubNotInDistrict,
  unitNotInDistrict,
  areaNotInDivision,
  currentDistrictTitle,
  lastRecordTitle,
  districtMoveTitle,
  clubMovedToHeadline,
  clubWasInHeadline,
  yearEndSnapshotOf,
  yearEndReportUnavailable,
  restOfDistrict,
} from '../displayFormat'
import { formatDateText } from '../dateFormatting'

/**
 * #2648 — one spelling per quantity. The Fable 5.2 review found the same
 * date, program year, signed number, region and district written many ways
 * on one screen; these are the shared spellings.
 */
describe('formatDateText', () => {
  it('long form: "Nov 11, 2026"', () => {
    expect(formatDateText('2026-11-11')).toBe('Nov 11, 2026')
    expect(formatDateText('2026-11-11', 'long')).toBe('Nov 11, 2026')
  })

  it('short form: "Nov 11"', () => {
    expect(formatDateText('2026-11-11', 'short')).toBe('Nov 11')
  })

  it('does not shift the day for users west of UTC', () => {
    expect(formatDateText('2026-01-01')).toBe('Jan 1, 2026')
  })

  describe('in a timezone behind UTC', () => {
    const original = process.env.TZ
    beforeAll(() => {
      process.env.TZ = 'America/New_York'
    })
    afterAll(() => {
      if (original === undefined) delete process.env.TZ
      else process.env.TZ = original
    })

    it('a UTC timestamp keeps its own calendar date', () => {
      // 01:00Z is still Nov 10 in New York; the date shown is the stamp's.
      expect(formatDateText('2026-11-11T01:00:00Z')).toBe('Nov 11, 2026')
    })
  })

  it('a full timestamp keeps its own calendar date, whatever the timezone', () => {
    expect(formatDateText('2026-11-11T23:30:00Z')).toBe('Nov 11, 2026')
    expect(formatDateText('2026-11-11T00:00:00')).toBe('Nov 11, 2026')
    expect(formatDateText('2026-11-11 08:00', 'short')).toBe('Nov 11')
  })

  it('an impossible date is passed through, never "Invalid Date"', () => {
    expect(formatDateText('2026-13-45')).toBe('2026-13-45')
  })

  it('leaves text that is already prose untouched', () => {
    expect(formatDateText('October 14, 2026')).toBe('October 14, 2026')
  })

  it('renders nothing for a missing date', () => {
    expect(formatDateText(undefined)).toBe('')
    expect(formatDateText(null)).toBe('')
  })
})

describe('formatPY', () => {
  it('long: "PY 2026–27" with an en dash', () => {
    expect(formatPY('2026-2027')).toBe('PY 2026–27')
    expect(formatPY('2026-27')).toBe('PY 2026–27')
    expect(formatPY('2026–2027')).toBe('PY 2026–27')
    expect(formatPY(2026)).toBe('PY 2026–27')
  })

  it('short: "PY 26–27"', () => {
    expect(formatPY('2026-2027', 'short')).toBe('PY 26–27')
    expect(formatPY(2026, 'short')).toBe('PY 26–27')
  })

  it('rolls the century correctly', () => {
    expect(formatPY(1999)).toBe('PY 1999–00')
  })

  it('never writes an ASCII hyphen', () => {
    expect(formatPY('2026-2027')).not.toContain('-')
  })

  it('returns an unparseable label unchanged', () => {
    expect(formatPY('unknown')).toBe('unknown')
  })
})

describe('signedDelta', () => {
  it('uses + for gains, U+2212 for losses and a bare 0', () => {
    expect(signedDelta(312)).toBe('+312')
    expect(signedDelta(-150)).toBe('−150')
    expect(signedDelta(0)).toBe('0')
  })

  it('groups thousands', () => {
    expect(signedDelta(2293)).toBe('+2,293')
    expect(signedDelta(-1676)).toBe('−1,676')
  })

  it('never writes an ASCII hyphen-minus', () => {
    expect(signedDelta(-558)).not.toContain('-')
  })

  it('a non-finite value reads as zero, never "−NaN"', () => {
    expect(signedDelta(NaN)).toBe('0')
    expect(signedDelta(undefined as unknown as number)).toBe('0')
    expect(signedDelta(Infinity, '±0')).toBe('±0')
  })

  it('lets a caller choose how zero reads', () => {
    expect(signedDelta(0, '±0')).toBe('±0')
  })
})

describe('signedPercent', () => {
  it('signs a percentage with U+2212 and one decimal', () => {
    expect(signedPercent(3.04)).toBe('+3.0%')
    expect(signedPercent(-2)).toBe('−2.0%')
    expect(signedPercent(0)).toBe('0.0%')
  })

  it('a non-finite value reads "0.0%", never "−NaN%"', () => {
    expect(signedPercent(NaN)).toBe('0.0%')
    expect(signedPercent(undefined as unknown as number)).toBe('0.0%')
  })

  it('a value that rounds to zero reads "0.0%" without a sign', () => {
    expect(signedPercent(-0.04)).toBe('0.0%')
    expect(signedPercent(0.04)).toBe('0.0%')
  })
})

describe('formatDistrict / districtAriaLabel', () => {
  it('link text is "D93", its accessible name "District 93"', () => {
    expect(formatDistrict('93')).toBe('D93')
    expect(formatDistrict('05')).toBe('D5')
    expect(districtAriaLabel('93')).toBe('District 93')
    expect(districtAriaLabel('05')).toBe('District 5')
  })

  it('names the undistricted bucket in words', () => {
    expect(formatDistrict('U')).toBe('Undistricted')
    expect(districtAriaLabel('U')).toBe('Undistricted')
  })

  it('a lettered district keeps its letter', () => {
    expect(formatDistrict('F')).toBe('DF')
    expect(districtAriaLabel('F')).toBe('District F')
  })
})

// #3335: "Undistricted" is not a place, so sentences built around a district's
// name need other words for U. Every other district reads as before.
describe('sentences built around a district name', () => {
  it('"in District 9", but plain "undistricted" for U', () => {
    expect(inDistrict('09')).toBe('in District 9')
    expect(inDistrict('61', 'District 61')).toBe('in District 61')
    expect(inDistrict('U')).toBe('undistricted')
    expect(inDistrict('U', 'Undistricted')).toBe('undistricted')
  })

  it('"All clubs in District 9", but "All undistricted clubs" for U', () => {
    expect(allClubsIn('09')).toBe('All clubs in District 9')
    expect(allClubsIn('U')).toBe('All undistricted clubs')
  })

  it('asks about "the Undistricted pages" for U', () => {
    expect(districtPagesQuestion('61')).toBe(
      "Did you mean one of District 61's pages?"
    )
    expect(districtPagesQuestion('U')).toBe(
      'Did you mean one of the Undistricted pages?'
    )
  })

  it('the star reads "Make Undistricted my district" for U', () => {
    expect(myDistrictToggleLabel('61', false)).toBe(
      'Set District 61 as my district'
    )
    expect(myDistrictToggleLabel('61', true)).toBe(
      'Unset District 61 as my district'
    )
    expect(myDistrictToggleLabel('U', false)).toBe(
      'Make Undistricted my district'
    )
    expect(myDistrictToggleLabel('U', true)).toBe(
      'Remove Undistricted as my district'
    )
  })

  const moved = {
    club: 'Speakeasy',
    fromId: '61',
    fromName: 'District 61',
    after: null,
  }

  it('a club that moved to a district "is now in District 9"', () => {
    expect(
      clubMovedMessage({ ...moved, toId: '09', toName: 'District 9' })
    ).toBe('Speakeasy is no longer in District 61 — it is now in District 9.')
  })

  it('a club that moved into U "is now undistricted"', () => {
    expect(
      clubMovedMessage({ ...moved, toId: 'U', toName: 'Undistricted' })
    ).toBe('Speakeasy is no longer in District 61 — it is now undistricted.')
  })
})

// #3335 guard: every helper that builds a sentence around a district, run for
// U and for 61. U must never read as a place ("in Undistricted",
// "Undistricted's") or as a number ("District U"); 61 reads as it always has.
describe('district sentence helpers: U never reads as a place', () => {
  const name = (id: string) => (id === 'U' ? 'Undistricted' : `District ${id}`)
  const cases: Array<{
    helper: string
    run: (id: string) => string
    u: string
    d61: string
  }> = [
    {
      helper: 'formatDistrict',
      run: formatDistrict,
      u: 'Undistricted',
      d61: 'D61',
    },
    {
      helper: 'districtAriaLabel',
      run: districtAriaLabel,
      u: 'Undistricted',
      d61: 'District 61',
    },
    {
      helper: 'inDistrict',
      run: id => inDistrict(id, name(id)),
      u: 'undistricted',
      d61: 'in District 61',
    },
    {
      helper: 'allClubsIn',
      run: allClubsIn,
      u: 'All undistricted clubs',
      d61: 'All clubs in District 61',
    },
    {
      helper: 'districtPagesQuestion',
      run: districtPagesQuestion,
      u: 'Did you mean one of the Undistricted pages?',
      d61: "Did you mean one of District 61's pages?",
    },
    {
      helper: 'myDistrictToggleLabel',
      run: id => myDistrictToggleLabel(id, false),
      u: 'Make Undistricted my district',
      d61: 'Set District 61 as my district',
    },
    {
      helper: 'clubMovedMessage (to, no date)',
      run: id =>
        clubMovedMessage({
          club: 'Speakeasy',
          fromId: '9',
          fromName: 'District 9',
          toId: id,
          toName: name(id),
          after: null,
        }),
      u: 'Speakeasy is no longer in District 9 — it is now undistricted.',
      d61: 'Speakeasy is no longer in District 9 — it is now in District 61.',
    },
    {
      helper: 'clubMovedMessage (to, dated)',
      run: id =>
        clubMovedMessage({
          club: 'Speakeasy',
          fromId: '9',
          fromName: 'District 9',
          toId: id,
          toName: name(id),
          after: 'Mar 2026',
        }),
      u: 'Speakeasy is no longer in District 9 — it became undistricted after Mar 2026.',
      d61: 'Speakeasy is no longer in District 9 — it moved to District 61 after Mar 2026.',
    },
    {
      helper: 'clubMovedMessage (from)',
      run: id =>
        clubMovedMessage({
          club: 'Speakeasy',
          fromId: id,
          fromName: name(id),
          toId: '9',
          toName: 'District 9',
          after: null,
        }),
      u: 'Speakeasy is no longer undistricted — it is now in District 9.',
      d61: 'Speakeasy is no longer in District 61 — it is now in District 9.',
    },
    {
      helper: 'viewClubIn',
      run: id => viewClubIn(id, name(id)),
      u: 'View this club as undistricted',
      d61: 'View this club in District 61',
    },
    {
      helper: 'clubNotInDistrict',
      run: id => clubNotInDistrict('Club 123', id, name(id)),
      u: "Club 123 isn't among the undistricted clubs",
      d61: "Club 123 isn't in District 61",
    },
    {
      helper: 'unitNotInDistrict',
      run: id => unitNotInDistrict('Division A', id),
      u: 'No undistricted club is in Division A',
      d61: "Division A isn't in District 61",
    },
    {
      helper: 'areaNotInDivision',
      run: id => areaNotInDivision('99', 'Z', id),
      u: 'No undistricted club is in Area 99 of Division Z',
      d61: "Area 99 isn't in Division Z of District 61",
    },
    {
      helper: 'currentDistrictTitle',
      run: currentDistrictTitle,
      u: 'Undistricted',
      d61: 'In District 61',
    },
    {
      helper: 'lastRecordTitle',
      run: lastRecordTitle,
      u: 'Last record: undistricted',
      d61: 'Last record in District 61',
    },
    {
      helper: 'districtMoveTitle (to)',
      run: id => districtMoveTitle('9', id),
      u: 'Moved from District 9 to Undistricted',
      d61: 'Moved from District 9 to District 61',
    },
    {
      helper: 'districtMoveTitle (from)',
      run: id => districtMoveTitle(id, '9'),
      u: 'Moved from Undistricted to District 9',
      d61: 'Moved from District 61 to District 9',
    },
    {
      helper: 'clubMovedToHeadline',
      run: id => clubMovedToHeadline(id, 'Mar 2026'),
      u: 'This club became undistricted after Mar 2026.',
      d61: 'This club moved to District 61 after Mar 2026.',
    },
    {
      helper: 'clubWasInHeadline',
      run: id => clubWasInHeadline('2025–26', id),
      u: 'In 2025–26 this club was undistricted.',
      d61: 'In 2025–26 this club was in District 61.',
    },
    {
      helper: 'yearEndSnapshotOf',
      run: id => yearEndSnapshotOf(id, name(id)),
      u: 'the undistricted year-end snapshot',
      d61: "District 61's year-end snapshot",
    },
    {
      helper: 'yearEndReportUnavailable',
      run: yearEndReportUnavailable,
      u: 'The undistricted year-end report is not available.',
      d61: "District 61's year-end report is not available.",
    },
    {
      helper: 'restOfDistrict',
      run: id => restOfDistrict(id, name(id)),
      u: 'the other undistricted clubs',
      d61: 'the rest of District 61',
    },
  ]

  it.each(cases)('$helper: U reads "$u"', ({ run, u }) => {
    const out = run('U')
    expect(out).toBe(u)
    expect(out).not.toMatch(/in Undistricted/i)
    expect(out).not.toMatch(/Undistricted['’]s/i)
    expect(out).not.toMatch(/District U\b/)
  })

  it.each(cases)('$helper: 61 is unchanged', ({ run, d61 }) => {
    expect(run('61')).toBe(d61)
  })
})
