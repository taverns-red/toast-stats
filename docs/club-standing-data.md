# Club standing data file

A JSON file with the "Where this club stands" figures and ranks for every Toastmasters club worldwide, updated daily. It is for other club tools that want to show a club's standing without working out the ranks themselves.

The same figures and ranks appear on each club's page at [ts.taverns.red](https://ts.taverns.red). If you use the file, please credit Toast Stats with a link to <https://ts.taverns.red>.

## What this is, and what it is not

Toast Stats computes these ranks from the district performance data on the Toastmasters International (TI) dashboards. They are not official Toastmasters International figures. "Membership kept" is our own measure, not a TI renewal rate.

## How to pull it

Two requests. Read the pointer, then fetch the file it names.

1. `GET https://cdn.taverns.red/v1/club-standing-latest.json`

   ```json
   {
     "_format": { "version": "1.0.0", "type": "club-standing-latest" },
     "date": "2026-12-15",
     "path": "snapshots/2026-12-15/club-standing.json",
     "generatedAt": "2026-12-16T10:07:34.650Z"
   }
   ```

2. `GET https://cdn.taverns.red/<path>`, using the `path` from step 1. For the example above: `https://cdn.taverns.red/snapshots/2026-12-15/club-standing.json`.

Do not guess the date. The pointer names the newest date whose file was written. `v1/latest.json` names the newest snapshot date, but that date can be published without a club-standing file if the run that built it had a problem. If a fetch of the file returns 404 (for example, a run is mid-publish), try again on your next pull.

Pulling once a week is plenty. Send `Accept-Encoding: gzip`: the full file is about 18 MB as plain text and about 1 MB compressed (our estimate, from a test file with 14,600 clubs; the first published file will confirm it). Files are cached for up to an hour and the pointer for five minutes, so a pull right after a run may return the previous day.

Older files stay at their own dates (`snapshots/<date>/club-standing.json`). A field added later is absent from files written before it was added.

## When it updates

The data pipeline runs daily at 5:00 a.m. America/Toronto and takes about 30 minutes. The figures are TI's as of the snapshot date in `date`. Read `date`, not `generatedAt`, to know how current they are.

## Fields

Top level:

| Field           | Meaning                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_format`       | `{ "version": "1.0.0", "type": "club-standing" }`                                                                                                           |
| `schemaVersion` | Whole number, 1 today. Goes up whenever we add a field. This is the number to check. `_format.version` is the envelope's own version and does not track it. |
| `date`          | The snapshot date the figures are as of (`YYYY-MM-DD`).                                                                                                     |
| `generatedAt`   | When the file was built (ISO 8601, UTC).                                                                                                                    |
| `clubs`         | An object keyed by club number (no leading zeros, for example `"3045"`).                                                                                    |

Each club in `clubs`:

| Field                        | Meaning                                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `clubNumber`                 | The club number, as text. Same as the key.                                                                     |
| `clubName`                   | The club's name as TI lists it.                                                                                |
| `districtId`                 | The district, for example `"61"`. `"U"` is undistricted clubs.                                                 |
| `divisionId`, `areaId`       | The club's division and area. Empty text when TI has none.                                                     |
| `divisionLabel`, `areaLabel` | How the club page names them: `"Division A"`, `"Area 01"`. Plain `"Division"` or `"Area"` when there is no id. |
| `standing`                   | Four measures, below.                                                                                          |

Measures in `standing`: `membershipKept`, `netGrowth`, `levelAwards`, `members`.

| Measure          | What it is                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `membershipKept` | Active members as a share of the club's July 1 membership base, in whole percent. It can pass 100.    |
| `netGrowth`      | Active members minus the July 1 base.                                                                 |
| `levelAwards`    | Level awards the club has earned this program year (the six education award columns, added together). |
| `members`        | Active members on the snapshot date.                                                                  |

Each measure holds:

| Field                          | Meaning                                                              |
| ------------------------------ | -------------------------------------------------------------------- |
| `value`                        | The club's figure. `null` if it has none.                            |
| `area`, `division`, `district` | The club's place among clubs in that group, or `null`. See below.    |
| `worldwide`                    | The club's standing among all clubs worldwide, or `null`. See below. |

A place, in `area`, `division` and `district`:

| Field  | Meaning                                                                            |
| ------ | ---------------------------------------------------------------------------------- |
| `rank` | 1 plus the number of clubs in the group with a higher figure.                      |
| `of`   | Clubs in the group that have a figure, this club included.                         |
| `tied` | `true` if another club in the group has the same figure. Tied clubs share a place. |

The worldwide standing, in `worldwide`:

| Field             | Meaning                                                                          |
| ----------------- | -------------------------------------------------------------------------------- |
| `label`           | The wording the club page shows: `"Top 20%"`, `"Ahead of 60%"` or `"Bottom 3%"`. |
| `topPercent`      | Share of clubs at or above this club, rounded up, counting the club itself.      |
| `aheadPercent`    | `100 - topPercent`: the share strictly below.                                    |
| `samePercent`     | Share of clubs with exactly this club's figure, rounded up.                      |
| `clubsWithFigure` | Clubs worldwide that have a figure for this measure.                             |

Worldwide is a share, not a place, because a club is never numbered among about 14,600.

## Missing clubs and null values

- A club that is not in `clubs` was not in TI's district data for that date, or its district's data was not available that day. Do not read a missing club as a bad score.
- `value: null` means TI gave no figure. For example, a club chartered this year has a July 1 base of 0, so its `membershipKept` is null. Its `netGrowth` is not: it equals the club's member count. Clubs without a figure are left out of every group and are never ranked as 0.
- `area` or `division` is `null` when the club has no area or division id, or no figure.
- `district` is `null` only when the club has no figure.
- `worldwide` is `null` when the club has no figure, or when the worldwide spread for that measure is missing or empty that day.

## Changes to the file

Fields are only added. We will not remove or rename a field, or change its type. Every addition raises `schemaVersion`. Ignore fields you do not know, so a new field never breaks your reader.

## What the file leaves out

Each club is a number, a name and its place in the district. The file has no street address, meeting location, email, phone, website or person's name.
