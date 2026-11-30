import { describe, it, expect } from 'vitest'
import { countMeetingSlots } from '@taverns-red/shared-contracts'
import fixture from '../../__tests__/fixtures/meeting-schedule-d61-2026-10-15.json'
import {
  MEETING_MODES,
  buildMeetingHeatmap,
  type MeetingClub,
} from '../meetingHeatmap'

/* #1814 — the district page's heatmap (#1796) and the pipeline's
   meeting-times.json must count with one rule, or a region grid (Σ its
   districts' pipeline counts) would disagree with the district pages it
   links to. The pipeline counts with shared-contracts' countMeetingSlots;
   this pins the page's buildMeetingHeatmap to it on the real D61
   2026-10-15 schedules, in every mode. */

const clubs = fixture.clubs as MeetingClub[]

describe('district heatmap = the pipeline rule (countMeetingSlots)', () => {
  for (const mode of MEETING_MODES) {
    it(`${mode}: same cells, no-time cells and KPIs`, () => {
      const page = buildMeetingHeatmap(clubs, mode)
      const pipeline = countMeetingSlots(clubs, mode)
      expect(pipeline.counts).toEqual(page.counts)
      expect(pipeline.noTime).toEqual(page.noTime)
      expect(pipeline.clubs).toBe(page.totalClubs)
      expect(pipeline.scheduled).toBe(page.scheduled)
      expect(pipeline.inPerson).toBe(page.inPerson)
      expect(pipeline.onlineCapable).toBe(page.onlineCapable)
      expect(pipeline.modeNotStated).toBe(page.modeNotStated.length)
    })
  }
})

/* #3389 — with seasonal clubs, the page's month (#3377) and the pipeline's
   month must leave out the same clubs, so a region's grid for a month is
   the sum of its district pages for that month. */
const SCHOOL_YEAR = [1, 2, 3, 4, 5, 9, 10, 11, 12]
const seasonal: MeetingClub[] = [
  ...clubs,
  {
    clubId: 'S1',
    clubName: 'School Year',
    meetingSchedule: [
      {
        day: 'Wednesday',
        startTime: '19:00',
        mode: 'online',
        months: SCHOOL_YEAR,
      },
    ],
  },
  {
    clubId: 'S2',
    clubName: 'No Mode',
    meetingSchedule: [{ day: 'Tuesday', months: SCHOOL_YEAR }],
  },
  {
    clubId: 'S3',
    clubName: 'Summer',
    meetingSchedule: [
      {
        day: 'Saturday',
        startTime: '09:00',
        mode: 'hybrid',
        months: [6, 7, 8],
      },
    ],
  },
]

describe('seasonal clubs: district heatmap = the pipeline rule (#3389)', () => {
  for (const month of [1, 7, 10]) {
    for (const mode of MEETING_MODES) {
      it(`month ${month}, ${mode}: same cells, no-time cells and KPIs`, () => {
        const page = buildMeetingHeatmap(seasonal, mode, month)
        const pipeline = countMeetingSlots(seasonal, mode, month)
        expect(pipeline.counts).toEqual(page.counts)
        expect(pipeline.noTime).toEqual(page.noTime)
        expect(pipeline.scheduled).toBe(page.scheduled)
        expect(pipeline.inPerson).toBe(page.inPerson)
        expect(pipeline.onlineCapable).toBe(page.onlineCapable)
        expect(pipeline.modeNotStated).toBe(page.modeNotStated.length)
        expect(pipeline.outOfSeason).toBe(page.outOfSeason.length)
      })
    }
  }
})
