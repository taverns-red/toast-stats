# fac-d61-2026-10-12 — recorded Find-A-Club meeting vocabulary (#1789)

`meeting-vocabulary.json` holds `MeetingDay`, `MeetingTime`, `Location` and
`AllowsVirtualAttendance` rows in the shape of a Find-A-Club response. Club ids,
names and every other field are omitted. In the free text, building numbers,
street names, and venue names beside a room, floor, suite or street are made up.
Other venue names are kept. Contact and access data use placeholders:

- emails → `club-contact@example.org`
- phone numbers → `555-0100`
- online meeting links → `https://us02web.zoom.us/j/00000000000?pwd=PLACEHOLDER`
- other URLs → `https://example.toastmastersclubs.org/`

So the fixture exercises the scrubber on realistic positions and punctuation
without carrying anyone's contact details or a working meeting link.
