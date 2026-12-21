import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { buildClubMeetingInfo } from '../../../utils/clubMeetingInfo'
import { LISTED_WRONG } from '../../../utils/clubFormatWording'
import { ClubWhereItMeets } from '../ClubWhereItMeets'

/** #3458 rule 4 — "Listed wrong?" sits beside the format. */
describe('ClubWhereItMeets — Listed wrong? (#3458)', () => {
  it('offers the note in English and French', () => {
    render(
      <ClubWhereItMeets
        info={buildClubMeetingInfo({ clubId: '1', meetingDay: 'Tuesday' })}
      />
    )
    expect(screen.getByText(LISTED_WRONG.en.title)).toBeInTheDocument()
    expect(screen.getByText(LISTED_WRONG.en.body)).toBeInTheDocument()
    expect(screen.getByText(LISTED_WRONG.fr.body)).toHaveAttribute(
      'lang',
      'fr-CA'
    )
  })
})
