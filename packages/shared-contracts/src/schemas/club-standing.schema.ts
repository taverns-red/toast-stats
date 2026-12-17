/** Placeholder until the contract lands (#3595). */
import { z } from 'zod'

export const CLUB_STANDING_FILE_NAME = 'club-standing.json'
export const CLUB_STANDING_SCHEMA_VERSION = 1
export const CLUB_STANDING_FORMAT = {
  version: '1.0.0',
  type: 'club-standing',
} as const

export const ClubStandingSchema = z.object({}).strict()
export type ClubStanding = z.infer<typeof ClubStandingSchema>
