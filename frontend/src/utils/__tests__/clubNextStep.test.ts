import { describe, expect, it } from 'vitest'
import { compareWithLastYear, type ClubFigures } from '../clubLastYear'
import { chooseNextStep } from '../clubNextStep'
import { figures, goalRow, type RowOptions } from './clubLastYear.fixtures'

interface Case {
  date?: string
  now?: Partial<ClubFigures>
  /** null: no figures for last year. */
  then?: Partial<ClubFigures> | null
  row?: RowOptions
  base?: number
  csp?: boolean
  charterDate?: string
  education?: { now: number | null; then: number | null }
  /** The site's newest snapshot; the viewed date unless given. */
  newestDate?: string
}

function choose(c: Case) {
  const date = c.date ?? '2026-12-20'
  const current = figures(c.now)
  return chooseNextStep({
    viewedDate: date,
    newestDate: c.newestDate ?? date,
    programYear: '2026-2027',
    current,
    membershipBase: c.base ?? current.members,
    cspSubmitted: c.csp ?? true,
    goalRow: goalRow(c.row),
    charterDate: c.charterDate,
    comparison: compareWithLastYear({
      viewedDate: date,
      basisDate: '2025-12-31',
      current,
      previous: c.then === null ? null : figures(c.then ?? c.now),
      ...(c.education && { education: c.education }),
    }),
  })
}

const step = (c: Case) => choose(c)!

/** Every goal met but the two dues-and-officer-list halves of goal 10. */
const ALL_BUT_ADMIN = {
  level1: 4,
  level2: 2,
  addLevel2: 2,
  level3: 2,
  level4: 1,
  addLevel4: 1,
  newMembers: 4,
  addNewMembers: 4,
  round1: 4,
  round2: 4,
}

