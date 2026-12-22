/**
 * #3593: the date (YYYY-MM-DD, UTC) the post-restore census started failing
 * on a street or a long coordinate; null is off. Set by hand, and on its own
 * so a test can stand in a date (streetRewriteDefaults.test.ts).
 */
export const POST_RESTORE_CHECK_SINCE: string | null = null
