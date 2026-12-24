/**
 * The one next step for a club (#3619): the rules in order, first match wins.
 */
import {
  cspDueDate,
  DCP_GOAL_DEFINITIONS,
  distinguishedMembershipBasis,
  isCspOverdue,
  officersTrainedInRound,
  OFFICER_TRAINING_DCP_THRESHOLD,
} from '@taverns-red/analytics-core'
import {
  DUES_PAID_MINIMUM,
  type ScrapedRecord,
} from '@taverns-red/shared-contracts'
import type { ClubTrend } from '../hooks/useDistrictAnalytics'
import type { ClubComparison, ClubFigures, MeasureId } from './clubLastYear'
import { extractDcpGoalProgress } from './dcpGoals'
import { calculateClubProjection } from './dcpProjections'
import { trainingRoundContext } from './officerTraining'
import { getProgramYearForDate } from './programYear'

export type NextStepRule =
  | 'suspended'
  | 'low-membership'
  | 'ineligible'
  | 'april-renewals'
  | 'members-behind'
  | 'goal-behind'
  | 'new-members-behind'
  | 'goal-ahead'
  | 'all-goals'
  | 'keep-renewals'

export interface NextStep {
  rule: NextStepRule
  step: string
  reason: string
}

export interface NextStepInput {
  viewedDate: string
  /** The site's newest snapshot, which says whether that year is over. */
  newestDate: string
  /** "YYYY-YYYY", the page's own (R3). */
  programYear: string
  comparison: ClubComparison
  current: ClubFigures
  membershipBase: number | null
  cspSubmitted: boolean | undefined
  charterDate?: string | undefined
  /** The club's raw club-performance row at the viewed date. */
  goalRow: ScrapedRecord | null
}

/* TI's paid-club minimum (District Recognition Program, Item 1490, p. 6);
   enforced by clubNextStep.test.ts "under 8 members". */
const TOTAL_GOALS = 10
const DISTINGUISHED_GOALS = 5

const plural = (n: number, noun: string): string =>
  `${n} ${noun}${n === 1 ? '' : 's'}`
const more = (n: number, noun: string): string =>
  `${n} more ${noun}${n === 1 ? '' : 's'}`
const sentences = (...parts: (string | null | false)[]): string =>
  parts.filter(Boolean).join(' ')

const MONTH_DAY = new Intl.DateTimeFormat('en-CA', {
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})

/** The Distinguished verdict for a member count, from the shared projection. */
function project(
  input: NextStepInput,
  members: number,
  goals: number
): ReturnType<typeof calculateClubProjection> {
  const date = input.viewedDate
  const club: ClubTrend = {
    clubId: '',
    clubName: '',
    divisionId: '',
    divisionName: '',
    areaId: '',
    areaName: '',
    membershipTrend: [{ date, count: members }],
    dcpGoalsTrend: [{ date, goalsAchieved: goals }],
    currentStatus: 'vulnerable',
    riskFactors: [],
    distinguishedLevel: 'NotDistinguished',
    ...(input.membershipBase !== null && {
      membershipBase: input.membershipBase,
    }),
    ...(input.cspSubmitted !== undefined && {
      cspSubmitted: input.cspSubmitted,
    }),
  }
  return calculateClubProjection(club, input.programYear)
}

const usesRenewals = (date: string): boolean =>
  distinguishedMembershipBasis(Number(date.slice(5, 7))) ===
  'confirmed-renewals'

const RESTART_STEP = 'Ask your district whether this club can be restarted.'