describe('chooseNextStep', () => {
  it('1: a suspended club is told what good standing takes', () => {
    const result = step({ now: { status: 'Suspended' } })
    expect(result.rule).toBe('suspended')
    expect(result.step).toContain('at least 8 members')
  })

  it('1: under 8 members comes before last year', () => {
    const result = step({ now: { members: 6 }, then: { members: 8 } })
    expect(result.rule).toBe('low-membership')
    expect(result.step).toBe('2 more members would bring you to 8.')
  })

  it('1: an Ineligible club with no members is told to send dues', () => {
    expect(step({ now: { status: 'Ineligible', members: 0 } }).rule).toBe(
      'ineligible'
    )
  })

  it('1: Low and Ineligible clubs are not in good standing', () => {
    expect(step({ now: { status: 'Low' } }).rule).toBe('low-membership')
    expect(step({ now: { status: 'Ineligible' } }).rule).toBe('ineligible')
  })

  it('2: Distinguished except for April renewals', () => {
    const result = step({
      now: { members: 31, goals: 5, aprilRenewals: 10 },
      base: 30,
    })
    expect(result.rule).toBe('april-renewals')
    expect(result.step).toBe(
      '10 more April renewals would complete Distinguished.'
    )
    expect(result.reason).toContain('You have 10. The rest are due by April 1.')
  })

  it('2: uses the net-growth route when it is closer', () => {
    const result = step({
      now: { members: 15, goals: 5, aprilRenewals: 10 },
      base: 9,
    })
    expect(result.step).toBe(
      '2 more April renewals would complete Distinguished.'
    )
  })

  it('2: not from April, when active members count', () => {
    const result = step({
      date: '2027-04-30',
      now: { members: 31, goals: 5, aprilRenewals: 10 },
      base: 30,
    })
    expect(result.rule).not.toBe('april-renewals')
  })

  it('2: not without a Club Success Plan', () => {
    const result = step({
      now: { members: 31, goals: 5, aprilRenewals: 10 },
      base: 30,
      csp: false,
    })
    expect(result.rule).not.toBe('april-renewals')
  })

  it('3: 2 behind, which also matches last year’s new members', () => {
    const result = step({
      now: { members: 12, newMembers: 0 },
      then: { members: 14, newMembers: 2 },
    })
    expect(result.rule).toBe('members-behind')
    expect(result.step).toBe('2 new members would match last December.')
    expect(result.reason).toBe(
      'That would bring you level on both members and new members. 4 new members would also meet a DCP goal.'
    )
  })

  it('3: says so when the same members meet a goal', () => {
    const result = step({
      now: { members: 11, newMembers: 2 },
      then: { members: 13, newMembers: 0 },
      row: { newMembers: 2 },
    })
    expect(result.reason).toBe(
      'You’d be back to 13 members, and 4 new members since July would meet a DCP goal.'
    )
  })

  it('3: not for a gap of 4 or more', () => {
    expect(step({ now: { members: 12 }, then: { members: 16 } }).rule).not.toBe(
      'members-behind'
    )
  })

  it('4: officer training while the round is open', () => {
    const result = step({
      now: { goals: 2 },
      then: { goals: 3 },
      row: { round1: 4 },
    })
    expect(result.rule).toBe('goal-behind')
    expect(result.step).toBe(
      'Train 4 officers by February 28 to gain a DCP goal.'
    )
    expect(result.reason).toContain('last December’s 3 goals')
  })

  it('4: says how many officers were trained in each round', () => {
    const result = step({ now: { goals: 2 }, row: { round1: 6, round2: 1 } })
    expect(result.step).toBe(
      'Train 3 more officers by February 28 to gain a DCP goal.'
    )
    expect(result.reason).toContain(
      '6 officers were trained in the first round, so 4 in the second would meet the goal. 1 is trained so far this round.'
    )
  })

  it('4: no training between rounds or when round 1 was missed', () => {
    const missed = step({ now: { goals: 2 }, row: { round1: 3, round2: 3 } })
    expect(missed.step).not.toContain('officer')
    const closed = step({
      date: '2027-03-31',
      now: { goals: 2 },
      row: { round1: 4, round2: 3 },
    })
    expect(closed.step).not.toContain('officer')
  })

  it('4: names two goals that are equally close', () => {
    const result = step({
      now: { goals: 4, members: 13 },
      then: null,
      row: { level1: 1, level2: 1, level3: 1, round1: 0 },
      base: 12,
    })
    expect(result.step).toBe('1 more DCP goal would make 5.')
    expect(result.reason).toContain(
      '1 more Level 3, Level 2 or Online Meeting Mastery award would do it.'
    )
    expect(result.reason).toContain('Distinguished also needs 2 more members.')
  })

  it('4: never offers an “additional” goal before its first', () => {
    const result = step({
      now: { goals: 0 },
      date: '2027-03-31',
      row: { newMembers: 0, level1: 0 },
    })
    expect(result.step).not.toContain('8 more')
  })

  it('5: new members behind, with goals ahead', () => {
    const result = step({
      now: { goals: 4, newMembers: 1 },
      then: { goals: 3, newMembers: 3 },
      row: { newMembers: 1 },
    })
    expect(result.rule).toBe('new-members-behind')
    expect(result.step).toBe(
      '2 new members would match last December’s new members.'
    )
  })

  it('6: ahead takes the closest unmet goal', () => {
    const result = step({
      now: { goals: 3, members: 25 },
      then: { goals: 2, members: 22 },
      row: { level1: 3, round1: 0 },
    })
    expect(result.rule).toBe('goal-ahead')
    expect(result.step).toBe('1 more Level 1 award would gain a DCP goal.')
  })

  it.each([
    ['a new or reinstated club', null],
    ['a club suspended last December', { status: 'Suspended' }],
  ])('6: %s takes the closest unmet goal', (_, then) => {
    const result = step({ then, row: { level1: 3, round1: 0 } })
    expect(result.rule).toBe('goal-ahead')
    expect(result.reason).not.toContain('last December')
  })

  it('a club that moved is compared like any other', () => {
    const result = step({
      now: { members: 27 },
      then: { members: 29 },
    })
    expect(result.rule).toBe('members-behind')
  })

  it('always gives a reason', () => {
    const result = step({
      then: null,
      now: { goals: 2 },
      row: { level1: 3, round1: 0 },
    })
    expect(result.reason).toBe('You have 2 of 10 DCP goals so far.')
  })

  it.each(['Suspended', 'Ineligible'])(
    '1: a %s club with no members is pointed to the district',
    status => {
      const result = step({ now: { status, members: 0 } })
      expect(result.step).toBe(
        'Ask your district whether this club can be restarted.'
      )
      expect(result.reason).not.toContain('dues')
      expect(result.reason).toContain('shows no members.')
    }
  )

  it('1: does not name Toastmasters twice for an Ineligible club', () => {
    expect(step({ now: { status: 'Ineligible' } }).reason).toBe(
      'Your club is listed as Ineligible. A club is paid when dues are in for at least 8 members, 3 of whom belonged in the previous period.'
    )
  })

  it('2: with no April renewals in, the reason does not repeat the step', () => {
    const result = step({
      now: { members: 31, goals: 5, aprilRenewals: 0 },
      base: 30,
    })
    expect(result.step).toBe('20 April renewals would complete Distinguished.')
    expect(result.reason).toContain(
      'With 5 goals met, April renewals are what is left. None are in yet. They’re due by April 1.'
    )
  })

  it('3: drops a new-member goal that needs 3 more than the step', () => {
    const result = step({
      now: { members: 13 },
      then: { members: 14 },
    })
    expect(result.reason).toBe('You’d be back to 14 members.')
  })

  it('3: names one gap when behind on every measure', () => {
    const result = step({
      now: { members: 12, newMembers: 0, octoberRenewals: 9, goals: 1 },
      then: { members: 14, newMembers: 2, octoberRenewals: 12, goals: 3 },
      row: { newMembers: 2 },
    })
    expect(result.reason).toBe(
      'You’d be back to 14 members, and 4 new members since July would meet a DCP goal.'
    )
  })

  it('4: keeps to the goal gap when behind on every measure', () => {
    const result = step({
      now: { members: 9, newMembers: 0, octoberRenewals: 9, goals: 1 },
      then: { members: 14, newMembers: 2, octoberRenewals: 12, goals: 3 },
      row: { level1: 3, round1: 0 },
    })
    expect(result.reason).toBe('You have 1 goal; last December you had 3.')
  })

  it.each([
    ['unknown', { now: 1, then: null }, false],
    ['ahead', { now: 5, then: 1 }, true],
    ['ahead of a 0', { now: 1, then: 0 }, true],
    ['level at 0', { now: 0, then: 0 }, true],
  ])('4: awards %s count towards every measure', (_name, education, shown) => {
    const result = step({
      now: { members: 9, newMembers: 0, octoberRenewals: 9, goals: 4 },
      then: { members: 14, newMembers: 2, octoberRenewals: 12, goals: 5 },
      row: { level1: 3, round1: 0 },
      education,
    })
    expect(result.reason.includes('Distinguished')).toBe(shown)
  })

  it('4: says what else Distinguished needs straight after what would do it', () => {
    const result = step({
      now: { goals: 4, members: 13 },
      then: { goals: 4, members: 12 },
      row: { level1: 3, round1: 0 },
      base: 12,
    })
    expect(result.reason).toBe(
      '1 more Level 1 award would do it. Distinguished also needs 2 more members. That would put you ahead of last December’s 4 goals.'
    )
  })

  it('5: a gap of 4 or more new members goes to the closest goal', () => {
    const result = step({
      now: { goals: 4, newMembers: 1 },
      then: { goals: 3, newMembers: 5 },
      row: { newMembers: 1, level1: 3 },
    })
    expect(result.rule).toBe('goal-ahead')
  })

  it('7: all 10 goals met keeps renewals on track', () => {
    const result = step({
      now: { goals: 10, members: 25, aprilRenewals: 25 },
      row: {
        level1: 4,
        level2: 2,
        addLevel2: 2,
        level3: 2,
        level4: 1,
        addLevel4: 1,
        newMembers: 4,
        addNewMembers: 4,
        round1: 4,
        round2: 4,
        duesOct: 1,
        officerList: 1,
      },
    })
    expect(result.rule).toBe('all-goals')
    expect(result.step).toBe('Keep renewals on track.')
  })
})

