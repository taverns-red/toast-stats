/**
 * How many days after TI's month-end close a post-close file may be dated
 * (#3445). The first file after the close is normally dated the next day; two
 * days allows for one missed run. A wider window lets the next month's
 * charters in: TI closed September 2026 on 2026-10-07, and by 2026-10-13
 * district 47 had an October charter TI did not credit to September.
 *
 * Shared so the frontend's checkpoint read and the prune keepers (#3452)
 * can't drift apart.
 */
export const POST_CLOSE_GRACE_DAYS = 2