function standingStep(input: NextStepInput): NextStep | null {
  const { status, members } = input.current
  const floor = DUES_PAID_MINIMUM
  const paidClub = `Toastmasters counts a club as paid when it has dues for at least ${floor} members, 3 of whom belonged in the previous period.`
  if (status === 'Suspended') {
    return members === 0
      ? {
          rule: 'suspended',
          step: RESTART_STEP,
          reason: 'Your club is suspended and shows no members.',
        }
      : {
          rule: 'suspended',
          step: `Pay dues for at least ${floor} members to get back in good standing.`,
          reason: sentences(
            'Your club is suspended.',
            paidClub,
            'World Headquarters can tell you what else reinstatement needs.'
          ),
        }
  }
  if (status === 'Ineligible') {
    return members === 0
      ? {
          rule: 'ineligible',
          step: RESTART_STEP,
          reason: 'Your club is listed as Ineligible and shows no members.',
        }
      : {
          rule: 'ineligible',
          step: 'Send this period’s dues to get back in good standing.',
          reason: `Your club is listed as Ineligible. A club is paid when dues are in for at least ${floor} members, 3 of whom belonged in the previous period.`,
        }
  }
  if (members !== null && members < floor) {
    return {
      rule: 'low-membership',
      step: `${more(floor - members, 'member')} would bring you to ${floor}.`,
      reason: sentences(`You have ${plural(members, 'member')}.`, paidClub),
    }
  }
  if (status === 'Low') {
    return {
      rule: 'low-membership',
      step: `Send dues for at least ${floor} members.`,
      reason: sentences('Toastmasters lists your club as Low.', paidClub),
    }
  }
  return null
}

function aprilStep(input: NextStepInput): NextStep | null {
  const { members, goals, aprilRenewals } = input.current
  if (!usesRenewals(input.viewedDate)) return null
  if (members === null || goals === null || aprilRenewals === null) return null
  if (project(input, members, goals).currentLevel === 'NotDistinguished') {
    return null
  }
  const confirmed = project(input, aprilRenewals, goals)
  if (confirmed.currentLevel !== 'NotDistinguished') return null
  const needed = confirmed.gapToDistinguished.members
  const ahead = input.comparison.measures
    .filter(m => m.id !== 'aprilRenewals')
    .every(m => m.then !== null && m.now !== null && m.now > m.then)
  const renewals =
    aprilRenewals === 0
      ? plural(needed, 'April renewal')
      : more(needed, 'April renewal')
  return {
    rule: 'april-renewals',
    step: `${renewals} would complete Distinguished.`,
    reason: sentences(
      ahead &&
        `You’re ahead of last ${input.comparison.monthName} on every measure.`,
      `With ${plural(goals, 'goal')} met, April renewals are what is left.`,
      aprilRenewals === 0
        ? 'None are in yet. They’re due by April 1.'
        : `You have ${aprilRenewals}. The rest are due by April 1.`
    ),
  }
}

/** A gap of more than this many new members is not a next step. */
const NEAR_GAP = 3
/** A new-member goal is worth naming when it asks at most this many more. */
const GOAL_STRETCH = 2

const figure = (
  comparison: ClubComparison,
  id: MeasureId
): { then: number; now: number } | null => {
  const m = comparison.measures.find(x => x.id === id)
  return m && m.then !== null && m.now !== null
    ? { then: m.then, now: m.now }
    : null
}

interface GoalOption {
  goal: number
  needed: number
  /** Rough effort, to rank goals that need different things. */
  cost: number
  /** "1 more Level 2 award" style noun, for awards only. */
  award?: string
  /** False when this work alone does not gain the goal yet. */
  gainsNow: boolean
  step: string
  /** Said after the step, or instead of it in the "make 5" wording. */
  what: string
  detail?: string
}

/* Goals 2 and 3 share goal 2's label on the site's goal panel. */
const LEVEL_2 = DCP_GOAL_DEFINITIONS.find(
  d => d.goal === 2
)!.requirements[0]!.anyOf[0]!.label.replace(/ awards$/, '')

const AWARD_GOALS: Record<
  number,
  { award: string; cost: number; after?: number }
> = {
  1: { award: 'Level 1', cost: 1 },
  2: { award: LEVEL_2, cost: 1.5 },
  3: { award: LEVEL_2, cost: 1.5, after: 2 },
  4: { award: 'Level 3', cost: 1.5 },
  5: { award: 'Level 4, Path Completion or DTM', cost: 4 },
  6: { award: 'Level 4, Path Completion or DTM', cost: 4, after: 5 },
}

const gains = (what: string): string => `${what} would gain a DCP goal.`