describe('April renewals before April 30', () => {
  const now = { members: 14, goals: 2 }
  const then = { members: 16, goals: 2 }

  it('a large April gap in December does not change the next step', () => {
    const level = step({ now, then })
    const gap = step({ now, then: { ...then, aprilRenewals: 40 } })
    expect(gap).toEqual(level)
  })

  /* The sentence says every measure, so April counts in it too. */
  const ahead = {
    date: '2026-12-20',
    now: {
      members: 31,
      newMembers: 8,
      octoberRenewals: 22,
      goals: 5,
      aprilRenewals: 10,
    },
    then: {
      members: 20,
      newMembers: 2,
      octoberRenewals: 15,
      goals: 2,
      aprilRenewals: 3,
    },
    base: 30,
  }
  const EVERY = /ahead of last December on every measure/
  const april = (aprilRenewals: number | null) =>
    step({ ...ahead, then: { ...ahead.then, aprilRenewals } })

  it('claims “every measure” with April ahead too', () => {
    expect(step(ahead).reason).toMatch(EVERY)
  })

  it.each([
    ['behind', 12],
    ['level', 10],
    ['unknown', null],
  ])('drops “every measure” with April %s', (_name, last) => {
    const result = april(last)
    expect(result.rule).toBe('april-renewals')
    expect(result.step).toBe(step(ahead).step)
    expect(result.reason).not.toMatch(EVERY)
  })

  it('drops “every measure” when last year’s awards are unknown', () => {
    const result = step({ ...ahead, education: { now: 5, then: null } })
    expect(result.reason).not.toMatch(EVERY)
  })
})

