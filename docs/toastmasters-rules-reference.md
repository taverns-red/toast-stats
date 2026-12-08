# Toastmasters International Rules Reference

**Status:** Authoritative  
**Applies to:** All Toastmasters reporting and analytics calculations  
**Audience:** Developers, Analytics Engine, Reporting Systems  
**Owner:** Development Team  
**Last Updated:** November 2026 (v1.8 — see §14 Version History)

---

## 0. Sources and Citation Convention

Every Toastmasters International (TI) rule in this document names the source
document, its revision, the printed page and a short quoted phrase. Pages are the
numbers printed in the page footer, not PDF page indexes, except for the dashboard
guide, which prints "Page N of 9". All sources were fetched from public
toastmasters.org pages on 2026-11-17 (#2869).

| Short name             | Document                                                                                                                                                                               | Revision                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **DRP**                | District Recognition Program, Item 1490 ([PDF](https://content.toastmasters.org/image/upload/1490-district-recognition-program.pdf))                                                   | Rev. 07/2026                                 |
| **DLH**                | District Leadership Handbook, Item 222 (the "District Leader Handbook"; [PDF](https://content.toastmasters.org/image/upload/222-district-leader-handbook.pdf))                         | Rev. 03/2026                                 |
| **Dashboard guide**    | Quick guide to the dashboard ([PDF](https://content.toastmasters.org/image/upload/guide-to-the-dashboard.pdf))                                                                         | "Item XXX Rev. 08/2025" (as printed on p. 9) |
| **Smedley Award page** | Membership Building Programs for Clubs ([web page](https://www.toastmasters.org/Membership/Leadership/club-officer-tools/membership-building/membership-building-programs-for-clubs/)) | No revision printed                          |

**Rule for gaps.** A document that does not mention something is not evidence that
it is not a TI rule. Where no source was found, this document says **"source not
found"** and leaves the rule as it was. It does not reclassify it.

**Not re-verified in #2869:** revisions of Item 1490 older than Rev. 07/2026 (the
historical tables in §13.3, and the Rev. 12/2022 and Rev. 04/2025 statements in §13.2
and `programYearRuleChanges.ts`). The earlier revisions were not fetched.

---

## 1. Purpose

This document defines the **canonical Toastmasters International rules** for the Toast-Stats application.

Its goals are to:

- Establish authoritative rules for Distinguished Club Program (DCP) qualification
- Define membership and payment requirements
- Document Club Success Plan (CSP) requirements
- Specify Area and Division recognition criteria
- Provide a mapping between legacy assumptions and current official rules

This document is **normative** and supersedes any conflicting assumptions from legacy reports or PDFs.

Kiro MUST treat this document as the **primary source of truth** for all Toastmasters rule-related decisions.

---

## 2. Program Year Structure

### 2.1 Program Year Definition

- **Duration**: July 1 through June 30
- **Example**: Program Year 2025-2026 runs July 1, 2025 to June 30, 2026
- **Recognition Period**: Distinguished status is evaluated at program year end

**Rules move between program years.** The reader-facing log of those moves — what
changed, in which year, and what it means for comparing across the boundary —
lives at `/methodology` §21, sourced from
`frontend/src/content/programYearRuleChanges.ts` (#1400). When a rule change is
recorded in this document, add the matching entry there: a guard test
(`frontend/src/__tests__/guards/programYearRuleChangeLog.test.ts`) fails the
build when year-conditional code exists that the log does not cover.

### 2.2 Program Year Calculation

```typescript
function getProgramYear(date: Date): string {
  const year = date.getFullYear()
  const month = date.getMonth() + 1 // 1-12

  if (month >= 7) {
    return `${year}-${year + 1}`
  } else {
    return `${year - 1}-${year}`
  }
}
```

---

## 3. Distinguished Club Program (DCP)

### 3.1 DCP Goals Overview

The DCP consists of **10 goals** that clubs work toward during the program year:

| Goal | Description                            | Requirement                         |
| ---- | -------------------------------------- | ----------------------------------- |
| 1    | Level 1 Awards                         | 4 or more                           |
| 2    | Level 2 or Online Meeting Mastery      | 2 or more                           |
| 3    | Additional Level 2 or Online Mtg Mast. | 2 additional (4 total)              |
| 4    | Level 3 Awards                         | 2 or more                           |
| 5    | Level 4/Path Completion/DTM Awards     | 1 or more                           |
| 6    | Additional Level 4/Path Completion/DTM | 1 additional (2 total)              |
| 7    | New Members                            | 4 or more                           |
| 8    | Additional New Members                 | 4 additional (8 total)              |
| 9    | Officer Training                       | 4+ officers trained in each round   |
| 10   | Administrative Excellence              | Officer list on time + dues on time |

**Source:** DRP p. 8 (goal list; quote: "Clubs earn recognition by achieving up to 10"), Rev. 07/2026.

**Goals 2–3 and "Online Meeting Mastery".** DRP p. 8 footnote says "DCP credit is also awarded for exploration completion" starting with 2026-2027. It does not use the name "Online Meeting Mastery". The name in rows 2–3 above, and the `EOM` header in §10.2, is **source not found** in Rev. 07/2026; it comes from the dashboard export headers (#1399). See the UI follow-ups on #2869.

### 3.2 Distinguished Club Levels

| Level                     | DCP Goals Required | Membership Requirement | Alternative       |
| ------------------------- | ------------------ | ---------------------- | ----------------- |
| Distinguished             | 5 goals            | 20 members             | OR net growth ≥ 3 |
| Select Distinguished      | 7 goals            | 20 members             | OR net growth ≥ 5 |
| President's Distinguished | 9 goals            | 20 members             | —                 |
| Smedley Distinguished     | 10 goals           | 25 members             | —                 |

**Source:** DRP p. 9, Rev. 07/2026, table "Achievement Level": "20 total members or net growth of 3" (Distinguished), "net growth of 5" (Select), "25 total members" (Smedley Distinguished). Qualifying requirements, DRP p. 8: "either 20 members or a net growth of at least three".

### 3.3 CSP Requirement (2025-2026 and later)

**Starting in program year 2025-2026**, clubs MUST have a submitted Club Success Plan (CSP) to qualify for any Distinguished level.

- **CSP Submitted**: Club is eligible for Distinguished recognition
- **CSP Not Submitted**: Club cannot achieve Distinguished status regardless of goals/membership
- **Historical Data**: For program years prior to 2025-2026, CSP field did not exist; assume submitted

**Source:** DRP p. 8, Rev. 07/2026: "The club must submit the Club Success Plan by September 30." DRP p. 9 footnote: for newly chartered clubs "the due date is 90 days after the charter date". The 2025-2026 start year is **source not found** in the documents fetched for #2869.

### 3.4 Recognition Timing

- TI marks clubs Distinguished or better **from April 1**, after the April renewals. Before April 1, a club can meet the goals but TI's dashboard does not mark it.
- The result becomes **final at year-end, June 30**.

Both are TI practice. They do not conflict: April 1 is when TI starts marking clubs, June 30 is when the result is final.

**Sources:**

- Start on April 1: Dashboard guide ("Item XXX Rev. 08/2025"), p. 3 (districts), p. 4 (Areas and Divisions) and p. 6 (clubs): "These icons will only begin to appear after April 1". The same guide, p. 7: "The title will start to indicate Distinguished club status after April 1". Also stated by Ron Servant, District 61 Director, 2026-11-15: TI starts marking clubs distinguished or better after April 1 renewals. No other TI source (DRP, DLH) was found that states the 1 April start in words.
- Final at June 30: DRP p. 9, Rev. 07/2026: "At year-end, Toastmasters International calculates the number of goals". DLH p. 18, Rev. 03/2026, June 30 column of the District Timeline: "End: Distinguished programs".
- Why April 1 matters for the club base: DRP p. 5: "new clubs organized between April 1 and June 30" are counted in the club base. (About clubs paid for the April period, not about marking.)

DRP pp. 8–10 don't say when TI starts marking clubs. The only April 1 there (p. 9 footnote) is about Club Success Plan credit: "Clubs that charter after April 1 will automatically receive credit". That is not evidence against the rule. Those pages describe the year-end calculation (#2869 correction).

### 3.5 Smedley Distinguished vs the Smedley Award

Two different things share the name. Do not merge them in code or copy.

| Name                      | What it is                                                                                               | Source                                                                                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Smedley Distinguished** | The top DCP club level (10 goals, 25 members). Districts have a Smedley Distinguished level too (§13.2). | DRP p. 9: "Smedley Distinguished" row, "25 total members" and 10 goals. DRP p. 15 for districts.                                               |
| **Smedley Award**         | A membership-building programme for clubs, 1 August to 30 September. It is not part of the DCP.          | Smedley Award page: "Program Dates: August 1 – September 30" and "add five new, dual, or reinstated members". Toast Stats does not compute it. |

DLH p. 45 (Rev. 03/2026) also names the Ralph C. Smedley Memorial Fund. That is a third, unrelated use of the name.

---

## 4. Membership Requirements

### 4.1 Membership Dues Payment Schedule

Members pay dues **twice per year**, aligned with the two renewal periods:

- **October Renewal** (Oct–Mar period): Dues for the first half of the program year
- **April Renewal** (Apr–Sep period): Dues for the second half of the program year

**Source:** DLH p. 60, Rev. 03/2026: "If club officers do not submit renewal dues by October 1 and April 1" the dues are not on time. DLH p. 18: "Membership-renewal dues for credit in the Distinguished Club Program" are due April 1. The "twice per year" payment count (up to 2× members) is Toast Stats' reading; **source not found**.

This means a club's `paymentsCount` (total dues payments) can be **up to 2× its membership count**, depending on when members joined and which renewal periods have passed. For example, a club with 10 members that has been through both renewal periods could have up to 20 payments.

The `paymentBase` at the district level represents the baseline payment count at the start of the program year. Payment growth (`totalPayments - paymentBase`) reflects both new member joins and renewal completions.

### 4.2 Paid Club Definition

A club is considered "paid" (in good standing) when:

- Club status is "Active"
- Membership dues are current

A club is NOT considered paid when status is:

- "Suspended"
- "Ineligible"
- "Low"

**Source:** DRP p. 6, Rev. 07/2026, "Paid Club": "dues have been received from the club for the current dues period" for a minimum of eight members, at least three of them members in the previous renewal period. The status names above (Active, Suspended, Ineligible, Low) are the dashboard's club-status values; a TI source for this exact list was **source not found**.

### 4.3 Membership Thresholds

| Threshold              | Count                                         | Purpose                             |
| ---------------------- | --------------------------------------------- | ----------------------------------- |
| Minimum for Charter    | 20 members                                    | New club formation                  |
| Distinguished Minimum  | 20 members                                    | Base distinguished qualification    |
| Smedley Minimum        | 25 members                                    | Smedley distinguished qualification |
| Low Membership Warning | < 12 members                                  | Club health concern                 |
| Intervention Required  | < 8 members, or < 12 members + net growth < 3 | Critical club health                |

Sources: charter, DLH p. 58, Rev. 03/2026: "a minimum of 20 members" is established before the club applies for a charter. Distinguished and Smedley minimums: DRP p. 9 (§3.2 above); "Smedley" here is Smedley Distinguished, the DCP level (§3.5), not the Smedley Award. The two "< 12" rows: **source not found** (see §5). The 8-member floor in the Intervention row is Toast Stats' own rule (Ron, 2026-11-30, #3446), not a TI one; it echoes the TI minimum of eight members for a paid club (DRP p. 6, §4.2).

### 4.4 Net Growth Calculation

```typescript
netGrowth = currentActiveMembers - membershipBase
```

- **Membership Base**: Starting membership count at beginning of program year
- **Net Growth Alternative**: Allows clubs with fewer than 20 members to qualify for Distinguished/Select if they achieve sufficient growth

---

## 5. Club Health Classification

### 5.1 Classification Rules

Clubs are classified into exactly one of three categories:

| Status                    | Criteria                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| **Intervention Required** | Membership < 8, OR membership < 12 AND net growth < 3 (8-member floor: #3446, from 2026-11-30) |
| **Thriving**              | Membership requirement met AND DCP checkpoint met AND CSP submitted                            |
| **Vulnerable**            | Any requirement not met (but not intervention required)                                        |

### 5.2 Membership Requirement for Thriving

A club meets the membership requirement if:

- Membership ≥ 20, OR
- Net growth ≥ 3

### 5.3 DCP Checkpoint by Month

> **Provenance:** Toastmasters International publishes no official monthly DCP pacing —
> this table is a Toast Stats product heuristic (origin: club-health-classification spec,
> 2026-01-08). **Operator ruling 2026-06-09 (#1122):** the implementation's table
> (below) is canonical. An earlier revision of this document showed October = 1 and
> December = 2, which matched no reviewed spec or implementation; empirically (PY 2025-26,
> D61 + D86) those values passed 84–94% of clubs that did NOT finish Distinguished —
> no early-warning signal — while the canonical values pass 79–89% of eventually-
> distinguished clubs and only 31–48% of the rest. Implemented by
> `packages/analytics-core/src/analytics/AnalyticsUtils.ts::getDCPCheckpoint`.

| Month     | Minimum DCP Goals  |
| --------- | ------------------ |
| July      | 0 (administrative) |
| August    | 0                  |
| September | 1                  |
| October   | 2                  |
| November  | 2                  |
| December  | 3                  |
| January   | 3                  |
| February  | 4                  |
| March     | 4                  |
| April     | 5                  |
| May       | 5                  |
| June      | 5                  |

---

## 6. Distinguished Area Program (DAP)

### 6.1 Eligibility Gate

An Area is eligible for recognition **only if** the Area Director has completed and submitted Club Visit Reports meeting the following thresholds:

- **Round 1 (by November 30):** ≥ 75% of the Area's club base must have a submitted first-round visit report ("Nov Visit award" = 1 in CSV)
- **Round 2 (by May 31):** ≥ 75% of the Area's club base must have a submitted second-round visit report ("May Visit award" = 1 in CSV)

As a general rule, Area Directors are required to make **at least two club visits per club per year** (one per round), although they are highly encouraged to visit each club once per quarter.

**Data source:** The club-performance CSV columns "Nov Visit award" and "May Visit award" indicate per-club visit completion for each round. The threshold is 75% of the Area's club base, not 100%.

**Source:** DRP p. 10, Rev. 07/2026: Areas must submit the Area Director's Club Visit Report "for 75% of their club base" for first-round visits by November 30 and second-round visits by May 31. Visits per club: DRP p. 10, "at least twice a year", with four a year recommended. Also DRP p. 5 (Program at a Glance). Areas with a club base of at least four are contenders (DRP p. 10).

**Eligibility states:**

- **Eligible**: Both rounds meet the 75% threshold
- **Partial**: Only one round meets the threshold (or both below)
- **Pre-deadline**: Before Nov 30 (Round 1) or May 31 (Round 2), the round is pending

### 6.2 Club Base Requirement (No Net Loss)

- **No net club loss**: paid clubs ≥ the Area's club base (club base = paid clubs as of July 1).
- Distinguished-club counts are measured against the **club base**, not against paid clubs.

**Source:** DRP p. 10, Rev. 07/2026: "Areas must have no net club loss." Club base, DRP p. 5: "paid clubs assigned to an Area, Division, or District as of July 1".

### 6.3 Recognition Levels

Distinguished clubs are counted as a percentage of the Area's **club base**, rounded up
(`Math.ceil(base × pct)` — "at least X%"). All levels also require the §6.1 club-visit gate
(75% per round).

| Level                          | Distinguished Clubs (of club base) | Paid Clubs                  |
| ------------------------------ | ---------------------------------- | --------------------------- |
| Distinguished Area             | ≥ 50%                              | ≥ base (no net loss)        |
| Select Distinguished Area      | ≥ 50% + 1                          | ≥ base                      |
| President's Distinguished Area | ≥ 50% + 1                          | ≥ base + 1 (net growth ≥ 1) |

**Source:** DRP (Item 1490, Rev. 07/2026), Distinguished Area Program, p. 10 (table "Recognition
Earned"): "at least 50% of the Area's club base plus one" for Select, plus "a net club growth of one"
for President's. Also p. 5. Implemented by `frontend/src/utils/divisionStatus.ts::calculateAreaStatus` +
`areaGapAnalysis.ts`. The earlier "% of _paid_ clubs, 50/75/100" model was a legacy
misreading corrected in #799.

---

## 7. Distinguished Division Program (DDP)

### 7.1 Eligibility Gate

A Division qualifies for the DDP when it has **no net club loss** (paid clubs ≥ club base)
and **≥ 4 areas**. Division recognition is based on the division's distinguished **clubs**
and its paid-club growth — **NOT** on distinguished areas. Area club visits are NOT a DDP
qualifying requirement: visits gate Area Distinguished status (§6.1), but visit completion is
not an independent DDP gate.

### 7.2 Paid Clubs Requirement (No Net Loss + Growth)

The paid-club requirement rises by level (relative to club base = paid clubs as of July 1):

- **Distinguished**: no net club loss (paid clubs ≥ club base)
- **Select**: paid clubs ≥ club base + 1 (net growth of one)
- **President's**: paid clubs ≥ club base + 2 (net growth of two)

### 7.3 Recognition Levels

Distinguished clubs are counted as a percentage of the Division's **club base**, rounded up
(`Math.ceil(base × pct)`).

| Level                              | Distinguished Clubs (of club base) | Paid Clubs (net growth) |
| ---------------------------------- | ---------------------------------- | ----------------------- |
| Distinguished Division             | ≥ 45%                              | ≥ base                  |
| Select Distinguished Division      | ≥ 50%                              | ≥ base + 1              |
| President's Distinguished Division | ≥ 55%                              | ≥ base + 2              |

**Source:** DRP (Item 1490, Rev. 07/2026), Distinguished Division Program, p. 13: "at least 45% of
the Division's club base" (Distinguished), "50%" plus "net growth of one club" (Select), "55%" plus
"growth of two clubs" (President's); qualifying requirement "no net club loss"; "at least four Areas"
are contenders. Also p. 5. This is the model implemented by `frontend/src/utils/divisionGapAnalysis.ts` (the
verified recognition source of truth) and it reproduces the official TI dashboard. The earlier
"≥ 85% paid _areas_, % of distinguished _areas_ 50/75/100" model was a legacy interpretation
removed in #799 — see `docs/investigations/798-division-recognition-thresholds.md`.

---

## 8. Coach Eligibility Rules

### 8.1 Club Coach Assignment

- Clubs may be assigned a Club Coach when experiencing difficulties
- Coach eligibility requires completion of Club Coach training
- Coaches work with clubs to improve membership and goal achievement

### 8.2 Coach Impact on Recognition

- Coach assignment does not directly affect Distinguished status
- Coach effectiveness is measured by club improvement metrics

---

## 9. Legacy PDF to Current Rules Mapping

This section documents differences between legacy report assumptions and current official rules.

| Legacy PDF Assumption                 | Current Official Rule                                                                                                              | Application Rule                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| No CSP requirement                    | CSP required for Distinguished (2025-2026+)                                                                                        | Check CSP field; default true for historical data                                      |
| Distinguished valid year-round        | TI marks clubs Distinguished or better from April 1; the result is final at June 30 (§3.4)                                         | Apply April 1 cutoff for recognition                                                   |
| Fixed membership thresholds           | Net growth alternative allowed                                                                                                     | Check both membership AND net growth                                                   |
| No club visit requirement for DAP     | Club visits required for DAP eligibility                                                                                           | Mark eligibility "Unknown" when data unavailable                                       |
| Simple percentage calculations        | District **% Distinguished** ranking uses paid club base as denominator                                                            | Applies to the district ranking metric only (see Lesson 60)                            |
| Division recognition by area %        | DDP recognition counts distinguished **clubs** as % of division club base (45/50/55), NOT distinguished _areas_ as % of paid areas | Use `divisionGapAnalysis.ts`; the area-% model was removed in #799                     |
| Area/Division recognition denominator | Area & Division recognition tiers count distinguished clubs against the **club base**                                              | Do not reuse the district ranking's paid-club-base denominator for area/division tiers |
| No Smedley level mentioned            | Smedley Distinguished exists (10 goals + 25 members); it is not the Smedley Award (§3.5)                                           | Include Smedley Distinguished in all calculations                                      |

---

## 10. Data Field Mapping

### 10.1 Dashboard CSV Fields

| Concept              | Primary Field               | Alternative Fields                   |
| -------------------- | --------------------------- | ------------------------------------ |
| Club ID              | `Club Number`               | `Club ID`, `ClubID`                  |
| Membership           | `Active Members`            | `Membership`, `Active Membership`    |
| DCP Goals            | `Goals Met`                 | —                                    |
| Club Status          | `Club Status`               | `Status`                             |
| Distinguished Status | `Club Distinguished Status` | —                                    |
| Membership Base      | `Mem. Base`                 | —                                    |
| CSP Status           | `CSP`                       | `Club Success Plan`, `CSP Submitted` |
| Division             | `Division`                  | `Div`                                |
| Area                 | `Area`                      | —                                    |

### 10.2 Goal-Specific Fields

| Goal | Field Name                                                                 | Threshold             |
| ---- | -------------------------------------------------------------------------- | --------------------- |
| 1    | `Level 1s`                                                                 | ≥ 4                   |
| 2    | `Level 2s or EOM` (was `Level 2s`)                                         | ≥ 2                   |
| 3    | `Add. Level 2s or EOM` (was `Add. Level 2s`)                               | ≥ 2 (with Goal 2 met) |
| 4    | `Level 3s`                                                                 | ≥ 2                   |
| 5    | `Level 4s, Path Completions, or DTM Awards`                                | ≥ 1                   |
| 6    | `Add. Level 4s, Path Completions, or DTM award`                            | ≥ 1 (with Goal 5 met) |
| 7    | `New Members`                                                              | ≥ 4                   |
| 8    | `Add. New Members`                                                         | ≥ 4 (with Goal 7 met) |
| 9    | `Off. Trained Round 1` + `Off. Trained Round 2`                            | ≥ 4 each              |
| 10   | `Off. List On Time` + (`Mem. dues on time Oct` OR `Mem. dues on time Apr`) | ≥ 1 each              |

**Goals 2-3, PY 2026-27 onward (#1399):** TI added Online Meeting Mastery
("EOM") completions as an alternative way to satisfy these goals and renamed
both columns accordingly. The column is a **single combined count** — TI does
not split Level 2 awards from EOM completions — so neither can we. Both the old
and new header names resolve as first-match-wins aliases in
`packages/analytics-core/src/analytics/dcpGoalDefinitions.ts`, since historical
snapshots keep the old names.

### 10.3 Education-column header eras (#1539)

Goals 5-6 have been spelled three ways. Swept 2026-09-09 over all 182 snapshot
dates published on `cdn.taverns.red`, the goal columns change at exactly three
dates and are identical across districts at each of them (the full header set
is not — Find-a-Club enrichment columns vary by district from 2026-06-10):

| Snapshot dates          | Goal 5 header                               | Goal 6 header                                   |
| ----------------------- | ------------------------------------------- | ----------------------------------------------- |
| 2017-01-31 → 2020-06-30 | `Level 4s`                                  | none — see below                                |
| 2020-07-31 → 2025-06-30 | `Level 4s, Level 5s, or DTM award`          | `Add. Level 4s, Level 5s, or DTM award`         |
| 2025-07-31 → 2026-06-30 | `Level 4s, Path Completions, or DTM Awards` | `Add. Level 4s, Path Completions, or DTM award` |
| 2026-07-26 → now        | unchanged from the row above                | unchanged from the row above                    |

The middle era carried no alias until #1539. Because `hasDcpGoalColumns` spans
all ten goals (§10.2, #1399), that suppressed `dcpGoalsAchieved` for **every
club in every district across PY 2020-21 … 2024-25** — roughly 1.0M club-date
records over 60 archived snapshot dates. Nothing false was published: the guard
degraded to `undefined` rather than to a phantom zero, so the data was
unreachable, not wrong.

**The pre-2020-07 era is deliberately left unresolvable.** Those exports run the
Pathways _transition_ DCP: they carry the traditional-education columns (`CCs`,
`Add. CCs`, `ACs`, `Add. ACs`, `CL/AL/DTMs`, `Add. CL/AL/DTMs`) alongside
`Level 1s`–`Level 5s`, and TI scored each goal as either-route. There is no
additional-Level-4 column, and no ten-goal reading of that era agrees with TI's
own `Goals Met` (measured on D61 2020-06-30: 123 of 202 clubs diverge under the
closest mapping, against 4 of 170 for the middle era — and those four are a
goal-9 officer-training divergence unrelated to the education columns).
`missingDcpGoalHeaders` must keep returning `[6]` there.

**Backfill.** The aliases change how a snapshot is _transformed_, not what is
stored, so the already-published archive does not gain `dcpGoalsAchieved` until
the affected snapshot dates are re-transformed and republished. New collections
carry the field from the first run after this ships; the 2020-07-31 → 2025-06-30
dates carry it only after a republish of those dates.

**The next rename** is caught by `suspectedDcpGoalHeaderRenames`, which names
the offending header at error level from `DataTransformer` instead of leaving a
reader to notice that "some goals have no recognised header" changed meaning.

---

## 11. Calculation Precedence

When calculating recognition status, apply rules in this order:

1. **Eligibility Gates**: Check club visits (if data available — §6.1, 75% per round)
2. **No Net Loss**: Verify paid clubs ≥ the unit's **club base** (paid clubs as of July 1), plus the per-level paid-club growth (§6.2 / §7.2)
3. **Distinguished Calculation**: Count distinguished **clubs** as a percentage of the **club base**, rounded up (`Math.ceil(base × pct)`) — DAP 50/50+1, DDP 45/50/55 (§6.3 / §7.3). **Not** "paid units." (The district-ranking `% Distinguished` _metric_ is a separate calculation that uses the **paid club base** as its denominator — Lesson 60, §9 — and must not be conflated with these recognition tiers.)
4. **Recognition Level**: Assign the highest level for which all criteria are met

---

## 12. Implementation Requirements

1. **CSP Check**: Always check CSP status for 2025-2026+ data
2. **Recognition Denominator**: DAP/DDP recognition percentages count distinguished **clubs** against the **club base** (paid clubs as of July 1), per §6.3/§7.3 — corrected in #799. The legacy "paid units only" denominator is wrong for recognition tiers. (Separately, the district-ranking `% Distinguished` metric uses the **paid club base** — Lesson 60, §9; it is not a recognition tier.)
3. **Eligibility First**: Evaluate eligibility gates before scoring metrics
4. **Highest Level**: Recognition level is the highest level for which ALL criteria are met
5. **Unknown Handling**: When eligibility cannot be determined, mark as "Unknown"
6. **April 1 Cutoff**: Clubs are marked Distinguished or better from April 1 onwards (TI practice, §3.4); the result is final at June 30

---

## 13. District Recognition Program

**Source:** Item 1490, Rev. 07/2026 (was Rev. 04/2025 before #2869). Pages below are the printed page numbers.

### 13.1 Prerequisites (Hard Gates)

All four Distinguished District tiers require these prerequisites:

- **District Success Plan** submitted by September 30
- **85% of Division/Area Directors trained** (training report submitted)
- **Market Analysis Plan** submitted by September 30
- **Communication Plan** submitted by September 30
- **2+ Region Advisor meetings** by May 31

**Sources (DRP, Rev. 07/2026):** p. 15 lists the first four: "showing that 85% of Division and Area Directors were trained", then the District Success Plan, Market Analysis Plan and Communication Plan, all by September 30. The Region Advisor meetings are on p. 5 only: "with their Region Advisor by May 31" (at least two meetings). Note that p. 15 says "five qualifying requirements" but numbers four, so the fifth is stated only on p. 5.

**Data source:** All Districts Summary CSV columns: `DSP`, `Training`, `Market Analysis`, `Communication Plan`, `Region Advisor Visit` (Y/N values)

### 13.2 Distinguished District Tiers

| Tier                      | No Net Club Loss | Payments Growth | Club Growth | % Distinguished |
| ------------------------- | :--------------: | :-------------: | :---------: | :-------------: |
| Distinguished             |     Required     |       ≥1%       |     ≥1%     |      ≥45%       |
| Select Distinguished      |   Net +1 club    |       ≥3%       |     ≥3%     |      ≥50%       |
| President's Distinguished |        —         |       ≥5%       |     ≥5%     |      ≥55%       |
| Smedley Distinguished     |        —         |       ≥8%       |     ≥8%     |      ≥60%       |

**Sources (DRP, Rev. 07/2026):** p. 15 table, "1% net membership payments growth, 1% net club growth" with 45% of club base (Distinguished); 3% and 50% (Select); 5% and 55% (President's); 8% and 60% (Smedley Distinguished). Same figures on p. 5. The "No Net Club Loss" column above (Required for Distinguished, "Net +1 club" for Select) is **source not found** in Rev. 07/2026 p. 5 or p. 15, which state only the growth percentages; it was not changed.

Smedley Distinguished has existed at district level since **2018-19** (it is NOT new
for 2025-2026 — a prior revision of this doc and #329 said otherwise). What changed in
2025-2026: the symmetric 8%/8% growth ladder (club growth was 5% under Rev. 12/2022)
and %-distinguished 55%→60%, alongside every tier's %-distinguished rising 5 points.
For pre-2025-26 tier requirements see §13.3.

### 13.3 Historical District Recognition requirements (2016-17 → 2024-25)

Authoritative per-era table (sourced from Item 1490 revisions and verified by
back-solving TI's frozen dashboard goal numbers — see
[`docs/investigations/1116-historical-drp-rules.md`](investigations/1116-historical-drp-rules.md)):

| Era               | Tiers         | Payments growth | Club requirement              | % Distinguished (of club base) | Prerequisites       |
| ----------------- | ------------- | --------------- | ----------------------------- | ------------------------------ | ------------------- |
| 2016-17 → 2017-18 | D/S/P         | 3/5/8%          | 3/5/8%                        | 40/45/50                       | DSP + Training only |
| 2018-19 → 2021-22 | D/S/P/Smedley | 1.5/3/5/8%      | 1.5/3/5/8%                    | 40/45/50/55                    | DSP + Training only |
| 2022-23 → 2024-25 | D/S/P/Smedley | 1/3/5/8%        | no-net-loss / net+1 / 3% / 5% | 40/45/50/55                    | DSP + Training only |

Implemented by `DistinguishedDistrictCalculator.rulesetForProgramYear` (#1116 item 5).
A prerequisite required by a year's rules but unknowable from the data yields tier
**Unknown** (§12.5), never a silent NotDistinguished.

### 13.4 Competitive Awards (Top 3 Globally)

DRP Rev. 07/2026 calls these the "District Top 3 Awards" (pp. 16–17). It lists four:

- **President's Extension Award:** Top 3 districts by net club growth. DRP p. 17: "the largest net club growth during the program year".
- **President's 20-Plus Award:** Top 3 districts by % of active clubs with 20+ paid members. DRP p. 16: "20 or more paid members at year-end".
- **District Club Retention Award:** Top 3 districts retaining 90%+ paid clubs. DRP p. 17: "at least 90% of their paid club base".
- **President's Membership Retention Award** (new in our doc, #2869): Top 3 districts by membership retention rate. DRP p. 17: "the highest membership retention rate at year-end". TI doesn't publish the formula, so Toast Stats publishes its own estimate, labelled as one; `/methodology` §12 gives the formula (#1614).

### 13.5 Threshold Awards

- **District Leadership Excellence Award:** 3+ consecutive years Distinguished (any tier). DRP p. 16 ("District Excellence Awards"): "Distinguished for three or more consecutive years".
- **District Club Strength Award** (10%+ growth in average club size, Total Membership / Active Clubs, year-over-year): **not listed in DRP Rev. 07/2026** (pp. 16–17, which name the awards above). Verified in #2907: Rev. 04/2025 lists it under District Excellence Awards ("increased in average club size by 10% or more"; [archive](https://web.archive.org/web/20250907091655/https://content.toastmasters.org/image/upload/1490-district-recognition-program.pdf)). Rev. 03/2026 removes that sentence and leaves the rest of the section unchanged ([archive](https://web.archive.org/web/20260602091114/https://content.toastmasters.org/image/upload/1490-district-recognition-program.pdf)); Rev. 07/2026 matches 03/2026. Toast Stats therefore shows the award for past program years only (through 2024-2025) and not for 2025-26 or later; the cut-off lives in one place (`clubStrengthAward.ts`, #2907).

### 13.6 Officer Awards (District Excellence Awards)

Named "District Excellence Awards" on DRP p. 16, Rev. 07/2026. DRP p. 16: "All of these awards are presented" at the Toastmasters International Convention. That sentence also covers the District Leadership Excellence Award (§13.5), which sits under the same heading.

- **District Program Quality Award** (was "Excellence in Education & Training Award" in this document): for the Program Quality Director in districts that train 85% of Area and Division Directors and meet Distinguished goals in number of Distinguished clubs. DRP p. 16: "receive the District Program Quality Award".
- **District Club Growth Award** (was "Excellence in Club Growth Award"): for the Club Growth Director in districts that meet Distinguished goals in club and membership payments growth. DRP p. 16: "receive the District Club Growth Award".

Do not confuse the District Club Growth Award with the District Club Growth Achievement in §13.7, which is a separate August 2026 announcement.

### 13.7 District Club Growth Achievement (2026-2027 and later)

A twelfth district award type, announced by Toastmasters International in August 2026. The announcement is the entire published spec; everything TI states is quoted here verbatim:

> To recognize Districts that reach important club-growth milestones early, Toastmasters International is introducing the **District Club Growth Achievement**.
> This new achievement celebrates Districts that reach key club charter milestones by **September 30** and **March 31**.
> **How to Qualify**
> **September 30 Milestones** — Charter 3 or 5 new clubs
> **March 31 Milestones** — Charter 3, 5, or 10 new clubs

The District Club Growth Achievement is **not in Item 1490 Rev. 07/2026** (text searched for "Growth Achievement" and "milestone"; no match). That is not evidence against it: the August 2026 announcement above remains the only source, and no later TI document was found.

**Assumptions (operator rulings, #1473 — NOT stated by TI):**

| Ref | Assumption                                                                                                                                                                    | Falsified by                                                                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A1  | Effective **PY 2026-2027**; first checkpoint 2026-09-30. Earlier program years are **not applicable**, never "not earned"                                                     | Any TI publication dating the program differently, or listing 2025-26 recipients |
| A2  | Counts are **cumulative from July 1**; the March 31 count **includes** the clubs already counted on September 30                                                              | TI counting Oct 1 – Mar 31 as a separate window                                  |
| A3  | 3 / 5 / 10 are **tiers** within a checkpoint — a district holds the **highest** one reached                                                                                   | TI describing them as separate badges or one combined award                      |
| A4  | A club that charters and is later suspended still counts. Inert in practice: suspension requires more payment periods than a single program year contains, so it cannot occur | TI publishing a recipient list that excludes such a club                         |

**Data source:** `newCharteredClubs` on each district's rankings row — clubs whose `Charter Date/Suspend Date` charter date falls on or after July 1 of the program year (`TransformService`, `parseCharterDateFromStatusField`).

**Checkpoint semantics.** A checkpoint verdict is read from **that date's own rankings snapshot**, never recomputed from current data. A district's charter count can **fall** mid-year without any charter being revoked: the global total across all districts is strictly monotonic (measured over PY 2025-26: 81 → 638, never decreasing), while individual districts decrease when a club chartered this year **moves between districts** and its charter credit follows it. Recomputing from today's numbers would let an April transfer erase a September 30 achievement.

**Implementation:** `frontend/src/utils/clubGrowthAchievement.ts` (#1474). Registry entry `CLUB_GROWTH_RECOGNITION` in `frontend/src/components/recognition/recognitionRegistry.tsx` (#1537).

---

## 14. Version History

| Version | Date          | Changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.0     | January 2026  | Initial canonical rules reference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 1.1     | February 2026 | Added membership dues payment schedule (§4.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 1.2     | April 2026    | Added §13 District Recognition Program (all 11 award types)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 1.3     | May 2026      | Corrected §6 (DAP) and §7 (DDP) to the manual (item 1490) model — distinguished **clubs** as % of **club base** (DAP 50/50+1, DDP 45/50/55) + paid-club growth; removed the legacy area-%/paid-% recognition model; clarified §9 recognition denominators (#799)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 1.4     | June 2026     | §5.3 corrected to the canonical (implemented) checkpoint table — October 2 (was 1), December 3 (was 2) — per operator ruling on #1122: no official TI monthly pacing exists; the implementation matched the original club-health spec and empirically discriminates, the doc's earlier values did not (audit 2026-06-09, H1)                                                                                                                                                                                                                                                                                                                                                                                         |
| 1.5     | June 2026     | Added §13.3 historical DRP requirements (2016-17→2024-25, per-era, dashboard-verified — investigation 1116); corrected §13.2 (Smedley exists at district level since 2018-19, not new in 2025-26); renumbered §13.4-13.6 (#1116 item 5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 1.6     | June 2026     | Aligned §11 (Calculation Precedence), §12 (Implementation Requirements), and §15 (Final Rules) with the v1.3 #799 correction — DAP/DDP recognition counts distinguished **clubs** against the **club base**, not "paid units"; clarified that the separate district-ranking % Distinguished metric still uses the paid club base (§9, Lesson 60). Removes the self-contradiction the 2026-06-09 audit flagged (#1108)                                                                                                                                                                                                                                                                                                |
| 1.7     | August 2026   | Added §13.7 District Club Growth Achievement — TI's new Sep 30 / Mar 31 club-charter milestones, effective PY 2026-27 (announcement quoted verbatim; assumptions A1–A4 labelled as operator rulings, #1473/#1474); records that a district's charter count can fall mid-year through inter-district club moves, so each checkpoint is judged on that date's own snapshot                                                                                                                                                                                                                                                                                                                                             |
| 1.8     | November 2026 | Re-checked against Item 1490 Rev. 07/2026 and the District Leadership Handbook Rev. 03/2026 (#2869): added §0 sources and citation convention; cited document, revision, page and quote for each TI rule; marked gaps "source not found"; §3.4 keeps the 1 April rule as TI practice (marked from April 1, final at June 30; dashboard guide, DLH p. 18, DRP p. 9, Ron 2026-11-15); added §3.5 (Smedley Distinguished vs Smedley Award); §13 renamed the officer awards to District Program Quality Award and District Club Growth Award, added the President's Membership Retention Award, and flagged the District Club Strength Award as not listed in Rev. 07/2026. No UI copy changed; follow-ups are on #2869. |
| 1.9     | November 2026 | §4.3 and §5.1: Intervention Required adds an 8-member floor, whatever the net growth (Ron, 2026-11-30, #3446). Toast Stats' own rule, not a TI one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

---

## 15. Final Rules

> **CSP submission is required for Distinguished status (2025-2026+).**  
> **DAP/DDP recognition counts distinguished _clubs_ against the _club base_ (§6.3/§7.3); the district-ranking % Distinguished _metric_ uses the _paid club base_ (§9, Lesson 60).**  
> **Eligibility gates are hard blockers.**  
> **Recognition levels are ordinal and mutually exclusive.**  
> **When in doubt, defer to current Toastmasters International official rules.**