function trainingOption(input: NextStepInput): GoalOption | null {
  const row = input.goalRow!
  const open = trainingRoundContext(input.viewedDate, input.programYear).open
  if (!open) return null
  const trained = officersTrainedInRound(row, open.round)
  const needed = OFFICER_TRAINING_DCP_THRESHOLD - trained
  if (needed <= 0) return null
  if (
    open.round === 2 &&
    officersTrainedInRound(row, 1) < OFFICER_TRAINING_DCP_THRESHOLD
  ) {
    return null
  }
  const officers =
    trained > 0 ? more(needed, 'officer') : plural(needed, 'officer')
  const by = MONTH_DAY.format(new Date(`${open.end}T00:00:00Z`))
  const gainsNow = open.round === 2
  const step = gainsNow
    ? `Train ${officers} by ${by} to gain a DCP goal.`
    : `Train ${officers} by ${by} to keep the training goal within reach.`
  return {
    goal: 9,
    needed,
    cost: needed * 0.25,
    gainsNow,
    step,
    what: `Training ${officers} by ${by}`,
    detail: gainsNow
      ? sentences(
          `${officersTrainedInRound(row, 1)} officers were trained in the first round, so ${OFFICER_TRAINING_DCP_THRESHOLD} in the second would meet the goal.`,
          trained > 0 &&
            `${trained} ${trained === 1 ? 'is' : 'are'} trained so far this round.`
        )
      : `The goal needs ${OFFICER_TRAINING_DCP_THRESHOLD} officers trained in each of the two rounds.`,
  }
}

/** Unmet goals the club can still act on, closest first. */
function goalOptions(input: NextStepInput): GoalOption[] {
  if (!input.goalRow) return []
  const progress = extractDcpGoalProgress(input.goalRow)
  const met = (goal: number) => progress[goal - 1]!.achieved
  const options: GoalOption[] = []
  for (const p of progress) {
    if (p.achieved) continue
    const n = p.goalNumber
    const awards = AWARD_GOALS[n]
    if (awards) {
      if (awards.after && !met(awards.after)) continue
      const item = p.subItems[0]!
      const needed = item.required - item.achieved
      const what = more(needed, `${awards.award} award`)
      options.push({
        goal: n,
        needed,
        cost: needed * awards.cost,
        award: awards.award,
        gainsNow: true,
        step: gains(what),
        what,
      })
    } else if (n === 7 || n === 8) {
      if (n === 8 && !met(7)) continue
      const item = p.subItems[0]!
      const needed = item.required - item.achieved
      const what = more(needed, 'new member')
      options.push({
        goal: n,
        needed,
        cost: needed * 1.5,
        gainsNow: true,
        step: gains(what),
        what,
      })
    } else if (n === 9) {
      const training = trainingOption(input)
      if (training) options.push(training)
    } else if (n === 10) {
      const officerList = p.subItems[2]!.achieved >= 1
      const aprilDeadline = `${input.programYear.slice(5)}-04-01`
      const aprilPaid = input.current.aprilRenewals
      // 8 or more April renewals: the dues are in, so there is nothing to send.
      if (aprilPaid !== null && aprilPaid >= DUES_PAID_MINIMUM) continue
      if (!officerList || input.viewedDate >= aprilDeadline) continue
      options.push({
        goal: n,
        needed: 1,
        cost: 3,
        gainsNow: true,
        step: 'Send April dues by April 1 to gain a DCP goal.',
        what: 'April dues sent by April 1',
        detail: 'The officer list was on time, so dues are what is left.',
      })
    }
  }
  const preference = [9, 7, 8, 1, 2, 3, 4, 5, 6, 10]
  return options.sort(
    (a, b) =>
      a.cost - b.cost || preference.indexOf(a.goal) - preference.indexOf(b.goal)
  )
}

function behindOnEveryMeasure(comparison: ClubComparison): boolean {
  return (
    comparison.measures
      .filter(m => m.id !== 'aprilRenewals')
      // Awards are often unknown, which says nothing either way.
      .filter(m => m.id !== 'education' || m.verdict !== null)
      .every(m => m.then !== null && m.now !== null && m.now < m.then)
  )
}

