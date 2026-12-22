# fac-carry-forward-d61-2026-10-09 — an enriched snapshot (#2237)

`district_61.json` follows the shape of a published district snapshot, cut to
three clubs. The club numbers, addresses, points and contact values in it are
made up. Club names and websites are public and are kept.

- `9916` and `9918`: matched by the next day's Find-A-Club merge, so their
  `clubs[]` and `clubPerformance[]` rows carry the FAC fields. The
  `clubPerformance` ids are zero-padded (`00009916`), the `clubs[]` ids are
  not: the carry-forward joins them through `normalizeClubId`.
- `28678196`: in the snapshot but not in FAC (snapshot-only), so no FAC field.

`divisionPerformance` / `districtPerformance` are kept for the same clubs,
`divisions` / `areas` cut to one entry each, `prospectiveClubs` to two. The file
holds no email or phone (#2026).
