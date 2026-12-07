/**
 * Unit tests for scripts/lib/promotionAlert.ts (#1073)
 *
 * When the staging→prod promotion gate blocks (count gate or the #1034 value
 * gate), the corrected staging data silently fails to reach prod with no
 * alert (epic #1072). These pure functions decide, from the two gate outputs
 * and the value-diff report, whether to file/refresh a `promotion-held` issue
 * or auto-close it on a promoting run — and distinguish the
 * operator-review-needed value gate from a possible-regression count gate.
 */

import { describe, it, expect } from 'vitest'
import {
  classifyGate,
  evaluatePromotion,
  buildPromotionHeldTitle,
  buildPromotionHeldBody,
  parseProdBehind,
  parseRevisionIndexHolds,
  REPORT_SIDECARS_HELD_TITLE,
  type ValueDiffOutput,
} from '../promotionAlert'

// A value-diff where 2 overlap dates changed (staging ahead of prod in
// CONTENT even though dates/districts counts match) — the D61 150-vs-151 case.
const CHANGED_DIFF: ValueDiffOutput = {
  promote: false,
  reasons: ['value changes on overlap dates require allow_value_changes'],
  report: {
    added: [],
    removed: [],
    changed: [
      { date: '2026-05-30', changedDistricts: ['61', '50'] },
      { date: '2026-05-31', changedDistricts: ['61', '25', '129'] },
    ],
    unchanged: ['2026-05-29'],
    overlapCount: 3,
  },
}

const CLEAN_DIFF: ValueDiffOutput = {
  promote: true,
  reasons: [],
  report: {
    added: [],
    removed: [],
    changed: [],
    unchanged: ['2026-05-31'],
    overlapCount: 1,
  },
}

const OPTS = { now: new Date('2026-06-01T14:00:00Z') }

// ── classifyGate ───────────────────────────────────────────────────────────

describe('classifyGate', () => {
  it('returns "none" when both gates allow promotion', () => {
    expect(classifyGate(true, true)).toBe('none')
  })
  it('returns "value" when only the value gate refused', () => {
    expect(classifyGate(true, false)).toBe('value')
  })
  it('returns "count" when only the count gate refused', () => {
    expect(classifyGate(false, true)).toBe('count')
  })
  it('returns "both" when both gates refused', () => {
    expect(classifyGate(false, false)).toBe('both')
  })
})

// ── evaluatePromotion ────────────────────────────────────────────────────────

describe('evaluatePromotion', () => {
  it('is promoted (not blocked) when both gates pass', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
    })
    expect(r.promoted).toBe(true)
    expect(r.blocked).toBe(false)
    expect(r.gate).toBe('none')
  })

  it('is blocked by the value gate and reports staging-ahead with affected districts', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: CHANGED_DIFF,
    })
    expect(r.blocked).toBe(true)
    expect(r.promoted).toBe(false)
    expect(r.gate).toBe('value')
    expect(r.stagingAhead).toBe(true)
    expect(r.changedDateCount).toBe(2)
    // unique, numeric-aware sorted union of changed districts across dates
    expect(r.affectedDistricts).toEqual(['25', '50', '61', '129'])
  })

  it('is blocked by the count gate (possible regression)', () => {
    const r = evaluatePromotion({
      countPromote: false,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
    })
    expect(r.blocked).toBe(true)
    expect(r.gate).toBe('count')
  })

  it('treats a missing/unparseable value-diff as blocked when a gate refused', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: null,
    })
    expect(r.blocked).toBe(true)
    expect(r.gate).toBe('value')
    // no diff to read → staging-ahead can't be confirmed, but still blocked
    expect(r.stagingAhead).toBe(false)
    expect(r.changedDateCount).toBe(0)
  })

  it('detects staging-ahead even when the value gate would allow (changed>0 with override)', () => {
    // allow_value_changes=true → valuePromote true, but content still differs.
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: true,
      valueDiff: CHANGED_DIFF,
    })
    expect(r.stagingAhead).toBe(true)
    expect(r.changedDateCount).toBe(2)
    // promoting run → not blocked; the auto-close path keys on `promoted`
    expect(r.promoted).toBe(true)
  })
})

// ── buildPromotionHeldTitle / Body ───────────────────────────────────────────