/** Null for a club that chartered after April 1: the credit is automatic. */
const successPlanDue = (input: NextStepInput): string | null =>
  cspDueDate(
    { charterDate: input.charterDate?.slice(0, 10) },
    input.programYear
  )

/** What a missing Club Success Plan means on the viewed date. */
function successPlanSentence(input: NextStepInput, due: string): string {
  return isCspOverdue(due, input.viewedDate)
    ? 'Without a Club Success Plan the club can’t be Distinguished this year.'
    : `Send your Club Success Plan by ${MONTH_DAY.format(new Date(`${due}T00:00:00Z`))} to be eligible for Distinguished.`
}

/** The step and what it takes, naming a second award that is as close. */
function closestGoal(
  input: NextStepInput,
  rule: 'goal-behind' | 'goal-ahead',
  context: (option: GoalOption) => string | null
): NextStep | null {
  const [first, second] = goalOptions(input)
  if (!first) return null
  const { members, goals } = input.current

  let step = first.step
  let what = first.what
  // Closes a list of alternatives before the verb that follows it.
  let comma = ''
  if (
    first.award &&
    second?.award &&
    second.award !== first.award &&
    second.cost === first.cost &&
    second.needed === first.needed
  ) {
    if (first.needed === 1) {
      // A name holding its own "or" goes last, so the list reads as one.
      const [a, b] = [first.award, second.award].sort(
        (x, y) => Number(x.includes(' or ')) - Number(y.includes(' or '))
      )
      what = `1 more ${a}${b!.includes(' or ') ? ', ' : ' or '}${b} award`
    } else {
      comma = ','
      what = `${more(first.needed, `${first.award} award`)}, or ${more(first.needed, `${second.award} award`)}`
    }
    step = `${what}${comma} would gain a DCP goal.`
  }

  let lead: string | null = null
  let distinguished: string | null = null
  if (members !== null && goals !== null) {
    const after = goals + (first.gainsNow ? 1 : 0)
    const reaches = first.gainsNow && after === DISTINGUISHED_GOALS
    const projection = project(input, members, after)
    const short = projection.gapToDistinguished.members
    const planDue = input.cspSubmitted === false ? successPlanDue(input) : null
    if (reaches) {
      step = `1 more DCP goal would make ${DISTINGUISHED_GOALS}.`
      lead = `${what}${comma} would do it.`
    }
    if (behindOnEveryMeasure(input.comparison)) {
      distinguished = null
    } else if (planDue && after >= DISTINGUISHED_GOALS) {
      distinguished = successPlanSentence(input, planDue)
    } else if (short > 0 && after >= DISTINGUISHED_GOALS) {
      distinguished = `Distinguished ${reaches ? 'also ' : ''}needs ${more(short, 'member')}.`
    } else if (reaches && usesRenewals(input.viewedDate)) {
      distinguished = 'April renewals would then need to confirm Distinguished.'
    }
  }
  const reason = sentences(
    lead,
    distinguished,
    first.detail ?? null,
    context(first)
  )
  return {
    rule,
    step,
    reason:
      reason ||
      (goals === null
        ? 'This is the closest goal you have not met.'
        : `You have ${goals} of ${TOTAL_GOALS} DCP goals so far.`),
  }
}

function membersStep(input: NextStepInput): NextStep | null {
  const members = figure(input.comparison, 'members')
  if (!members) return null
  const n = members.then - members.now
  if (n < 1 || n > NEAR_GAP) return null
  const fresh = figure(input.comparison, 'newMembers')
  const matchesNew =
    !behindOnEveryMeasure(input.comparison) &&
    !!fresh &&
    fresh.then > fresh.now &&
    fresh.now + n >= fresh.then
  const passesNew = matchesNew && fresh.now + n > fresh.then
  const goal = goalOptions(input).find(o => o.goal === 7 || o.goal === 8)
  const meets = !!goal && goal.needed <= n
  const nearGoal = !!goal && goal.needed <= n + GOAL_STRETCH
  const backTo = `You’d be back to ${plural(members.then, 'member')}`
  const back = passesNew
    ? `${backTo} and ahead on new members`
    : matchesNew
      ? 'That would bring you level on both members and new members'
      : backTo
  const target = goal?.goal === 8 ? 8 : 4
  const meeting = `${target} new members since July would meet a DCP goal.`
  const reason = meets
    ? passesNew
      ? `${back}. ${meeting}`
      : `${back}, and ${meeting}`
    : sentences(
        `${back}.`,
        nearGoal &&
          `${plural(goal!.needed, 'new member')} would also meet a DCP goal.`
      )
  return {
    rule: 'members-behind',
    step: `${plural(n, 'new member')} would match last ${input.comparison.monthName}.`,
    reason,
  }
}