describe('the order and limits of the rules', () => {
  it('April renewals come before a members gap', () => {
    const result = step({
      now: { members: 31, goals: 5, aprilRenewals: 10 },
      then: { members: 33, goals: 5 },
      base: 30,
    })
    expect(result.rule).toBe('april-renewals')
    expect(result.reason).toBe(
      'With 5 goals met, April renewals are what is left. You have 10. The rest are due by April 1.'
    )
  })

  it.each([
    [23, 'members-behind'],
    [24, 'goal-behind'],
  ])('a members gap from %i to 20', (then, rule) => {
    expect(step({ now: { members: 20 }, then: { members: then } }).rule).toBe(
      rule
    )
  })

  it.each([
    ['without an officer list', '2026-12-20', 0, 5, false],
    ['on April 1', '2027-04-01', 1, 5, false],
    ['before April 1', '2027-03-31', 1, 5, true],
    ['with 7 April renewals paid', '2026-12-20', 1, 7, true],
    ['with 8 April renewals paid', '2026-12-20', 1, 8, false],
    ['with 12 April renewals paid', '2027-03-31', 1, 12, false],
  ])('goal 10 %s', (_, date, officerList, aprilRenewals, offered) => {
    const result = step({
      date,
      // Short of 20 members, so the April renewals step stays out of the way.
      now: { goals: 9, members: 15, aprilRenewals },
      base: 25,
      row: { ...ALL_BUT_ADMIN, officerList },
    })
    expect(result.step.includes('April dues')).toBe(offered)
  })

  it('does not offer goal 8 before goal 7', () => {
    const result = step({
      now: { goals: 2 },
      row: { level1: 4, addNewMembers: 3, level2: 2 },
    })
    expect(result.step).not.toContain('1 more new member')
  })

  it('round 1 training does not claim a goal yet', () => {
    const result = step({ date: '2026-08-15', now: { goals: 2 } })
    expect(result.step).toBe(
      'Train 4 officers by August 31 to keep the training goal within reach.'
    )
  })

  it.each([
    ['2026-10-30', false],
    ['2026-10-31', true],
    ['2027-03-31', true],
    ['2027-04-15', false],
  ])('mentions October renewals on %s: %s', (date, said) => {
    const result = step({
      date,
      now: { goals: 3, octoberRenewals: 10 },
      then: { goals: 2, octoberRenewals: 13 },
      row: { level1: 3 },
    })
    expect(result.reason.includes('Fewer members renewed in October')).toBe(
      said
    )
  })

  it('a finished program year has no next step', () => {
    expect(choose({ date: '2027-06-30' })).toBeNull()
  })

  it('nor does a mid-year date once a later year has begun', () => {
    expect(choose({ date: '2026-12-20', newestDate: '2027-07-31' })).toBeNull()
  })

  it('the current program year still has one', () => {
    expect(
      choose({ date: '2026-12-20', newestDate: '2027-06-30' })
    ).not.toBeNull()
  })
})