describe('buildPromotionHeldTitle', () => {
  it('names the value gate in the title', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: CHANGED_DIFF,
    })
    expect(buildPromotionHeldTitle(r)).toMatch(/promotion held/i)
    expect(buildPromotionHeldTitle(r)).toMatch(/value/i)
  })

  it('names the count gate in the title', () => {
    const r = evaluatePromotion({
      countPromote: false,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
    })
    expect(buildPromotionHeldTitle(r)).toMatch(/count/i)
  })
})

describe('buildPromotionHeldBody', () => {
  it('value-gate body explains operator review and the allow_value_changes clear path', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: CHANGED_DIFF,
    })
    const body = buildPromotionHeldBody(r, OPTS)
    expect(body).toMatch(/allow_value_changes\s*=\s*true/)
    expect(body).toMatch(/review/i)
    // surfaces affected districts and the changed-date count
    expect(body).toContain('61')
    expect(body).toMatch(/2 .*date/i)
    // staging-ahead is called out
    expect(body).toMatch(/staging.*ahead/i)
  })

  it('count-gate body frames a possible regression and does NOT lead with allow_value_changes', () => {
    const r = evaluatePromotion({
      countPromote: false,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
    })
    const body = buildPromotionHeldBody(r, OPTS)
    expect(body).toMatch(/regression|subtractive|fewer/i)
    expect(body).toMatch(/investigate/i)
  })

  it('both-gates body mentions both gates', () => {
    const r = evaluatePromotion({
      countPromote: false,
      valuePromote: false,
      valueDiff: CHANGED_DIFF,
    })
    const body = buildPromotionHeldBody(r, OPTS)
    expect(body).toMatch(/count gate/i)
    expect(body).toMatch(/value gate/i)
  })

  it('hard guard cuts a body that exceeds the limit but keeps the head, the clear path and the footer (#2937)', () => {
    // Reasons are capped at 40, but the affected-district list and each
    // reason's length are not, so the body can still pass 60,000 chars.
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: {
        ...CHANGED_DIFF,
        report: {
          ...CHANGED_DIFF.report,
          changed: [
            {
              date: '2026-05-30',
              changedDistricts: Array.from(
                { length: 20_000 },
                (_, i) => `district-${i}`
              ),
            },
          ],
        },
      },
    })
    const body = buildPromotionHeldBody(r, OPTS)
    expect(r.affectedDistricts.join(', ').length).toBeGreaterThan(60_000)
    expect(body.length).toBeLessThanOrEqual(60_000)
    // Plain ASCII at the cut: the guard keeps exactly the limit, no more cut
    // than needed (#2940).
    expect(body.length).toBe(60_000)
    expect(body).toContain("Body truncated to fit GitHub's 64KB issue limit")
    // The head survives.
    expect(
      body.startsWith('## 🚫 Staging → production promotion is held')
    ).toBe(true)
    expect(body).toContain('**Affected districts:** district-0,')
    // The operational essentials are re-stated at the end.
    expect(body).toContain(
      '**Clear path** (value gate only, after review): `gh workflow run data-pipeline.yml -f mode=daily -f allow_value_changes=true`'
    )
    expect(
      body.endsWith('Filed by `.github/workflows/data-pipeline.yml` (#1073)._')
    ).toBe(true)
  })

  // A lone surrogate is a broken character: GitHub shows U+FFFD and strict
  // encoders throw. The heading emoji (🛑, 🔶) are astral, so a cut can land
  // inside one (#2940).
  const LONE_SURROGATE =
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

  it.each(['', 'a'])(
    'never cuts inside a surrogate pair at the hard guard, whichever side of the pair the limit falls (prefix %j) (#2940)',
    prefix => {
      // One district id of emoji: every code point after the head is two
      // UTF-16 units, so with and without a one-unit prefix the cut falls
      // once between the pair and once on its edge.
      const id = prefix + '🛑'.repeat(40_000)
      const r = evaluatePromotion({
        countPromote: true,
        valuePromote: false,
        valueDiff: {
          ...CHANGED_DIFF,
          report: {
            ...CHANGED_DIFF.report,
            changed: [{ date: '2026-05-30', changedDistricts: [id] }],
          },
        },
      })
      const body = buildPromotionHeldBody(r, OPTS)
      expect(body).toContain("Body truncated to fit GitHub's 64KB issue limit")
      expect(body.length).toBeLessThanOrEqual(60_000)
      // At most one unit short of the limit: backing off a half pair only.
      expect(body.length).toBeGreaterThanOrEqual(59_999)
      expect(LONE_SURROGATE.test(body)).toBe(false)
    }
  )

  it('caps the value-gate reasons list at 40 with a "more" line (#1168, #2937)', () => {
    // A full-range re-derive: hundreds of reasons, every district affected —
    // the raw body would exceed 65,536 chars and crash gh issue create.
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: {
        ...CHANGED_DIFF,
        reasons: Array.from(
          { length: 2000 },
          (_, i) =>
            `2024-01-01 district ${i}: totalPayments 11111111 -> 22222222, paidClubs 333 -> 444 (digest mismatch on overlap date)`
        ),
        report: {
          ...CHANGED_DIFF.report,
          changed: Array.from({ length: 160 }, (_, i) => ({
            date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}`,
            changedDistricts: Array.from({ length: 120 }, (_, d) =>
              String(d + 1)
            ),
          })),
        },
      },
    })
    const body = buildPromotionHeldBody(r, OPTS)
    expect(body.length).toBeLessThanOrEqual(60000)
    expect(body).toMatch(/truncated/i)
    // The operational core must survive truncation:
    expect(body).toMatch(/allow_value_changes=true/)
  })
})

// ── Content gate (#1715, plan S1-4, decision D8: hold, don't warn) ───────────

describe('content gate holds promotion through the promotion-held flow', () => {
  const FAILURES = [
    {
      path: 'time-series/district_61/2026-2027.json',
      reason:
        'body is still gzip-encoded after HTTP decoding (nested gzip, #1702)',
    },
  ]

  it('is blocked by the content gate alone, with the gate named', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
      contentPromote: false,
      contentFailures: FAILURES,
    })
    expect(r.blocked).toBe(true)
    expect(r.promoted).toBe(false)
    expect(r.gate).toBe('content')
    expect(buildPromotionHeldTitle(r)).toMatch(/content gate/)
  })

  it('body lists the failing objects and does not offer allow_value_changes as the fix', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
      contentPromote: false,
      contentFailures: FAILURES,
    })
    const body = buildPromotionHeldBody(r, OPTS)
    expect(body).toContain('time-series/district_61/2026-2027.json')
    expect(body).toMatch(/Content gate/)
    expect(body).not.toMatch(/allow_value_changes=true/)
  })

  it('names the content gate alongside another refusing gate', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: CHANGED_DIFF,
      contentPromote: false,
      contentFailures: FAILURES,
    })
    expect(r.gate).toBe('value')
    expect(buildPromotionHeldTitle(r)).toMatch(/value gate.*content gate/)
  })

  it('a passing content gate leaves the existing decision unchanged', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
      contentPromote: true,
      contentFailures: [],
    })
    expect(r.promoted).toBe(true)
    expect(r.gate).toBe('none')
  })
})

// ── Per-date completeness gate (#1761, ADR-015 P5.2, D8: hold) ─────────────

describe('completeness gate holds promotion through the promotion-held flow', () => {
  const FAILURES = [
    {
      path: 'snapshots/2026-10-10/district_02.json',
      reason: '2026-10-10: clubs[] record dropped keys address, coordinates',
    },
  ]

  it('is blocked by the completeness gate alone, with the gate named', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
      contentPromote: true,
      completenessPromote: false,
      completenessFailures: FAILURES,
    })
    expect(r.blocked).toBe(true)
    expect(r.gate).toBe('completeness')
    expect(buildPromotionHeldTitle(r)).toMatch(/completeness gate/)
    const body = buildPromotionHeldBody(r, { now: new Date(0) })
    expect(body).toContain('Completeness gate')
    expect(body).toContain('snapshots/2026-10-10/district_02.json')
    expect(body).toContain('allow_value_changes')
  })

  it('names the completeness gate alongside another refusing gate', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: false,
      valueDiff: CLEAN_DIFF,
      completenessPromote: false,
      completenessFailures: FAILURES,
    })
    expect(r.gate).toBe('value')
    expect(buildPromotionHeldTitle(r)).toMatch(/value gate.*completeness gate/)
  })

  it('omitted = not evaluated, leaving the decision unchanged', () => {
    const r = evaluatePromotion({
      countPromote: true,
      valuePromote: true,
      valueDiff: CLEAN_DIFF,
    })
    expect(r.promoted).toBe(true)
    expect(r.completenessPromote).toBe(true)
  })
})

// #1763 PR 2: scoped promotion copies only what passed. When every gate
// passes but the promote still holds the globals (staging's date index names
// a date prod lacks, e.g. one an earlier run left held), prod's v1/ stays
// put: that is a hold, not a promotion, and must not auto-close the alert.
describe('scoped promotion holds through the promotion-held flow (#1763)', () => {
  const PASS = {
    countPromote: true,
    valuePromote: true,
    valueDiff: CLEAN_DIFF,
    contentPromote: true,
    completenessPromote: true,
  }
  const GLOBALS_REASON =
    "staging's date index names 2026-10-16, which prod does not have and this run does not promote — re-derive it (or them) so it promotes through its own gates"

  it('is blocked when the scoped promote did not copy everything it planned', () => {
    const r = evaluatePromotion({
      ...PASS,
      scopedComplete: false,
      scopedHeldDates: [],
      scopedGlobalsReason: GLOBALS_REASON,
    })
    expect(r.blocked).toBe(true)
    expect(r.promoted).toBe(false)
    expect(r.gate).toBe('scoped')
    expect(buildPromotionHeldTitle(r)).toMatch(/scoped promotion/)
    const body = buildPromotionHeldBody(r, { now: new Date(0) })
    expect(body).toContain('Scoped promotion (#1763)')
    expect(body).toContain('2026-10-16')
    expect(body).toContain('re-derive')
  })

  it('names the held dates of a per-date completeness hold, and that the rest promoted', () => {
    const r = evaluatePromotion({
      ...PASS,
      completenessPromote: false,
      scopedComplete: false,
      scopedHeldDates: ['2026-10-10'],
      scopedGlobalsReason: 'held with date(s) 2026-10-10',
    })
    expect(r.gate).toBe('completeness')
    const body = buildPromotionHeldBody(r, { now: new Date(0) })
    expect(body).toContain('Held date(s): 2026-10-10')
    expect(body).toContain('the other dates of this run promoted')
  })

  it('a complete scoped promote is a promotion', () => {
    const r = evaluatePromotion({ ...PASS, scopedComplete: true })
    expect(r.promoted).toBe(true)
  })

  it('omitted = the promote did not run (a gate held first), decision unchanged', () => {
    expect(evaluatePromotion(PASS).promoted).toBe(true)
  })

  it('tells the operator a daily override cannot ship dates another run wrote', () => {
    const r = evaluatePromotion({
      ...PASS,
      valuePromote: false,
      valueDiff: {
        ...CHANGED_DIFF,
        reasons: [
          "2025-06-30: not written by this run — another run's unpromoted staging state needs operator review (#2040)",
        ],
      },
    })
    const body = buildPromotionHeldBody(r, { now: new Date(0) })
    expect(body).toContain('promotion only copies what a run wrote')
    expect(body).toContain('-f mode=rebuild -f dates=2025-06-30')
  })
})

describe('report sidecar scope (#2227)', () => {
  // promote-reports' alert: only the content gate on the sidecar manifest,
  // held per date; the run's other dates promoted.
  const r = evaluatePromotion({
    countPromote: true,
    valuePromote: true,
    valueDiff: null,
    contentPromote: false,
    contentFailures: [
      {
        path: 'snapshots/2026-10-15/district_61_reports.json',
        reason: 'place text holds a phone number',
      },
    ],
    completenessPromote: true,
    scopedComplete: false,
    scopedHeldDates: ['2026-10-15'],
  })

  it('titles the issue as a report sidecar hold, with the held dates', () => {
    const title = buildPromotionHeldTitle(r, 'report-sidecars')
    expect(title.startsWith(REPORT_SIDECARS_HELD_TITLE)).toBe(true)
    expect(title).toContain('Report sidecars held')
    expect(title).toContain('2026-10-15')
    // The main promotion's title is unchanged.
    expect(buildPromotionHeldTitle(r)).toMatch(/^🚫 Promotion held/)
  })

  it('says only those sidecars are held, not the daily promotion', () => {
    const body = buildPromotionHeldBody(r, {
      now: new Date(0),
      scope: 'report-sidecars',
    })
    expect(body).toContain('Report sidecars are held')
    expect(body).not.toContain('Staging → production promotion is held')
    expect(body).not.toContain('| Count gate (additive)')
    expect(body).toContain('snapshots/2026-10-15/district_61_reports.json')
    expect(body).toContain('Held date(s): 2026-10-15')
    expect(body).toContain('promote-reports')
  })
})

// #3491: a held revision index (#3495) or a month end whose index prod is
// behind on (stampFinal `prod-behind`) leaves prod's What Changed frozen
// while every date promotes. That is a hold: it files the alert, and it
// must not auto-close an open one.
describe('revision index holds go through the promotion-held flow (#3491)', () => {
  const PASS = {
    countPromote: true,
    valuePromote: true,
    valueDiff: CLEAN_DIFF,
    contentPromote: true,
    completenessPromote: true,
    scopedComplete: true,
  }
  const HELD = {
    path: 'snapshots/2026-11-30/revisions/index.json',
    reason:
      'it names 1 file(s) prod does not hold and this run does not promote (snapshots/2026-11-30/revisions/2026-12-05/district_61.json): an earlier, held run wrote them to staging. Check them and copy them to prod; the next run that writes the index then promotes it',
  }

  it('is blocked by a held revision index even when every date promoted', () => {
    const r = evaluatePromotion({ ...PASS, revisionIndexesHeld: [HELD] })
    expect(r.blocked).toBe(true)
    expect(r.promoted).toBe(false)
    expect(r.gate).toBe('revision-index')
    expect(r.revisionIndexesHeld).toEqual([HELD])
  })

  it('names the held index and its missing files in the title and body', () => {
    const r = evaluatePromotion({ ...PASS, revisionIndexesHeld: [HELD] })
    expect(buildPromotionHeldTitle(r)).toMatch(/revision index/)
    expect(buildPromotionHeldTitle(r)).toContain('2026-11-30')
    const body = buildPromotionHeldBody(r, OPTS)
    expect(body).toContain(HELD.path)
    expect(body).toContain(
      'snapshots/2026-11-30/revisions/2026-12-05/district_61.json'
    )
  })

  it('is blocked when prod is behind on a month end’s revision index', () => {
    const r = evaluatePromotion({
      ...PASS,
      prodBehindMonthEnds: ['2026-11-30'],
    })
    expect(r.blocked).toBe(true)
    expect(r.promoted).toBe(false)
    expect(r.gate).toBe('revision-index')
    expect(buildPromotionHeldTitle(r)).toContain('2026-11-30')
    const body = buildPromotionHeldBody(r, OPTS)
    expect(body).toContain('snapshots/2026-11-30/revisions/index.json')
  })

  it('keeps a refusing gate as the named gate and adds the index to the title', () => {
    const r = evaluatePromotion({
      ...PASS,
      completenessPromote: false,
      revisionIndexesHeld: [HELD],
    })
    expect(r.gate).toBe('completeness')
    expect(buildPromotionHeldTitle(r)).toMatch(
      /completeness gate \+ revision index/
    )
    expect(buildPromotionHeldBody(r, OPTS)).toContain(HELD.path)
  })

  it('no held index and no prod-behind month end is still a promotion', () => {
    const r = evaluatePromotion({
      ...PASS,
      revisionIndexesHeld: [],
      prodBehindMonthEnds: [],
    })
    expect(r.promoted).toBe(true)
    expect(r.blocked).toBe(false)
  })
})

describe('parseRevisionIndexHolds / parseProdBehind (#3491)', () => {
  it('reads the promoter’s held-index file', () => {
    expect(
      parseRevisionIndexHolds(
        '[{"path":"snapshots/x/revisions/index.json","reason":"r"}]'
      )
    ).toEqual([{ path: 'snapshots/x/revisions/index.json', reason: 'r' }])
  })

  it('reads nothing from an absent file (the promote did not run)', () => {
    expect(parseRevisionIndexHolds(null)).toEqual([])
    expect(parseProdBehind(null)).toEqual([])
  })

  it('throws on a held-index file it cannot read, so the runner alerts', () => {
    expect(() => parseRevisionIndexHolds('not json')).toThrow()
    expect(() => parseRevisionIndexHolds('{"path":"x"}')).toThrow()
  })

  it('reads one month end per line, unique and sorted', () => {
    expect(parseProdBehind('2026-11-30\n\n2026-10-31\n2026-11-30\n')).toEqual([
      '2026-10-31',
      '2026-11-30',
    ])
  })

  it('throws on a line that is not a date', () => {
    expect(() => parseProdBehind('2026-11-30\nnope\n')).toThrow()
  })
})
