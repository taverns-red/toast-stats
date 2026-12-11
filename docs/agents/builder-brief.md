# Builder brief: standing rules

Every builder that changes code in this repo follows this file, local or cloud. The session that starts a builder links this file in the brief and adds only the task: the issue, the goal, the branch name and anything specific to that change.

CLAUDE.md and `tasks/rules.md` still apply in full. Read them first. This file adds what a brief used to repeat by hand.

## Code comments (pilot, #3542)

The COO restarted this pilot (ops#420) on the date this file merged. It runs 14 days and covers lines added or changed by PRs opened in that window. Don't sweep old code.

1. No noise comments: no narration, no section banners, no move or sprint history, no bare issue numbers.
2. A comment may say why, in 6 lines or fewer, when it states a reason the code cannot show. Keep security, privacy and tenancy rules, and any why-comment that names its enforcing test.
3. A comment that states a rule must name the test, type or lint that enforces it. If none exists, write one in the same PR or file an issue. The comment stays either way. Never delete a comment just because its rule is unenforced.

The reviewer checks rules 2 and 3 on added and changed lines.

## Commits

- Branch from `origin/main`. Name the branch, every commit and the PR after the issue.
- Separate commits: a red test that you ran and saw fail for the right reason, then the fix, then any cleanup.
- Conventional commit types: `fix: … (#42)`.
- Never use `--no-verify`, skip or comment out tests, edit an expectation to match a bug, or raise a timeout.

## Tests

- Run only the tests you touched: `sh scripts/test-lock.sh npx vitest --run --maxWorkers=2 <files>`. Full suites run on CI.
- If a fresh worktree fails typecheck in a workspace you didn't touch, run `npm install` and rebuild the shared-contracts and analytics-core dists.
- Unit tests don't mount full pages (R22).

## Pushing and the PR

- One command per Bash call.
- No GCS writes, no production changes, no workflow dispatches unless the brief says the COO approved that exact step.
- Open the PR with `--body-file`. Reference the issue as plain `#42`, never `Closes #42`.
- Say in plain words what changed, why, and how you tested it.
- Don't merge, don't add labels other than `preview-smoke`, and don't wait on CI unless the brief asks.
- Never touch the `db-breaking-approved` label.

## Stopping

- If you can't get back to green in 3 attempts, stop and report why.
- If a permission prompt blocks you, stop and report it. Don't find another way round it.

## Hand-back

Report the PR number, the head SHA, the red and green test output, the files you changed, and any follow-ups you noticed. Don't file the follow-ups yourself.