function goalBehindStep(input: NextStepInput): NextStep | null {
  const goals = figure(input.comparison, 'goals')
  if (!goals || goals.now > goals.then || goals.now >= TOTAL_GOALS) return null
  const last = `last ${input.comparison.monthName}`
  return closestGoal(input, 'goal-behind', option => {
    if (goals.then === 0) {
      return `Last ${input.comparison.monthName} you had no DCP goals.`
    }
    const after = goals.now + (option.gainsNow ? 1 : 0)
    const theirs = plural(goals.then, 'goal')
    if (option.gainsNow && after === goals.then) {
      return `That would match ${last}’s ${theirs}.`
    }
    if (option.gainsNow && after > goals.then) {
      return `That would put you ahead of ${last}’s ${theirs}.`
    }
    return `You have ${plural(goals.now, 'goal')}; ${last} you had ${goals.then}.`
  })
}

function newMembersStep(input: NextStepInput): NextStep | null {
  const fresh = figure(input.comparison, 'newMembers')
  if (!fresh) return null
  const n = fresh.then - fresh.now
  if (n < 1 || n > NEAR_GAP) return null
  const month = input.comparison.monthName
  return {
    rule: 'new-members-behind',
    step: `${plural(n, 'new member')} would match last ${month}’s new members.`,
    reason: `You have ${plural(fresh.now, 'new member')} since July; last ${month} you had ${fresh.then}.`,
  }
}

function goalAheadStep(input: NextStepInput): NextStep | null {
  if (input.current.goals !== null && input.current.goals >= TOTAL_GOALS) {
    return null
  }
  const { comparison, viewedDate } = input
  const goals = figure(comparison, 'goals')
  const october = figure(comparison, 'octoberRenewals')
  // October renewals are still coming in until the month ends.
  const start = Number(input.programYear.slice(0, 4))
  const afterOctober =
    viewedDate >= `${start}-10-31` && viewedDate <= `${start + 1}-03-31`
  return closestGoal(input, 'goal-ahead', () =>
    sentences(
      !!goals &&
        goals.now > goals.then &&
        `You’re ${plural(goals.now - goals.then, 'goal')} ahead of last ${comparison.monthName}.`,
      afterOctober &&
        !!october &&
        october.now < october.then &&
        'Fewer members renewed in October than last year, so April renewals matter.'
    )
  )
}

function renewalsStep(input: NextStepInput): NextStep {
  const all = (input.current.goals ?? 0) >= TOTAL_GOALS
  const april = input.current.aprilRenewals
  return {
    rule: all ? 'all-goals' : 'keep-renewals',
    step: 'Keep renewals on track.',
    reason: sentences(
      all
        ? 'All 10 DCP goals are met.'
        : 'No unmet DCP goal can be worked on from these figures right now.',
      april !== null && `April renewals so far: ${april}.`
    ),
  }
}

/** Null once the program year has finished: there is nothing left to do. */
export function chooseNextStep(input: NextStepInput): NextStep | null {
  // June 30 can still be the newest snapshot well into July.
  const finished =
    input.viewedDate.slice(5, 10) === '06-30' ||
    getProgramYearForDate(input.viewedDate).year <
      getProgramYearForDate(input.newestDate).year
  if (finished) return null
  return (
    standingStep(input) ??
    aprilStep(input) ??
    membersStep(input) ??
    goalBehindStep(input) ??
    newMembersStep(input) ??
    goalAheadStep(input) ??
    renewalsStep(input)
  )
}