describe('the Club Success Plan', () => {
  const missing = { now: { goals: 4 }, row: { level1: 3 }, csp: false }

  it('names the due date while the plan can still be filed', () => {
    expect(step({ ...missing, date: '2026-09-30' }).reason).toContain(
      'Send your Club Success Plan by September 30 to be eligible for Distinguished.'
    )
  })

  it('uses a new club’s own due date', () => {
    const result = step({
      ...missing,
      date: '2026-11-01',
      charterDate: '2026-10-01',
    })
    expect(result.reason).toContain('by December 30')
  })

  it('says nothing for a club that chartered after April 1', () => {
    const result = step({
      ...missing,
      date: '2027-05-01',
      charterDate: '2027-04-10',
    })
    expect(result.reason).not.toContain('Success Plan')
  })

  it('says the club can’t be Distinguished once the date has passed', () => {
    expect(step({ ...missing, date: '2026-10-01' }).reason).toContain(
      'Without a Club Success Plan the club can’t be Distinguished this year.'
    )
  })
})

describe('wording from the review', () => {
  const behind = { then: { members: 11, newMembers: 2 } }

  it('says ahead on new members when the step would pass last year', () => {
    const result = step({
      ...behind,
      now: { members: 9, newMembers: 1 },
      row: { newMembers: 1 },
    })
    expect(result.reason).toBe(
      'You’d be back to 11 members and ahead on new members. 3 new members would also meet a DCP goal.'
    )
  })

  it('keeps that apart from the goal the same members meet', () => {
    const result = step({
      ...behind,
      now: { members: 9, newMembers: 1 },
      row: { newMembers: 2 },
    })
    expect(result.reason).toBe(
      'You’d be back to 11 members and ahead on new members. 4 new members since July would meet a DCP goal.'
    )
  })

  it('does not merge two awards when more than 1 is needed', () => {
    const result = step({
      now: { goals: 8, aprilRenewals: 20 },
      row: { ...ALL_BUT_ADMIN, level2: 0, addLevel2: 0, level3: 0 },
    })
    expect(result.step).toBe(
      '2 more Level 2 or Online Meeting Mastery awards, or 2 more Level 3 awards, would gain a DCP goal.'
    )
  })

  it('names Online Meeting Mastery for goal 3 too', () => {
    const result = step({
      now: { goals: 8, aprilRenewals: 20 },
      row: { ...ALL_BUT_ADMIN, addLevel2: 1 },
    })
    expect(result.step).toBe(
      '1 more Level 2 or Online Meeting Mastery award would gain a DCP goal.'
    )
  })

  it('says last July had no DCP goals', () => {
    const result = step({
      date: '2026-07-31',
      now: { goals: 0 },
      then: { goals: 0 },
      row: { level1: 3 },
    })
    expect(result.reason).toBe(
      'The goal needs 4 officers trained in each of the two rounds. Last July you had no DCP goals.'
    )
  })
})
