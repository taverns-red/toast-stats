# Club format wording (#2770)

## Shape of `club-format-cases.json`

The file is a bare array, so the conventions live here.

- `weeksOfMonth: number[]` on an entry. Positive numbers count weeks from the
  start of the month (1 to 5). Negative numbers count from the end: -1 is the
  last week, -2 the second-to-last. "Last two Tuesdays" is `[-2, -1]`; "1st and
  3rd" is `[1, 3]`.
- `months: number[]` on an entry, ascending, 1 to 12. Present only when the
  club's text names the months ("de septembre à mai" is `[1,2,3,4,5,9,10,11,12]`,
  the months the club meets). A season word alone ("summer", "été") leaves
  `months` out, because the season depends on the hemisphere. The club's word
  stays in `label` ("Online in summer"), for display only.
- `mode` is in-person, online, hybrid or none. `cadence` is weekly or biweekly.

Shared with Toast Stats (toast-stats#3458). Text shown next to a club's meeting
format. Canadian spelling in both languages. Placeholders in angle brackets are
filled by the page.

## "Listed wrong?" note

The club's own words decide how we label it. To fix a listing, update your club's
meeting location in Club Central, using exactly one of the lines below. The change
shows here within a day. The parser reads the English and the French forms.

### English

> **Listed wrong?** Update your club's meeting location in Toastmasters Club
> Central and write exactly one of these: "Online only", "Hybrid: <place>" or
> "In person: <place>". The change shows here within a day.

### French (Canada)

> **Mal indiqué?** Modifiez le lieu de réunion de votre club dans Club Central de
> Toastmasters et écrivez exactement l'une de ces mentions : « En ligne
> seulement », « Hybride : <lieu> » ou « En personne : <lieu> ». Le changement
> s'affiche ici d'ici un jour.

## Format unknown: "contact the club"

Shown where the format label would be, when the listing does not say how the club
meets. A club that names a meeting place still gets its map pin.

### English

> **Format not listed.** Contact the club to find out whether it meets online, in
> person or both.

### French (Canada)

> **Format non indiqué.** Communiquez avec le club pour savoir s'il se réunit en
> ligne, en personne ou les deux.

## Format unknown, and the listing allows virtual attendance

Shown instead of the text above when `virtualAttendance` is true and the club
names a place.

### English

> This club lists a meeting place, and its listing says you can also attend
> online. Ask the club how.

### French (Canada)

> Ce club indique un lieu de réunion, et sa fiche précise qu'on peut aussi
> assister aux réunions en ligne. Demandez au club comment faire.
