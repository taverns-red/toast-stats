/**
 * The one next step for a club (#3619): the rules in order, first match wins.
 */
import {
  distinguishedMembershipBasis,
  officersTrainedInRound,
  OFFICER_TRAINING_DCP_THRESHOLD,
} from '@taverns-red/analytics-core'
import type { ScrapedRecord } from '@taverns-red/shared-contracts'
import type { ClubTrend } from '../hooks/useDistrictAnalytics'
import type { ClubComparison, ClubFigures, MeasureId } from './clubLastYear'
import { extractDcpGoalProgress } from './dcpGoals'
import { calculateClubProjection } from './dcpProjections'
import { trainingRoundContext } from './officerTraining'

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
  /** "YYYY-YYYY", the page's own (R3). */
  programYear: string
  comparison: ClubComparison
  current: ClubFigures
  membershipBase: number | null
  cspSubmitted: boolean | undefined
  /** The club's raw club-performance row at the viewed date. */
  goalRow: ScrapedRecord | null
}

/* TI's paid-club minimum (District Recognition Program, Item 1490, p. 6);
   enforced by clubNextStep.test.ts "under 8 members". */
const PAID_CLUB_MINIMUM = 8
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
  const floor = PAID_CLUB_MINIMUM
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
  const target = aprilRenewals + needed
  const ahead = input.comparison.measures
    .filter(m => m.id !== 'aprilRenewals')
    .every(m => m.then !== null && m.now !== null && m.now > m.then)
  return {
    rule: 'april-renewals',
    step:
      aprilRenewals === 0
        ? `${plural(needed, 'April renewal')} would complete Distinguished.`
        : `${more(needed, 'April renewal')} would reach ${target}.`,
    reason: sentences(
      ahead &&
        `You’re ahead of last ${input.comparison.monthName} on every measure.`,
      aprilRenewals === 0
        ? `With ${plural(goals, 'goal')} met, April renewals are what is left. None are in yet.`
        : `With ${plural(goals, 'goal')} met, ${plural(target, 'April renewal')} would complete Distinguished. You have ${aprilRenewals}.`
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

const AWARD_GOALS: Record<
  number,
  { award: string; cost: number; after?: number }
> = {
  1: { award: 'Level 1', cost: 1 },
  2: { award: 'Level 2', cost: 1.5 },
  3: { award: 'Level 2', cost: 1.5, after: 2 },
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
  return comparison.measures
    .filter(m => m.id !== 'aprilRenewals')
    .every(m => m.then !== null && m.now !== null && m.now < m.then)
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
  if (
    first.award &&
    second?.award &&
    second.award !== first.award &&
    second.cost === first.cost &&
    second.needed === first.needed
  ) {
    what = more(first.needed, `${first.award} or ${second.award} award`)
    step = gains(what)
  }

  let lead: string | null = null
  let distinguished: string | null = null
  if (members !== null && goals !== null) {
    const after = goals + (first.gainsNow ? 1 : 0)
    const reaches = first.gainsNow && after === DISTINGUISHED_GOALS
    const projection = project(input, members, after)
    const short = projection.gapToDistinguished.members
    const noPlan = input.cspSubmitted === false
    if (reaches) {
      step = `1 more DCP goal would make ${DISTINGUISHED_GOALS}.`
      lead = `${what} would do it.`
    }
    if (behindOnEveryMeasure(input.comparison)) {
      distinguished = null
    } else if (noPlan && after >= DISTINGUISHED_GOALS) {
      distinguished =
        'Without a Club Success Plan the club can’t be Distinguished this year.'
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
  const goal = goalOptions(input).find(o => o.goal === 7 || o.goal === 8)
  const meets = !!goal && goal.needed <= n
  const nearGoal = !!goal && goal.needed <= n + GOAL_STRETCH
  const back = matchesNew
    ? 'That would bring you level on both members and new members'
    : `You’d be back to ${plural(members.then, 'member')}`
  const target = goal?.goal === 8 ? 8 : 4
  const reason = meets
    ? `${back}, and ${target} new members since July would meet a DCP goal.`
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
  const month = Number(viewedDate.slice(5, 7))
  const afterOctober = month >= 10 || month <= 3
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

export function chooseNextStep(input: NextStepInput): NextStep {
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
