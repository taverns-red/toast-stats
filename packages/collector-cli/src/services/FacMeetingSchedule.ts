/**
 * FacMeetingSchedule — the FAC `Location` scrubber and the
 * `meetingSchedule[]` parser (#1789).
 *
 * TI's Find-A-Club `MeetingDay`, `MeetingTime` and `Location` are free text
 * the club types itself, in English and French. The recorded D61 vocabulary
 * (fixtures/fac-d61-2026-10-12) ranges from "Tuesday" / "7:30 pm" to
 * "Wed.1st and 3rd in person (2nd online)" / "18h30 pm et 7:00 am".
 *
 * Two rules shape everything here:
 *
 * 1. Location is published as a public meeting place, but clubs also type
 *    phone numbers, emails, meeting links and passcodes into it. Those are
 *    removed before the text is written anywhere (Ron's rules: never
 *    email/phone, epic #1781; never a meeting link, #1879).
 * 2. The parser never guesses. A field it cannot read is left out (a bare
 *    "6:30" has no start time; "Twice a month" has no cadence), and text
 *    with no weekday yields no schedule at all, so consumers count the club
 *    as "unknown" (#1796). The raw day/time text stays on meetingDay /
 *    meetingTime.
 *
 * Pure functions; no I/O.
 */

import {
  clubMeetingFormat,
  replaceMeetingLinks,
  scrubPlaceText,
  stripLinks,
  stripMeetingCredentials,
  stripPhoneNumbers,
} from '@taverns-red/shared-contracts'
import type {
  ClubMeetingFormat,
  MeetingScheduleEntry,
  MeetingWeekday,
} from '@taverns-red/shared-contracts'

type MeetingMode = NonNullable<MeetingScheduleEntry['mode']>
type Cadence = NonNullable<MeetingScheduleEntry['cadence']>

/** Lower-case and strip diacritics ("Présentiel" → "presentiel"). */
function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/* ── Location scrubber ─────────────────────────────────────────────── */

/** A digit run that, with 7+ digits, is a phone number or meeting id. A
 *  run touching a letter ("23300 58th Ave") is a street number, not one. */
const DIGIT_RUN = /(?<!\w)\+?\(?\d[\d\s().-]*\d(?!\w)/g
/**
 * A contact instruction ("Contact Alex for link", "c/o …", "Wechat ID: …",
 * "(@handle)"). It is not a meeting place, and it is where clubs name a
 * person or a messaging handle, so the parenthetical, or else the whole
 * line, is dropped. Matched on folded text.
 */
const CONTACT_CUE =
  /\bcontact\w*|\bcall(?:ing)?\b|\be-?mail\w*|\bcourriel\b|\btext\b|\bwhats\s?app\b|\bwechat\b|\btelegram\b|\bskype\b|\bline id\b|\bc\/o\b|\battn\b|@\w|\btel\b|\bphone\b|\btelephone\b/
/** A contact label left dangling once its value is gone ("(TEL: )"). */
const DANGLING_LABEL =
  /\b(?:tel|tél|phone|ph|telephone|téléphone|e-?mail|courriel)\b\.?\s*:\s*(?=[)\]]|$)/gi

/** A handle, c/o, or messaging id: the line names someone, so it all goes. */
const PERSONAL_CUE =
  /@\w|\bc\/o\b|\battn\b|\b(?:wechat|whats\s?app|telegram|skype|line id)\b/
/** "Contact Alex", "call Sam": a contact verb followed by a capitalised
 *  word that is not "Us" / "Club" / "the" and so on. */
const CONTACT_VERB_THEN_WORD =
  /\b(?:contact|call|text|email|ask for)\s+([A-Z][a-z]+)/gi
const NOT_A_NAME = new Set([
  'us',
  'the',
  'club',
  'our',
  'for',
  'to',
  'via',
  'me',
  'officers',
  'club officers',
])

function namesSomeone(line: string): boolean {
  if (PERSONAL_CUE.test(fold(line))) return true
  for (const match of line.matchAll(CONTACT_VERB_THEN_WORD)) {
    const word = match[1] ?? ''
    if (/^[A-Z]/.test(word) && !NOT_A_NAME.has(word.toLowerCase())) {
      return true
    }
  }
  return false
}

function scrubLine(raw: string): string {
  const tagless = raw.replace(/<[^>]*>/g, ' ')
  // Emails, URLs with or without a scheme, meeting hosts, shorteners and
  // the "Zoom Link:" label in front of one (#1879, #2069).
  const linkless = stripLinks(tagless)
  if (namesSomeone(linkless)) return ''
  const line = linkless.replace(/\([^()]*\)/g, group =>
    CONTACT_CUE.test(fold(group)) ? ' ' : group
  )
  if (CONTACT_CUE.test(fold(line))) return ''
  return withoutAccess(line)
}

/**
 * Credentials, phone-like digit runs and dangling contact labels out;
 * separators tidied.
 */
function withoutAccess(line: string): string {
  // Meeting credentials and labelled or shaped phone numbers: the shared
  // place-text scrub's rules (#2157, #2167).
  return stripPhoneNumbers(stripMeetingCredentials(line))
    .replace(DIGIT_RUN, run => (run.replace(/\D/g, '').length >= 7 ? ' ' : run))
    .replace(DANGLING_LABEL, ' ')
    .replace(/\(\s*[,;:.-]*\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;])/g, '$1')
    .replace(/([,;])(?:\s*[,;])+/g, '$1')
    .replace(/^[\s,;:|-]+|[\s,;:|-]+$/g, '')
}

/**
 * FAC free text through the shared place-text scrub (#2069, #2157): links,
 * emails and meeting credentials removed. Used for MeetingDay, MeetingTime
 * and the address City, PrimaryRegion and PostalCode, which are free text
 * too (D02 club 7893475 typed its passcode into its City). Text with none
 * is returned verbatim. Undefined when nothing is left.
 */
export function scrubFacText(
  raw: string | null | undefined
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const text = scrubPlaceText(raw).trim()
  return text.length > 0 ? text : undefined
}

/**
 * The public meeting place from FAC `Location`: `<br>` becomes "\n";
 * contact instructions, emails, URLs, meeting hosts, credentials and phone
 * numbers are removed. Undefined when nothing public is left.
 */
export function scrubFacLocation(
  raw: string | null | undefined
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const lines = raw
    .split(/<br\s*\/?>/i)
    .map(scrubLine)
    .filter(line => line.length > 0)
  return lines.length > 0 ? lines.join('\n') : undefined
}

/* ── Meeting mode ──────────────────────────────────────────────────── */

const ONLINE_WORD =
  /\b(?:online|on-line|on line|virtual\w*|virtuel\w*|en ligne|zoom|teams|webex|google meet|visioconf\w*|a distance(?!\s+(?:de|of|from)\b)|remote)\b/
const HYBRID_WORD = /\bhybri\w*/
const IN_PERSON_WORD =
  /\bin[\s-]?person\b|\ben personne\b|\bpresentiel\w*|\ben presence\b|\ben salle\b/
const MODE_WORDS: [MeetingMode, string][] = [
  ['hybrid', HYBRID_WORD.source],
  ['in-person', IN_PERSON_WORD.source],
  ['online', ONLINE_WORD.source],
]
/** A mode word right after not/no/never/non/pas (de), with at most one
 *  connector between ("not on Zoom"), says how the club does NOT meet. It
 *  must sit right before the word, so "not only online" still counts as
 *  online. Enforced by the "negated location" and #3085 negation tests in
 *  FacMeetingSchedule.test.ts. */
const MODE_NEGATION =
  /\b(?:not|no|never|non|pas(?:\s+de)?|without|sans|aucune?)(?:\s+longer)?(?:\s+(?:meet(?:s|ing|ings)?|held|reunions?|rencontres?))?\s+(?:(?:en|on|via|by|over|sur|par)\s+)?$/

const REMOTE_PHRASE = String.raw`(?:remote attendance|(?:participation|assistance) a distance)`
/** "Aucune participation à distance", "Zoom not available": the word in it
 *  is not a way of meeting, and the flag does not count. Tested by
 *  "declined remote attendance is not an online word". */
const DECLINED = String.raw`\b(?:no|aucune?|sans|without|pas d(?:e\s+|['’]))\s*${REMOTE_PHRASE}|(?:${REMOTE_PHRASE}|\b(?:zoom|teams|online|virtual(?:\s+meetings?)?))\s+(?:is\s+|est\s+|isn['’]t\s+)?(?:(?:not\s+|non\s+|pas\s+|un|in)(?:available|disponible)|(?<=isn['’]t\s+)available)`
const DECLINED_ONE = new RegExp(DECLINED)
const DECLINED_G = new RegExp(DECLINED, 'g')

function isNegatedMode(text: string, modeIndex: number): boolean {
  return MODE_NEGATION.test(text.slice(0, modeIndex))
}

function withoutNegatedModes(source: string): string {
  const text = source.replace(DECLINED_G, match => ' '.repeat(match.length))
  let folded: string[] | undefined
  for (const [, source] of MODE_WORDS) {
    for (const match of text.matchAll(new RegExp(`(?:${source})`, 'g'))) {
      if (!isNegatedMode(text, match.index)) continue
      folded ??= text.split('')
      folded.fill(' ', match.index, match.index + match[0].length)
    }
  }
  return folded?.join('') ?? text
}

/** Location text that names no place. */
const NO_PLACE =
  /^(?:contact(?: us)?|to be determined|tbd|tba|n\/?a|suspended|basement|see website|varies|various)$/
const ONLINE_ALT = `(?:${ONLINE_WORD.source})`
/** "Online only", "Exclusivement via Zoom": every meeting is online. */
const ONLY_ONLINE = new RegExp(
  [
    `${ONLINE_ALT}\\W{0,3}(?:only|seulement|uniquement)\\b`,
    `\\b(?:only|seulement|uniquement|exclusivement|exlusivement)\\s+(?:(?:via|on|par|sur)\\s+)?${ONLINE_ALT}`,
  ].join('|')
)
/**
 * A line that is nothing but a statement that the meetings are online:
 * "Virtual meetings", "Note: Online meetings", "currently meeting
 * virtually", "(Online since April 2020)", "Rencontres virtuelle via
 * TEAMS". RT District labels D61 clubs with such a line beside a room
 * online-only (red-district PR #2458: 00005407, 00985878, 00006728,
 * 00002587). A qualified line ("Online meetings in summer") is not one.
 */
const VIA = `(?:\\s+(?:via|on|over|sur|par)\\s+${ONLINE_ALT})?`
const STATUS_LINE = new RegExp(
  `^\\W*(?:note\\W+)?(?:${[
    `(?:currently|presently|actuellement)\\s+(?:(?:meeting|meets|held)\\s+)?(?:(?:on|via|by|over|sur|par)\\s+)?${ONLINE_ALT}(?:\\s+meetings?)?`,
    `${ONLINE_ALT}(?:\\s+meetings?)?\\s+(?:since|depuis)\\b[^\\n]*`,
    `${ONLINE_ALT}(?:\\s+meetings?)?\\s+until further notice`,
    `${ONLINE_ALT}\\s+meetings?${VIA}`,
    `(?:meets?|meeting)\\s+(?:online|virtually)${VIA}`,
    `(?:rencontres?|reunions?)\\s+(?:virtuel\\w*|en ligne)${VIA}`,
  ].join('|')})\\W*$`
)
/** Meetings that alternate with another mode or week: some are in
 *  person ("en alternance avec des réunions en ligne"). */
const ALTERNATING = new RegExp(
  `\\b(?:alternat\\w*|alternance)\\b(?:\\W+\\w+){0,4}?\\W+(?:${ONLINE_ALT}|hybri\\w*|in[\\s-]?person|en personne|presentiel\\w*|weeks?|semaines?|reunions?|meetings?)`
)
/** A civic number with a street word within three words ("999 Rue des
 *  Exemples", "1020 Rte de l'Exemple", "350 Sample Dr."), not "7 pm" or
 *  "every 2 weeks". */
const CIVIC_NUMBER =
  /\b\d{1,6}[a-z]?(?:\s+(?:bis|ter))?,?(?:\s+[\w'.-]+){0,3}?\s+(?:rue|st|street|ave|avenue|rd|road|dr|drive|blvd|boul|boulevard|ch|chemin|rte|route|way|lane|ln|cres|crescent|pl|place|pkwy|parkway|ct|court|cote|hwy|highway|terrace|square)\b/
/** Nouns that name a building or room, English and French, folded. */
const PLACE_NOUN =
  /\b(?:centre|center|centres|hall|church|eglise|paroisse|parish|chapel|campus|library|bibliotheque|school|ecole|college|cegep|university|universite|room|salle|complex|complexe|pavillon|community|communautaire|plant|building|batiment|edifice|restaurant|cafe|hotel|tower|floor|etage|residence|manor|mall|arena)\b/

function combineModes(modes: Iterable<MeetingMode>): MeetingMode | undefined {
  const set = new Set(modes)
  if (set.has('hybrid') || (set.has('online') && set.has('in-person'))) {
    return 'hybrid'
  }
  if (set.has('online')) return 'online'
  if (set.has('in-person')) return 'in-person'
  return undefined
}

function modesIn(text: string): MeetingMode[] {
  const unnegated = withoutNegatedModes(text)
  return MODE_WORDS.filter(([, source]) =>
    new RegExp(`(?:${source})`).test(unnegated)
  ).map(([mode]) => mode)
}

/** Folded text with a line that names a place: three letters or more, not
 *  NO_PLACE. */
function namesPlace(folded: string): boolean {
  return folded.split('\n').some(lineNamesPlace)
}

function lineNamesPlace(folded: string): boolean {
  const bare = folded
    .replace(/[^a-z/ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return bare.replace(/[^a-z]/g, '').length >= 3 && !NO_PLACE.test(bare)
}

/**
 * A folded line that names a venue: a civic number or a place noun
 * (#3086). Stricter than namesPlace, so "Everyone welcome" or a lone city
 * beside an online line does not make a club hybrid.
 */
function namesVenue(folded: string): boolean {
  return (
    namesPlace(folded) && (CIVIC_NUMBER.test(folded) || PLACE_NOUN.test(folded))
  )
}

/**
 * Folded online text whose wording covers every meeting (#3086): an
 * only-word anywhere, or a line that only says the meetings are online.
 * Meetings that alternate are never all online.
 */
function saysAllOnline(folded: string): boolean {
  const unnegated = withoutNegatedModes(folded)
  if (ALTERNATING.test(unnegated)) return false
  return (
    ONLY_ONLINE.test(unnegated) ||
    unnegated.split(/\n|<br\s*\/?>/).some(line => STATUS_LINE.test(line.trim()))
  )
}

/**
 * How the club says it meets. With `place: true` (a Location), text that
 * names a place but no online word means in person, and online text with
 * a separate line naming a place is hybrid (#3086) unless its wording
 * covers every meeting; otherwise only explicit words count. Undefined when
 * the text says nothing.
 */
export function meetingModeFromText(
  text: string | null | undefined,
  options: { place?: boolean } = {}
): MeetingMode | undefined {
  if (typeof text !== 'string') return undefined
  const folded = fold(text)
  const mode = combineModes(modesIn(folded))
  if (!options.place) return mode
  if (mode === 'online') {
    const venueLine = folded
      .split(/\n|<br\s*\/?>/)
      .some(line => modesIn(line).length === 0 && namesVenue(line))
    return venueLine && !saysAllOnline(folded) ? 'hybrid' : 'online'
  }
  if (mode) return mode
  return namesPlace(folded) ? 'in-person' : undefined
}

/* ── Signals in the raw text (#3458) ───────────────────────────────── */

const STREET_MODE_WORD = String.raw`(?:online|virtual\w*|virtuel\w*|zoom|teams|hybrid\w*|remote)`
/** A building's name ("Teams Tower", "Virtual Way Community Centre"):
 *  tested by "a mode word in a building name is part of the place". */
const BUILDING_MODE_WORD = new RegExp(
  String.raw`\b(?:online|virtual\w*|virtuel\w*|zoom|teams|remote)(?=[ \t]+(?:(?:way|road|rd|street|st)[ \t]+)?(?:community[ \t]+)?(?:tower|building|centre|center|hall|house|plaza)\b)`,
  'giu'
)
/** A mode word that names a street: before the street word ("12 Virtual
 *  Way", "100 Teams Parkway") or after it ("12 Rue Virtuelle"). Tested by
 *  "a mode word in a street name is part of the address". */
const CIVIC_MODE_WORDS = [
  String.raw`(\b\d{1,6}[a-z]?,?\s+(?:[\p{L}\d'.-]+\s+){0,2}?)${STREET_MODE_WORD}(?=\s+(?:way|rd|road|st|street|ave|avenue|dr|drive|blvd|boulevard|lane|ln|cres|crescent|court|ct|place|pl|pkwy|parkway|circle|terrace|square|hwy|highway|trail)\b)`,
  String.raw`(\b\d{1,6}[a-z]?(?:\s+(?:bis|ter))?,?\s+(?:rue|avenue|ave|boul|boulevard|blvd|chemin|ch|route|rte|place|all[eé]e|impasse|c[oô]te)\.?\s+(?:(?:de|du|des)\s+(?:la\s+)?)?)${STREET_MODE_WORD}`,
].map(source => new RegExp(source, 'giu'))
/** Opens a clause about the dates that differ, accented or folded. */
const EXCEPTION_WORDS = String.raw`(?:except|excluding|sauf|unless|but not|closed|(?<!but )not (?:in(?!\s+person)|the|on the)|off (?:in|on|during|for|the)|no meetings?|rel[âa]che|ferm[ée]e?s?|[àa] l['’]exception|(?<![àa] )l['’]exception|pas de (?:r[ée]unions?|rencontres?)(?=\s+(?:en|pendant|durant|l['’]|le|la|les)\b)(?!\s+en\s+(?:ligne|personne|pr[ée]sentiel|salle)))(?![\p{L}])`
/** A clause gets its own line, so it never gives the other meetings its
 *  week or season. Tested by "%j gives no label or week". */
const EXCEPTION = new RegExp(
  String.raw`(?<![\p{L}])(?=${EXCEPTION_WORDS})`,
  'giu'
)
const EXCEPTION_LINE = new RegExp(String.raw`^\W*${EXCEPTION_WORDS}`, 'iu')
const CONNECTOR = /\s*(?:[,;()]|\s[-–—]\s|\s(?:and|et|&|\+)\s)\s*/
/** A room of an online call, not a room in a building. */
const CALL_ROOM = /\b(?:waiting|meeting|breakout|chat) room\b/
/** Words that say who may come, not where: "open to university students".
 *  Tested by "an audience after an online word is not a venue". */
const AUDIENCE =
  /\b(?:open to|welcomes?|anyone|everyone|members?|students?|ouverte? a(?:ux)?|bienvenue|membres|etudiants)\b/

/** "City Hall and Zoom" is two ways of meeting, so two lines. Words from an
 *  exception on stay with their clause. Tested by "a venue and an online
 *  word on one line". */
function splitVenueFromOnline(line: string): string {
  const at = line.search(new RegExp(EXCEPTION.source, 'iu'))
  const head = at < 0 ? line : line.slice(0, at)
  const parts = head.split(CONNECTOR).filter(part => part.trim() !== '')
  const folded = parts.map(fold)
  const online = folded.map(part => ONLINE_WORD.test(part))
  const venue = folded.some(
    (part, i) =>
      !online[i] &&
      !CALL_ROOM.test(part) &&
      (CIVIC_NUMBER.test(part) || !AUDIENCE.test(part)) &&
      namesVenue(part)
  )
  if (!venue || !online.includes(true)) return line
  return parts.join('<br>') + (at < 0 ? '' : ` ${line.slice(at)}`)
}

/** "in-person events" are not how the club meets. */
const IN_PERSON_EVENTS = /\bin[\s-]?person (?=events?\b)/gi

/**
 * A meeting link ("[link]" in the shared fixture) says the club meets
 * online; an email address ("[email]") says nothing. Tested by
 * clubFormatAgreement.test.ts and "reads the meeting link in %j".
 */
function markSignals(text: string): string {
  // The link gets its own line, so a venue beside it still counts.
  const online = '<br>online<br>'
  const linked = replaceMeetingLinks(text, online)
    .replace(/\[link\]/gi, online)
    .replace(/\[email\]/gi, ' ')
  const civic = CIVIC_MODE_WORDS.reduce(
    (marked, words) => marked.replace(words, '$1civic'),
    linked
  )
  return civic
    .replace(BUILDING_MODE_WORD, 'civic')
    .replace(IN_PERSON_EVENTS, '')
    .split(/<br\s*\/?>|\n/i)
    .map(splitVenueFromOnline)
    .join('<br>')
    .replace(EXCEPTION, '<br>')
}

function negatesOnline(text: string): boolean {
  return [...text.matchAll(new RegExp(ONLINE_WORD.source, 'g'))].some(match =>
    isNegatedMode(text, match.index)
  )
}

const REMOTE_OPTION =
  /\bremote attendance\b(?!\s+(?:is\s+)?(?:not\s+|un)available)(?:\s+(?:is\s+)?available)?/g

function offersRemote(text: string): boolean {
  return [...text.matchAll(REMOTE_OPTION)].some(
    match => !isNegatedMode(text, match.index)
  )
}

/**
 * The mode from FAC Location and Street. The raw Location's words count
 * even on a line the scrubber drops; a place counts only on a public line
 * left by the scrubber. Street is a signal only with an in-person or hybrid
 * word next to an online Location (#3086): many online clubs keep an old
 * street address.
 */
function locationMode(
  location: string | null | undefined,
  street: string | null | undefined,
  bareVenueIsUnknown: boolean
): MeetingMode | undefined {
  const raw = meetingModeFromText(location)
  const scrubbed = scrubFacLocation(location)
  const placed = meetingModeFromText(scrubbed, { place: true })
  if (raw !== 'online') {
    if (raw) return raw
    if (!bareVenueIsUnknown) return placed
    // A bare venue with the flag: in-person or hybrid words in Street still
    // say how it meets.
    return combineModes(
      modesIn(fold(street ?? '')).filter(mode => mode !== 'online')
    )
  }
  const folded = fold(location ?? '')
  if (saysAllOnline(folded)) return 'online'
  const streetModes = modesIn(fold(street ?? ''))
  if (streetModes.includes('in-person') || streetModes.includes('hybrid')) {
    return 'hybrid'
  }
  // The scrubber dropped every online line; what is left is a venue only
  // if a line passes the venue test.
  if (placed === 'in-person') {
    const venue = fold(scrubbed ?? '')
      .split('\n')
      .some(namesVenue)
    return venue ? 'hybrid' : 'online'
  }
  return combineModes(['online', ...(placed ? [placed] : [])])
}

/* ── Weekdays, cadence, weeks of the month ─────────────────────────── */

/** English, French, Spanish, German, Dutch and Italian day names
 *  (#2243), diacritics folded. */
const WEEKDAY_WORDS: Record<MeetingWeekday, string> = {
  Monday: 'mon|mondays?|lundis?|lunes|montag|maandag(?:avond)?|lunedi',
  Tuesday: 'tues?|tuesdays?|mardis?|martes|dienstag|dinsdag(?:avond)?|martedi',
  Wednesday:
    'weds?|wednesdays?|mercredis?|miercoles|mittwoch|woensdag(?:avond)?|mercoledi',
  Thursday:
    'thu|thur|thurs|thursdays?|jeudis?|jueves|donnerstag|donderdag(?:avond)?|giovedi',
  Friday: 'fri|fridays?|vendredis?|viernes|freitag|vrijdag(?:avond)?|venerdi',
  Saturday: 'sat|saturdays?|samedis?|sabados?|samstag|zaterdag|sabato',
  Sunday: 'sun|sundays?|dimanches?|domingos?|sonntag|zondag|domenica',
}

const WEEKDAY_PATTERNS = (
  Object.entries(WEEKDAY_WORDS) as [MeetingWeekday, string][]
).map(([day, words]) => [day, new RegExp(`\\b(?:${words})\\b`, 'g')] as const)

/** Weekdays in order of first mention, each once. A range ("Mon-Fri",
 *  "Tuesday to Thursday") also covers the days between (#2617). */
function weekdaysIn(folded: string): MeetingWeekday[] {
  const found: MeetingWeekday[] = []
  const add = (day: MeetingWeekday): void => {
    if (!found.includes(day)) found.push(day)
  }
  let previous: DayMention | undefined
  for (const mention of dayMentionsIn(folded)) {
    if (previous && DAY_RANGE.test(folded.slice(previous.end, mention.start))) {
      daysBetween(previous.day, mention.day).forEach(add)
    }
    add(mention.day)
    previous = mention
  }
  return found
}

const BIWEEKLY =
  /\bevery\s+other\b|\bevery\s+(?:second|2nd)\s+weeks?\b|\bbi-?weekly\b|\bfortnightly\b|\balternat\w*|\bsur\s+deux\b|\baux?\s+(?:2|deux)\s+semaines?\b|\bevery\s+(?:2|two)\s+weeks\b/
/** "Every second Monday": every other week, or the 2nd Monday of each
 *  month? Canadian English says both, so alone it gives no cadence
 *  (#2617). "Every 2nd and 4th Tuesday" names two weeks: monthly. */
const EVERY_SECOND = /\bevery\s+(?:second|2nd)\b/
/** The day is named but how often is not. */
const UNCERTAIN_CADENCE =
  /\btwice\b|\bmost\b|\bcheck\b|\brefer\b|\bcontact\b|\bvar(?:y|ies)\b|\boccasional\w*/

const ORDINAL_WORDS: [number, string][] = [
  [1, '1st|first|1er|1re|1ere|1ro|1o|primero?|premier|premiere'],
  [2, '2nd|second|2e|2eme|2do|2o|segundo|deuxieme'],
  [3, '3rd|third|3e|3eme|3ro|3o|3er|tercero?|troisieme'],
  [4, '4th|fourth|4e|4eme|4to|4o|cuarto|quatrieme'],
  [5, '5th|fifth|5e|5eme|5to|5o|quinto|cinquieme'],
]
/** "Last Thursday", "dernier jeudi": the schema cannot say "last week of
 *  the month" (1-5 only), and weekly would be wrong, so no cadence (#2617). */
const LAST_WEEK = new RegExp(
  `\\b(?:last|dernier|derniere)\\s+(?:${Object.values(WEEKDAY_WORDS).join('|')})\\b|\\b(?:last|dernier|derniere)\\b.*\\b(?:of the month|du mois)\\b`
)
/** Mode words read in MeetingDay text. Narrower than the location words on
 *  purpose: a day-text mode overrides the venue, and "remote attendance"
 *  adds to the venue instead (test: 'reads "remote attendance available"
 *  at a venue as hybrid'). */
const DAY_MODE_WORDS: [MeetingMode, string][] = [
  ['hybrid', 'hybri\\w*'],
  ['in-person', 'in[\\s-]?person|en personne|presentiel\\w*'],
  [
    'online',
    'online|on-line|virtual\\w*|virtuel\\w*|en ligne|zoom|teams|google meet|visioconf\\w*',
  ],
]
/** One token at a time: an ordinal week or a mode word. */
const ORDINAL_OR_MODE = new RegExp(
  [
    ...ORDINAL_WORDS.map(([n, w]) => `(?<w${n}>\\b(?:${w})\\b)`),
    ...DAY_MODE_WORDS.map(([, w], i) => `(?<m${i}>\\b(?:${w})\\b)`),
  ].join('|'),
  'g'
)

interface WeekGroup {
  weeks: number[]
  mode?: MeetingMode
}

/**
 * Ordinal weeks, grouped by the mode word that follows them:
 * "1st and 3rd in person (2nd online)" → [1,3] in-person, [2] online.
 * Mode words that follow no ordinal are returned as `loose`.
 */
function weekGroupsIn(folded: string): {
  groups: WeekGroup[]
  loose: MeetingMode[]
} {
  const groups: WeekGroup[] = []
  const loose: MeetingMode[] = []
  let pending: number[] = []
  ORDINAL_OR_MODE.lastIndex = 0
  for (const match of folded.matchAll(ORDINAL_OR_MODE)) {
    const named = match.groups ?? {}
    const week = ORDINAL_WORDS.find(([n]) => named[`w${n}`] !== undefined)
    if (week) {
      pending.push(week[0])
      continue
    }
    const modeIndex = DAY_MODE_WORDS.findIndex((_, i) => named[`m${i}`])
    const mode = DAY_MODE_WORDS[modeIndex]?.[0]
    if (!mode) continue
    if (isNegatedMode(folded, match.index)) {
      if (pending.length > 0) {
        groups.push({ weeks: pending })
        pending = []
      }
      continue
    }
    if (pending.length > 0) {
      groups.push({ weeks: pending, mode })
      pending = []
    } else {
      loose.push(mode)
    }
  }
  if (pending.length > 0) groups.push({ weeks: pending })
  return {
    groups: groups.map(g => ({
      ...g,
      weeks: [...new Set(g.weeks)].sort((a, b) => a - b),
    })),
    loose,
  }
}

/* ── Times ─────────────────────────────────────────────────────────── */

interface TimeToken {
  start: number
  end: number
  hour: number
  minute: number
  /** h-notation ("19 h 00", "14h") or a leading zero ("07:15"). */
  twentyFour: boolean
  meridiem?: 'am' | 'pm'
  /** A lone number ("7" in "7-9 pm"): a time only as a range start. */
  bare?: boolean
  /** "3.15" with no am/pm: a time only next to another time. */
  looseDot?: boolean
}

/** `:`, `h` or `.` between hour and minute ("7:30", "18h30", "7.30 pm",
 *  #2243). A dot takes no spaces, so prose like "Rm 2. 30 people" is not
 *  a time. A token never starts inside a number ("9.00pm" is not "00pm"),
 *  but may follow a word and a colon ("Thur:6:30 am", #2246). */
const TIME_TOKEN =
  /\bnoon\b|(?<![\d.])(?<!\d:)\b(\d{1,2})(?:\s*([:h])\s*(\d{2})|(\.)(\d{2}))?(\s*h\b)?\s*(am|pm)?(?!\d)/g
const RANGE_SEPARATOR = /^\s*(?:-+|–|—|~|〜|～|to|a|until|jusqu'?a)\s*$/
/** A two-digit hour before hrs/hours ("1600 hrs", "11:00 hours") is a
 *  24-hour clock; "1:30 hours" is a duration. The lookbehinds keep an
 *  offset ("+0530 hrs", "- 0600 hrs") out, but a spaced dash after another
 *  hrs value is a range ("1000hrs - 1200hrs", #2617). */
const HHMM_HRS =
  /(?<![\d:.+\-−])(?<!(?<!(?:hrs?|hours?)\s*)[+\-−]\s)(\d{2})[:.]?(\d{2})\s*(?:hrs?|hours?)\b\.?/g
/** Both ends of "730-930 pm", so the start is not lost (#2243). */
const HHMM_RANGE_MERIDIEM =
  /(?<![\d:.])(0?[1-9]|1[0-2])([0-5]\d)(\s*(?:-|–|to)\s*)(0?[1-9]|1[0-2])([0-5]\d)(?=\s*[ap]m\b)/g
/** A range of two 24-hour HHMM values ("1200-1300", "0700 - 0830", #2627).
 *  Only a range, never a lone 4-digit number (a year); see hhmmRange. */
const HHMM_RANGE_24 =
  /(?<![\d:.+\-−])([01]\d|2[0-3])([0-5]\d)(\s*(?:-|–|—|to)\s*)([01]\d|2[0-3])([0-5]\d)(?:\s*(?:hrs?|hours?)\b\.?)?(?![\d:.-])/g
/** A label that makes the number after it part of an address, a phone or an
 *  id. Floor, office and building count only at the start: "2nd floor
 *  1900-2000" is a place, then the time. Tested in FacMeetingSchedule.test.ts
 *  under "parseMeetingSchedule (#2627) — gap 8: HHMM ranges" and
 *  "parseMeetingSchedule (#2811) — #2808 leftovers". */
const NUMBER_LABEL_BEFORE =
  /(?:\b(?:room|rm|suite|ste|unit|apt|box|tel|ph|phone|salle)\b\.?:?|^\s*(?:floor|office|bldg|building)\b\.?:?|\bno\.|#)\s*$/
/** 12-hour only: "2026 pm" is a year, not 20:26. */
const HHMM_MERIDIEM = /(?<![\d:.])(0?[1-9]|1[0-2])([0-5]\d)(?=\s*[ap]m\b)/g
const ARRIVE_FOR = /^\s*\(?\s*for\s*(?:an?\s+)?$/
/** A label before the first time that says it is an arrival, not the
 *  start: "Doors open 6:45 pm, meeting 7:00 pm", "Zoom opens at 6:45",
 *  "Networking 6:30 pm" or "Accueil 18 h 30". Treated like
 *  "6:45 for 7:00". */
const ARRIVE_LABEL =
  /(?:doors?\s+open\w*|\bopens?|\barriv\w*|\bnetworking\b|\baccueil\b|log[\s-]?in|check[\s-]?in)\s*(?:at|:|@)?\s*$/
/** "Doors open 7:00 pm, ends 8:00 pm": a second time after an end word is
 *  the end, so the first time stays the start. Test: "keeps the first time
 *  as the start". */
const ARRIVE_END =
  /\b(?:ends?|ending|finish(?:es)?|closes?|until|till|fin|(?:se\s+)?termine|jusqu['’]?a)\b\s*[,:;.]?\s*$/
/** "UTC-5", "GMT + 6", "-4DT": the number after is an offset, not a time.
 *  A dash after a word and a space ("Saturday- 7-9 pm") is not a sign. */
const OFFSET_BEFORE = /(?:utc|gmt)\s*(?:[+\-−]\s*)?$|[+\-−]$/
const WEEKDAY_WORD = new RegExp(
  `^(?:${Object.values(WEEKDAY_WORDS).join('|')})$`
)
/** Words a bare range start may follow: "Thursdays 7-9 pm", "from 7 - 9",
 *  and mode, zone and time words ("Zoom 7-9 pm", "EST 7-9 pm", "Meets
 *  7-9 pm", #2246). The meeting-length check still drops "Zoom 2 - 7 pm". */
const BARE_START_AFTER =
  /^(?:from|at|de|des|between|entre|and|et|y|or|ou|start|starts|begins|zoom|teams|online|virtual|hybrid|person|presentiel|[ecmp][sd]t|ak[sd]t|hst|[an][sd]t|ist|w?cet|cest|eet|bst|wat|eat|sast|aes?t|aedt|jst|kst|sgt|hkt|pht|wib|time|times|hora|horario|meets?|weekly|evenings?|mornings?|afternoons?|noche|tarde)$/
/** An ordinal week ("1st & 3rd 6-7:30 pm"). */
const ORDINAL_END = /\d(?:st|nd|rd|th|er|e|o|ro|do|to)$/

/**
 * A lone number starts a range only after a day, an ordinal, a linking
 * word or punctuation. After any other word it is a label ("Room 3 - 7
 * pm", "Planta 2 - 19:00", #2243); after a sign it is an offset.
 */
function bareStartAllowed(before: string): boolean {
  if (OFFSET_BEFORE.test(before)) return false
  const trimmed = before.replace(/[\s\-–:,(]+$/, '')
  if (ORDINAL_END.test(trimmed)) return true
  const word = /([a-z]+)$/.exec(trimmed)?.[1]
  if (word === undefined) return true
  return WEEKDAY_WORD.test(word) || BARE_START_AFTER.test(word)
}

const SIGNED_OFFSET_BEFORE = /(?:utc|gmt)\s*[+\-−]\s*$/
const CURRENCY_BEFORE = /[$€£¥₹]\s*$/
const LIST_SEPARATOR = /^\s*(?:et|and|&|,|\/)\s*$/

function timeTokensIn(text: string): TimeToken[] {
  const tokens: TimeToken[] = []
  TIME_TOKEN.lastIndex = 0
  for (const match of text.matchAll(TIME_TOKEN)) {
    const at = match.index ?? 0
    const end = at + match[0].length
    if (match[0] === 'noon') {
      tokens.push({ start: at, end, hour: 12, minute: 0, twentyFour: true })
      continue
    }
    const [, hourText, sep, colonMinute, dot, dotMinute, trailingH, meridiem] =
      match
    const separator = sep ?? dot
    const minuteText = colonMinute ?? dotMinute
    // A bare number ("UTC-5", "1hr") is not a time on its own; it may
    // start a range ("7-9 pm", #2243), checked below. An offset is never one.
    const bare = !minuteText && !trailingH && !meridiem && separator !== 'h'
    const before = text.slice(0, at)
    if (bare && !bareStartAllowed(before)) continue
    // "GMT+5.30", "$7.50": an offset or a price, never a time.
    if (SIGNED_OFFSET_BEFORE.test(before) || CURRENCY_BEFORE.test(before)) {
      continue
    }
    const hour = Number(hourText)
    const minute = minuteText ? Number(minuteText) : 0
    if (hour > 23 || minute > 59) continue
    // "00 pm" names no hour; reading it as midnight put evening clubs at
    // 00:00 (#2243). Unreadable → no start time ("time not stated").
    if (hour === 0 && meridiem) continue
    tokens.push({
      start: at,
      end: match[0].trimEnd().length + at,
      hour,
      minute,
      twentyFour:
        separator === 'h' ||
        trailingH !== undefined ||
        (hourText !== undefined &&
          hourText.length === 2 &&
          hourText[0] === '0'),
      ...(meridiem ? { meridiem: meridiem as 'am' | 'pm' } : {}),
      ...(bare ? { bare } : {}),
      ...(dot && !meridiem && hour <= 12 && hourText?.[0] !== '0'
        ? { looseDot: true }
        : {}),
    })
  }
  const joined = (
    a: TimeToken | undefined,
    b: TimeToken | undefined
  ): boolean =>
    a !== undefined &&
    b !== undefined &&
    (RANGE_SEPARATOR.test(text.slice(a.end, b.start)) ||
      ARRIVE_FOR.test(text.slice(a.end, b.start)))
  return tokens.filter((token, i) => {
    const next = tokens[i + 1]
    // "Rm 3.15, 7:00 pm", "Fee 12.50": a 12-hour dotted number with no
    // am/pm is a time only next to another one ("7.30 - 9.30 pm").
    if (
      token.looseDot &&
      !joined(tokens[i - 1], token) &&
      !joined(token, next)
    ) {
      return false
    }
    if (!token.bare) return true
    return (
      next !== undefined &&
      !next.bare &&
      RANGE_SEPARATOR.test(text.slice(token.end, next.start))
    )
  })
}

/** Minutes after midnight, or undefined when am/pm cannot be known. */
function resolve(token: TimeToken, meridiem?: 'am' | 'pm'): number | undefined {
  const { hour, minute } = token
  // A 24-hour clock wins over a contradictory suffix ("19:00 pm", #1958).
  if (hour > 12 || hour === 0) return hour * 60 + minute
  const suffix = token.meridiem ?? meridiem
  if (suffix === 'pm') return ((hour % 12) + 12) * 60 + minute
  if (suffix === 'am') return (hour % 12) * 60 + minute
  if (token.twentyFour || hour === 12) return hour * 60 + minute
  return undefined
}

/** A suffix-less end of a range takes its partner's suffix, flipped when
 *  the clock wraps through noon ("11:00 - 1:00 pm" → 11 am). */
function inherited(
  bare: TimeToken,
  partner: TimeToken,
  bareIsStart: boolean
): 'am' | 'pm' | undefined {
  const suffix = partner.meridiem
  // "11:45 - 13:00", "10:00 - 12:00": an end at noon or on a 24-hour clock
  // puts a smaller bare start in the morning (#2243).
  if (
    !suffix &&
    bareIsStart &&
    !bare.bare &&
    bare.hour < 12 &&
    bare.hour < partner.hour &&
    (partner.hour >= 12 || partner.twentyFour)
  ) {
    return 'am'
  }
  // "12:00 - 1:00": a noon start followed by a smaller hour ends in the
  // afternoon (#2617).
  if (
    !suffix &&
    !bareIsStart &&
    partner.hour === 12 &&
    !partner.twentyFour &&
    !bare.twentyFour &&
    bare.hour <= 3
  ) {
    return 'pm'
  }
  if (!suffix || bare.twentyFour || bare.hour === 12) return undefined
  if (partner.hour === 12) return bareIsStart ? 'am' : 'pm'
  const wraps = bareIsStart
    ? bare.hour > partner.hour
    : bare.hour < partner.hour
  if (!wraps) return suffix
  return suffix === 'pm' ? 'am' : 'pm'
}

/** B is 1–60 minutes after A on a 12-hour dial ("6:45 for 7:00",
 *  "18h15 for 18h30", "noon for 12.15"). */
function arrivalLead(a: TimeToken, b: TimeToken): boolean {
  const dial = (t: TimeToken): number => (t.hour % 12) * 60 + t.minute
  const lead = (dial(b) - dial(a) + 720) % 720
  return lead >= 1 && lead <= 60
}

function meetingLength(
  start: number | undefined,
  end: number | undefined
): boolean {
  if (start === undefined || end === undefined) return false
  const length = end - start
  return length >= 15 && length <= 180
}

/** A literal "12:00 AM" start that no rule read as noon is "time not
 *  stated" (Ron, 2026-10-23, #2246): no club meets at midnight, and noon
 *  would be a guess. */
function unlessTwelveAm(
  token: TimeToken,
  minutes: number | undefined
): number | undefined {
  if (token.hour === 12 && token.meridiem === 'am' && minutes !== undefined) {
    return minutes < 60 ? undefined : minutes
  }
  return minutes
}

interface Slot {
  startTime?: string
  endTime?: string
}

function clock(minutes: number | undefined): string | undefined {
  if (minutes === undefined) return undefined
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** The folded time text with am/pm, noon and HHMM forms normalised. */
function normalisedTimeText(time: string): string {
  return (
    fold(time)
      .replace(/\b12(?::00)?\s*noon\b/g, 'noon')
      .replace(/\bnoon\s*\/\s*midi\b/g, 'noon')
      .replace(/(?<!-)\bmidi\b/g, 'noon')
      .replace(/(?:(?<=\d)|\b)([ap])\.?\s?m\b\.?/g, '$1m') // "7:30p.m." too
      // "1600 hrs", "11:00 hours" → h-notation (24-hour); a lone "2 hours"
      // is a duration and stays out. "730 pm" → "7:30 pm" (#2243).
      .replace(
        HHMM_RANGE_24,
        (
          whole,
          h1: string,
          m1: string,
          sep: string,
          h2: string,
          m2: string,
          offset: number,
          text: string
        ) => {
          // "Room 1200-1230", "PO Box 1200-1300", "Tel 1200-1300", "#1200-1300":
          // a room, box, phone or number label, not a time.
          if (NUMBER_LABEL_BEFORE.test(text.slice(0, offset))) return whole
          // "2019-2020" is a pair of years: a meeting runs 15 min to 3 h.
          const length =
            Number(h2) * 60 + Number(m2) - (Number(h1) * 60 + Number(m1))
          return length >= 15 && length <= 180
            ? `${h1}h${m1}${sep}${h2}h${m2}`
            : whole
        }
      )
      .replace(HHMM_HRS, '$1h$2')
      .replace(HHMM_RANGE_MERIDIEM, '$1:$2$3$4:$5')
      .replace(HHMM_MERIDIEM, '$1:$2')
  )
}

/**
 * Meeting time slots: "7:00 pm - 9:00 pm" is one slot; "18h30
 * pm et 7:00 am" is two. A token that follows prose ("link opens 7:15PM")
 * ends the list.
 */
function timeSlotsIn(time: string | null | undefined): Slot[] {
  if (typeof time !== 'string') return []
  const text = normalisedTimeText(time)
  return slotsFrom(timeTokensIn(text), text)
}

/** Slots read from `tokens`, a run of the tokens of `text`. */
function slotsFrom(found: readonly TimeToken[], text: string): Slot[] {
  const tokens = [...found]
  const between = (a: TimeToken, b: TimeToken): string =>
    text.slice(a.end, b.start)
  const slots: Slot[] = []
  let i = 0
  while (i < tokens.length) {
    const start = tokens[i] as TimeToken
    const next = tokens[i + 1]
    // "6:45 for 7:00 pm": arrive at A for a B start; the meeting is B.
    // Only for a short lead: "6:00 pm for 2:00 hrs" is a duration.
    if (
      next &&
      (ARRIVE_FOR.test(between(start, next)) ||
        (ARRIVE_LABEL.test(text.slice(0, start.start)) &&
          !RANGE_SEPARATOR.test(between(start, next)) &&
          !ARRIVE_END.test(between(start, next)))) &&
      arrivalLead(start, next)
    ) {
      // "7:15pm for a 7.30 start": B takes A's am/pm when it has none.
      if (
        !next.meridiem &&
        start.meridiem &&
        !next.twentyFour &&
        next.hour % 12 >= start.hour % 12
      ) {
        tokens[i + 1] = { ...next, meridiem: start.meridiem }
      }
      i += 1
      continue
    }
    let slot: Slot
    if (next && RANGE_SEPARATOR.test(between(start, next))) {
      let startMinutes = resolve(start, inherited(start, next, true))
      let endMinutes = resolve(next, inherited(next, start, false))
      // "10-12 am": a morning range ends at noon, not midnight.
      if (
        next.hour === 12 &&
        next.meridiem === 'am' &&
        startMinutes !== undefined &&
        startMinutes < 12 * 60
      ) {
        endMinutes = 12 * 60 + next.minute
      }
      // "12:00 AM - 1:10 PM": a midnight start before an afternoon end is
      // a slip for noon (#2243). Up to 18:00 only: a later end could be a
      // real long event from midnight, so it is left as written. The end
      // must say afternoon itself: "12:00 am - 1:00" only inherits a pm
      // from the clock wrap, so it stays "not stated" (#2626).
      if (
        start.hour === 12 &&
        start.meridiem === 'am' &&
        (next.meridiem === 'pm' || next.hour > 12) &&
        endMinutes !== undefined &&
        endMinutes > 12 * 60 &&
        endMinutes <= 18 * 60
      ) {
        startMinutes = 12 * 60 + start.minute
      }
      startMinutes = unlessTwelveAm(start, startMinutes)
      // "12-1 am": a bare 12 before an am end is a 12 AM start too, so
      // not stated; the end alone is no start either.
      const twelveAmBare =
        start.hour === 12 &&
        !start.meridiem &&
        !start.twentyFour &&
        next.meridiem === 'am' &&
        next.hour < 12
      if (twelveAmBare) startMinutes = undefined
      // A lone-number start must make a meeting-length range (15 min–3 h):
      // "2 - 7 pm" is not 14:00–19:00.
      if (
        start.bare &&
        !twelveAmBare &&
        !meetingLength(startMinutes, endMinutes)
      ) {
        i += 1
        continue
      }
      slot =
        startMinutes === undefined
          ? {}
          : { startTime: clock(startMinutes), endTime: clock(endMinutes) }
      i += 2
    } else {
      slot = { startTime: clock(unlessTwelveAm(start, resolve(start))) }
      i += 1
    }
    slots.push(slot)
    const following = tokens[i]
    const last = tokens[i - 1] as TimeToken
    if (!following || !LIST_SEPARATOR.test(between(last, following))) break
  }
  return slots
}

interface DayMention {
  day: MeetingWeekday
  start: number
  end: number
}

function dayMentionsIn(text: string): DayMention[] {
  const mentions: DayMention[] = []
  for (const [day, pattern] of WEEKDAY_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      mentions.push({ day, start, end: start + match[0].length })
    }
  }
  return mentions.sort((a, b) => a.start - b.start)
}

/** Only a list joiner between two day words, perhaps with a mode word:
 *  they share one time ("Mon & Wed", "Sat, Sun", "mardi et jeudi",
 *  "hybrid Thurs, virtual Monday"). */
const DAY_JOINER =
  /^[\s,&/+\-–—]*(?:(?:and|or|et|ou|y|o|e|und|en)[\s,&/+\-–—]*)?(?:(?:hybrid|virtual|online|zoom|teams|in[\s-]?person|en ligne|presentiel)[\s,&/+\-–—:]*)?$/
/** A range of days: "Mon-Fri", "Tue to Fri" also covers the days between. */
const DAY_RANGE = /^\s*(?:-|–|—|to|thru|through|au|a|al|bis|tot)\s*$/
const WEEK_ORDER = Object.keys(WEEKDAY_WORDS) as MeetingWeekday[]

/** The days strictly between `from` and `to`, wrapping past Sunday. */
function daysBetween(
  from: MeetingWeekday,
  to: MeetingWeekday
): MeetingWeekday[] {
  const days: MeetingWeekday[] = []
  let k = (WEEK_ORDER.indexOf(from) + 1) % 7
  while (WEEK_ORDER[k] !== to && days.length < 6) {
    days.push(WEEK_ORDER[k] as MeetingWeekday)
    k = (k + 1) % 7
  }
  return days
}

interface DaySlots {
  byDay: Map<MeetingWeekday, Slot>
  /** The one time every timed group agreed on, for a day the text does
   *  not split out ("7 pm, except Mon/Fri holidays"); else `{}`. */
  fallback: Slot
}

const sameSlot = (a: Slot, b: Slot): boolean =>
  a.startTime === b.startTime && a.endTime === b.endTime

/**
 * Per-day slots when the time text names two or more weekdays (#2246):
 * "Sat 9:15am - 11:45 | Wed 7pm - 9pm", "6:30 pm(Sat), 7:00 pm(Fri)",
 * "7:00 pm (Wed) / Sat 9 am".
 *
 * Day words joined only by a list joiner form a group that shares one
 * time ("Mon & Wed 7 pm"). The groups cut the text into runs of times:
 * before the first group, between groups, after the last. The first run
 * belongs to the first group and the last run to the last group. A run
 * between two groups goes to the earlier group when the text opens with
 * a day ("Sat 9am | Wed 7pm") and that group has no time yet; otherwise
 * to the later one ("6:30 pm(Sat), 7:00 pm(Fri)"). A group takes the
 * first slot of its run, or pairs its days with its slots in order when
 * the counts match ("Tue & Thu: 7pm & 12pm"); another count is "time not
 * stated". A day range ("Mon-Fri") covers the days between. A named day
 * with no run is "time not stated"; a day the text does not name takes
 * `fallback`, the one time every timed group agreed on (#2262 review).
 *
 * Undefined when fewer than two weekdays are named: the caller keeps the
 * whole-field reading. A group given two runs ("7 pm Tue, Wed 8 pm") or
 * a day given two different times is ambiguous and gives no times at
 * all, so every day is "time not stated" rather than a guess.
 */
function daySlotsIn(time: string | null | undefined): DaySlots | undefined {
  if (typeof time !== 'string') return undefined
  const text = normalisedTimeText(time)
  const mentions = dayMentionsIn(text)
  if (new Set(mentions.map(m => m.day)).size < 2) return undefined
  const tokens = timeTokensIn(text)
  if (tokens.length === 0) return undefined

  const groups: { days: MeetingWeekday[]; start: number; end: number }[] = []
  for (const mention of mentions) {
    const last = groups[groups.length - 1]
    const joiner = last ? text.slice(last.end, mention.start) : ''
    if (last && DAY_RANGE.test(joiner)) {
      last.days.push(
        ...daysBetween(
          last.days[last.days.length - 1] as MeetingWeekday,
          mention.day
        ),
        mention.day
      )
      last.end = mention.end
    } else if (last && DAY_JOINER.test(joiner)) {
      last.days.push(mention.day)
      last.end = mention.end
    } else {
      groups.push({ ...mention, days: [mention.day] })
    }
  }
  const runs = [0, ...groups.map(g => g.end)].map((from, k) => {
    const to = groups[k]?.start ?? text.length
    return tokens.filter(t => t.start >= from && t.start < to)
  })

  const dayFirst =
    (groups[0] as (typeof groups)[number]).start <
    (tokens[0] as TimeToken).start
  const owned: (TimeToken[] | undefined)[] = groups.map(() => undefined)
  const ambiguous: DaySlots = { byDay: new Map(), fallback: {} }
  for (const [k, run] of runs.entries()) {
    if (run.length === 0) continue
    const earlier = k - 1
    const owner =
      k === 0
        ? 0
        : k === groups.length
          ? earlier
          : dayFirst && owned[earlier] === undefined
            ? earlier
            : k
    if (owned[owner] !== undefined) return ambiguous
    owned[owner] = run
  }

  const byDay = new Map<MeetingWeekday, Slot>()
  const timed: Slot[] = []
  for (const [k, group] of groups.entries()) {
    const run = owned[k]
    const slots = run ? slotsFrom(run, text) : []
    // "Tue & Thu: 7pm & 12pm": as many times as days pair in order; any
    // other count for a group of days is not stated.
    const paired =
      group.days.length > 1 && slots.length > 1
        ? slots.length === group.days.length
          ? slots
          : group.days.map(() => ({}))
        : group.days.map(() => slots[0] ?? {})
    for (const [d, day] of group.days.entries()) {
      const slot = paired[d] ?? {}
      const held = byDay.get(day)
      if (held && !sameSlot(held, slot)) return ambiguous
      byDay.set(day, slot)
      if (run) timed.push(slot)
    }
  }
  const first = timed[0]
  const fallback =
    first && timed.every(slot => sameSlot(slot, first)) ? first : {}
  return { byDay, fallback }
}

/* ── Time zone and guest restriction (#2627) ───────────────────────── */

/** A zone abbreviation, upper case only, so the French "et" ("and") is not
 *  Eastern Time. Only a two-letter "PT" or "ET" before a place word is read
 *  as a name ("PT Building"); "EST Church basement" keeps its zone. Tested
 *  in FacMeetingSchedule.test.ts under "parseMeetingSchedule (#2627) — gap
 *  11: time zone" and "parseMeetingSchedule (#2811) — #2808 leftovers". */
const ZONE_ABBREVIATION =
  /(?<![A-Za-z])(?:AK[SD]T|[ECMPAN][SD]T|[ECMP]T(?!\s+(?:Building|Bldg|Hall|Room|Centre|Center|Street|Avenue|Church|School|Library|Office|Clinic)\b)|HST|UTC|GMT|CEST|CET|EET|BST|IST|WAT|EAT|SAST|AES?T|AEDT|JST|KST|SGT|HKT|PHT|WIB)(?![A-Za-z])(?!\s*[+\-−]\s*\d)/g

/**
 * The time zone the club wrote next to its time ("7:00 PM EST"), as
 * written: an abbreviation is not mapped to a region, since "EST" and "PST"
 * name more than one country. Undefined when none, or when the text names
 * two different zones.
 */
function timeZoneIn(
  meetingTime: string | null | undefined
): string | undefined {
  if (typeof meetingTime !== 'string') return undefined
  const zones = new Set(meetingTime.match(ZONE_ABBREVIATION) ?? [])
  return zones.size === 1 ? [...zones][0] : undefined
}

/**
 * The club says it is closed to guests: "No guests", "workers only",
 * "members only", "by invitation", "closed meeting". Matched on folded
 * text. A negation in front ("not members only"), a fee after ("no guest
 * fee") or a member's invitation ("guests welcome by invitation of a
 * member", any guest a member brings) is not a restriction. Tested in
 * FacMeetingSchedule.test.ts under "parseMeetingSchedule (#2627) — gap 12:
 * guest restriction" and "parseMeetingSchedule (#2811) — #2808 leftovers".
 */
const RESTRICTED =
  /(?<!\bnot\s)(?<!\bnot\s+for\s)\b(?:no\s+guests?\b(?!\s+(?:fees?|under|below|younger))|(?:members?|workers?|employees?|staff)\s+only\b|by\s+invitation\b(?!\s+of\s+(?:a|an|any|our|the)?\s*members?\b)|invitation[\s-]only\b|invite[\s-]only\b|closed\s+(?:club|meeting)s?\b|guests?\s+not\s+(?:allowed|permitted|welcome)\b|membres?\s+seulement\b|reserve\s+aux\s+membres\b|pas\s+d'invites?\b)/

function isRestricted(...texts: (string | null | undefined)[]): boolean {
  return texts.some(t => typeof t === 'string' && RESTRICTED.test(fold(t)))
}

/** Month names in English and French, diacritics folded, January first.
 *  A bare "mar" is left out: it is also short for mardi and martes. "May"
 *  counts only before a clause end, a separator or another month word, so
 *  the verb ("may change", "May be online") does not. */
const MONTH_WORDS = [
  'january|jan|janvier|janv',
  'february|feb|fevrier|fevr?',
  'march|mars',
  'april|apr|avril|avr',
  'mai|may(?=\\s*(?:$|[),;:/&.\\]–—-]|(?:and|or|to|through|thru|until|till)\\b))',
  'june|jun|juin',
  'july|jul|juillet|juill?',
  'august|aug|aout',
  'september|sept?|septembre',
  'october|oct|octobre',
  'november|nov|novembre',
  'december|dec|decembre',
]
const MONTH_EXACT = MONTH_WORDS.map(w => new RegExp(`^(?:${w})$`))
/** A month name not followed by a day number, with or without a dot:
 *  "December 25" and "Dec. 25" are dates. The guard runs before the dot is
 *  taken, so backtracking over the dot cannot skip it. */
const MONTH = `(?<![a-z])(?:${MONTH_WORDS.join('|')})(?![a-z])(?!\\.?\\s*\\d)\\.?`
const MONTH_G = new RegExp(MONTH, 'g')
const MONTH_RANGE_SEP =
  "\\s*(?:-+|–|—|to|through|thru|until|till|a|au|jusqu'?(?:en|a|au)?)\\s*"
/** Groups: 1 "from"/"de"/"du"/"d'" before it, 2 first month, 3 separator,
 *  4 last month. */
const MONTH_RANGE = new RegExp(
  `(\\b(?:from|de|du)\\s+|\\bd['’])?(${MONTH})(${MONTH_RANGE_SEP})(${MONTH})`,
  'g'
)
const RANGE_BETWEEN = new RegExp(`^${MONTH_RANGE_SEP}$`)
/** "Season", but not "off season" or "hors saison", which name the
 *  months off. */
const SEASON_WORD = /(?<!\b(?:off[\s-]?|hors\s+))\b(?:season|saison)\b/
const PART_BREAK = /<br\s*\/?>|\n/
const ALL_MONTHS = '1,2,3,4,5,6,7,8,9,10,11,12'
/** A part that says it runs every week or all year. Not "weekly": that
 *  says how often, so "7 pm weekly" keeps a season named elsewhere. */
const ALL_YEAR =
  /\b(?:every\s+week|each\s+week|all\s+year|year[\s-]round|chaque\s+semaine|toutes\s+les\s+semaines|toute\s+l['’]annee)\b/
const MONTHS_OFF = new RegExp(
  `\\b(?:except(?:\\s+(?:in|during))?|excluding|no\\s+meetings?\\s+(?:in|during)|closed\\s+(?:in|during)|off\\s+(?:in|during)|sauf(?:\\s+en)?|relache\\s+en|pas\\s+de\\s+reunions?\\s+en)\\s+((?:${MONTH})(?:\\s*(?:,|and|&|/|et|or|ou|-+|–|to|a)\\s*(?:${MONTH}))*)`,
  'g'
)

function monthNumber(word: string): number {
  const bare = word.replace(/\.$/, '')
  return MONTH_EXACT.findIndex(re => re.test(bare)) + 1
}

/** Months from `from` to `to`, both included, across the new year. */
function monthsBetween(from: number, to: number): number[] {
  const out: number[] = []
  for (let m = from; ; m = (m % 12) + 1) {
    out.push(m)
    if (m === to) return out
  }
}

/** "July and August" → [7, 8]; "July-August" → [7, 8]. */
function monthList(list: string): number[] {
  const out: number[] = []
  let previous: { month: number; end: number } | undefined
  for (const match of list.matchAll(MONTH_G)) {
    const month = monthNumber(match[0])
    const start = match.index
    if (previous && RANGE_BETWEEN.test(list.slice(previous.end, start))) {
      out.push(...monthsBetween(previous.month, month))
    } else out.push(month)
    previous = { month, end: start + match[0].length }
  }
  return out
}

/**
 * The months a club meets in, when its text names a season ("de septembre
 * à mai") or months off ("except July and August"). Undefined when it
 * names neither, or when the months come to the whole year or to none.
 * A range joined only by a dash ("Summer: online (June-August)", "Jan -
 * Oct board") is a season only after "from"/"de" or beside "season": a
 * missed season is safer than a wrong one. Tested in
 * FacMeetingSchedule.test.ts under "gap 10: seasons and exceptions".
 */
function seasonMonthsIn(
  ...texts: (string | null | undefined)[]
): number[] | undefined {
  // One signature per schedule part: a line with its own season, or one
  // that says it runs all year ("Online (every week)"). The club's months
  // are set only when every such part agrees, so a season on one venue
  // line of club 07749943 does not make an all-year club seasonal.
  const signatures = new Set<string>()
  for (const raw of texts) {
    if (typeof raw !== 'string') continue
    for (const part of fold(raw).split(PART_BREAK)) {
      const months = partMonths(part)
      if (months !== undefined) signatures.add(months.join(','))
      else if (ALL_YEAR.test(part)) signatures.add(ALL_MONTHS)
    }
  }
  if (signatures.size !== 1) return undefined
  const [only = ALL_MONTHS] = signatures
  return only === ALL_MONTHS || only === ''
    ? undefined
    : only.split(',').map(Number)
}

/** The months one folded part names, or undefined when it names none. */
function partMonths(part: string): number[] | undefined {
  const on = new Set<number>()
  const off = new Set<number>()
  const rest = part.replace(MONTHS_OFF, (_whole, list: string) => {
    monthList(list).forEach(m => off.add(m))
    return ' '
  })
  const namesSeason = SEASON_WORD.test(rest)
  for (const [, lead, from = '', sep = '', to = ''] of rest.matchAll(
    MONTH_RANGE
  )) {
    if (!lead && !namesSeason && !/[a-z]/.test(sep)) continue
    for (const m of monthsBetween(monthNumber(from), monthNumber(to))) {
      on.add(m)
    }
  }
  if (on.size === 0 && off.size === 0) return undefined
  return monthsBetween(1, 12).filter(
    m => (on.size === 0 || on.has(m)) && !off.has(m)
  )
}

/**
 * The club says it does not meet on holidays: "except holidays", "skip
 * holidays", "no meetings on statutory holidays", "sauf jours fériés". A
 * holiday that moves the meeting ("Thu if holiday") or names other days
 * ("except Mon/Fri holidays") is not read. Tested under "gap 10: seasons
 * and exceptions".
 */
const EXCEPT_HOLIDAYS =
  /\b(?:except(?:\s+(?:on|for|during))?|excluding|skip(?:s|ping)?|not\s+on|no\s+meetings?\s+(?:on|during)|closed\s+(?:on|during))\s+(?:the\s+|all\s+|most\s+)?(?:(?:public|statutory|stat|bank|legal|school|major)\s+)?holidays?\b|\bholidays\s+(?:excluded|off)\b|\bsauf\s+(?:les\s+)?(?:jours\s+)?feries?\b|\bpas\s+de\s+reunions?\s+les\s+(?:jours\s+)?feries?\b/

function skipsHolidays(...texts: (string | null | undefined)[]): boolean {
  return texts.some(t => typeof t === 'string' && EXCEPT_HOLIDAYS.test(fold(t)))
}

/* ── Ways of meeting written line by line (#3458) ──────────────────── */

const ORDINAL = `(?:${ORDINAL_WORDS.map(([, w]) => w).join('|')})`
/** "3rd week", "1st and 3rd Thursday"; not "3rd Floor". */
const LINE_WEEKS = new RegExp(
  `\\b(${ORDINAL}(?:\\s*(?:,|&|and|et|/)\\s*${ORDINAL})*)\\s+(?:weeks?|semaines?|${Object.values(WEEKDAY_WORDS).join('|')})\\b`,
  'g'
)
const LAST_TWO = /\b(?:last (?:two|2)|(?:deux|2) derniers?)\b/
const ONCE_A_MONTH = /\bonce (?:a|per) month\b|\bune fois par mois\b/
const EVERY_WEEK = /\bevery week\b|\bweekly\b|\bchaque semaine\b/
const SEASON_NAMED =
  /\b(?:in|during)\s+(?:the\s+)?(summer|winter|spring|fall|autumn)\b|\ben\s+(ete|hiver)\b/
/** Lines, and the sentence that gives "all other meetings" their own mode. */
const LINE_BREAK =
  /<br\s*\/?>|\n| \/ (?=(?:(?:the )?(?:\d(?:st|nd|rd|th|er|e) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day))|(?<=\.)\s+(?=(?:all other|the rest|les autres)\b)/

interface Way {
  mode: 'in-person' | 'online'
  weeks: number[]
  months?: number[]
  season?: string
  weekly: boolean
  /** Weekdays the line names; none means it holds for every meeting day. */
  days: MeetingWeekday[]
}

function weeksInLine(line: string): number[] {
  if (LAST_TWO.test(line)) return [-2, -1]
  if (LAST_WEEK.test(line)) return [-1]
  return [...line.matchAll(LINE_WEEKS)].flatMap(([, list = '']) =>
    ORDINAL_WORDS.filter(([, words]) =>
      new RegExp(`\\b(?:${words})\\b`).test(list)
    ).map(([n]) => n)
  )
}

/**
 * In person and online as separate ways of meeting, when a line gives one
 * of them its own weeks, months, season or "once a month". Undefined when
 * no line does, or only one way is named: the club then has one mode.
 * Tested by clubFormatAgreement.test.ts.
 */
function waysByLine(texts: string[]): {
  ways: Way[] | undefined
  /** Lines whose months are the whole club's: a season or break that no
   *  venue owns. Tested by "a season for the whole club". */
  clubLines: string[]
} {
  const lines = texts
    .flatMap(text => fold(text).split(LINE_BREAK))
    .map(line => {
      const unnegated = withoutNegatedModes(line)
      const stated = modesIn(line)
      const venue =
        stated.length === 0 && unnegated === line && namesVenue(line)
      return {
        line,
        stated,
        modes: venue ? (['in-person'] as MeetingMode[]) : stated,
      }
    })
  if (lines.some(({ line }) => saysAllOnline(line) && ONLY_ONLINE.test(line))) {
    return { ways: undefined, clubLines: [] }
  }

  // A clause stays with the venue it is written beside: its months are that
  // venue's. Any other season or break belongs to the club.
  const clubLines: string[] = []
  const read: (typeof lines)[number][] = []
  for (const entry of lines) {
    const clause = EXCEPTION_LINE.test(entry.line)
    if (entry.modes.length > 0 || partMonths(entry.line) === undefined) {
      if (!clause || entry.modes.length > 0) read.push(entry)
      else read.push({ ...entry, line: '' })
      continue
    }
    const before = read[read.length - 1]
    if (clause && before?.modes.includes('in-person')) {
      before.line = `${before.line} ${entry.line}`
    } else clubLines.push(entry.line)
    read.push({ ...entry, line: '' })
  }

  const own: Way[] = []
  const rest: Way[] = []
  for (const { line, stated, modes } of read) {
    const plain = modes.filter(m => m !== 'hybrid') as Way['mode'][]
    const weeks = weeksInLine(line)
    const months = partMonths(line)
    const named = SEASON_NAMED.exec(line)
    const season =
      named?.[1] ?? { ete: 'summer', hiver: 'winter' }[named?.[2] ?? '']
    const monthlyOnce =
      ONCE_A_MONTH.test(line) &&
      stated.length === 1 &&
      lines.some(
        other => other.stated.length === 1 && other.stated[0] !== stated[0]
      )
    const weekly = EVERY_WEEK.test(line)
    const days = weekdaysIn(line)
    const [mode] = plain
    if (
      mode &&
      modes.length === 1 &&
      (weeks.length > 0 || months || season || monthlyOnce)
    ) {
      own.push({ mode, weeks, months, season, weekly, days })
    } else {
      rest.push(...plain.map(m => ({ mode: m, weeks: [], weekly, days })))
    }
  }
  const ways = [...own]
  for (const way of rest) {
    // Another day's way of the same mode does not cover this one.
    const covered = ways.some(
      w =>
        w.mode === way.mode &&
        (w.days.length === 0 ||
          (way.days.length > 0 && way.days.every(d => w.days.includes(d))))
    )
    if (!covered) ways.push(way)
  }
  const split = own.length > 0 && new Set(ways.map(w => w.mode)).size > 1
  return { ways: split ? ways : undefined, clubLines }
}

function wayEntry(way: Way): Partial<MeetingScheduleEntry> {
  const fromStart = way.weeks.filter(w => w > 0).sort((a, b) => a - b)
  const fromEnd = way.weeks.filter(w => w < 0).sort((a, b) => a - b)
  return {
    mode: way.mode,
    cadence:
      way.weeks.length > 0 ? 'monthly' : way.weekly ? 'weekly' : undefined,
    weeksOfMonth: fromStart.length > 0 ? fromStart : undefined,
    lastWeek: fromEnd.includes(-1) ? true : undefined,
    weeksFromEnd: fromEnd.some(w => w < -1) ? fromEnd : undefined,
    months: way.months,
    label: way.season
      ? `${way.mode === 'online' ? 'Online' : 'In person'} in ${way.season}`
      : undefined,
  }
}

/* ── Parser ────────────────────────────────────────────────────────── */

export interface MeetingScheduleSource {
  meetingDay?: string | null
  meetingTime?: string | null
  /**
   * FAC Location, raw. Read for the mode, guest restriction, season and
   * holidays: its words count even on a line the scrubber drops ("ZOOM -
   * contact … for link" is online), but a place only counts when a public
   * line is left.
   */
  location?: string | null
  /** FAC Address.Street, raw. Read for the mode (#3086); read as the
   *  Location when there is none (#3458). */
  street?: string | null
  /** TI's flag. It never decides a mode; `true` only stops a bare venue
   *  being read as in person (#3458): "reads a bare venue with the flag". */
  allowsVirtualAttendance?: boolean | null
}

function compact(entry: MeetingScheduleEntry): MeetingScheduleEntry {
  return Object.fromEntries(
    Object.entries(entry).filter(([, v]) => v !== undefined)
  ) as MeetingScheduleEntry
}

/** Nothing but breaks, punctuation or "N/A": Street is read instead. */
const BLANK = /^(?:\s|<br\s*\/?>|[-–—.,_/]|n\/?a\b)*$/i

/** What the listing says about how the club meets, with or without a
 *  weekday. */
function readModes(source: MeetingScheduleSource): {
  dayText: string
  groups: WeekGroup[]
  listed: string
  defaultMode: MeetingScheduleEntry['mode']
  ways: Way[] | undefined
  clubLines: string[]
} {
  const dayText =
    typeof source.meetingDay === 'string' ? fold(source.meetingDay) : ''
  const { groups, loose } = weekGroupsIn(dayText)
  const timeText =
    typeof source.meetingTime === 'string' ? fold(source.meetingTime) : ''
  const hasLocation = !BLANK.test(source.location ?? '')
  const listed = hasLocation
    ? (source.location as string)
    : (source.street ?? '').split(',').join('<br>')
  const location = markSignals(listed)
  const street = hasLocation ? markSignals(source.street ?? '') : ''
  const texts = [dayText, timeText, fold(location)]
  const negated =
    negatesOnline(texts.join('\n')) ||
    texts.some(text => DECLINED_ONE.test(text))
  const stated = [...loose, ...modesIn(timeText)]
  const venueText = location.replace(
    /remote attendance(?:\s+(?:is\s+)?available)?/gi,
    ''
  )
  const venueMode = locationMode(venueText, street, false)
  const remoteAtVenue =
    texts.some(offersRemote) &&
    !saysAllOnline(fold(location)) &&
    stated.every(mode => mode === 'in-person') &&
    (venueMode === 'in-person' || venueMode === 'hybrid')
  const defaultMode = remoteAtVenue
    ? 'hybrid'
    : (combineModes(stated) ??
      locationMode(
        location,
        street,
        source.allowsVirtualAttendance === true && !negated
      ))
  const streetModes = modesIn(fold(street))
  const byLine =
    groups.length === 0 && stated.length === 0
      ? waysByLine([
          location,
          ...(streetModes.includes('in-person') ||
          streetModes.includes('hybrid')
            ? [street]
            : []),
        ])
      : undefined
  const { ways, clubLines = [] } = byLine ?? {}
  return { dayText, groups, listed, defaultMode, ways, clubLines }
}

/**
 * How the club meets, read without a weekday (#3458): a listing that says
 * "Hybrid" or "Online" has no schedule entries to carry it. Undefined when
 * the listing does not say.
 */
export function parseMeetingFormat(
  source: MeetingScheduleSource
): Exclude<ClubMeetingFormat, 'unknown'> | undefined {
  const { groups, defaultMode, ways } = readModes(source)
  const modes = ways
    ? ways.map(way => way.mode)
    : groups.length > 0
      ? groups.map(group => group.mode ?? defaultMode)
      : [defaultMode]
  const format = clubMeetingFormat(modes.map(mode => ({ mode })))
  return format === 'unknown' ? undefined : format
}

/**
 * Parse FAC free text into meetingSchedule[] entries. Undefined when the
 * day text names no weekday.
 */
export function parseMeetingSchedule(
  source: MeetingScheduleSource
): MeetingScheduleEntry[] | undefined {
  if (typeof source.meetingDay !== 'string') return undefined
  const dayText = fold(source.meetingDay)
  const days = weekdaysIn(dayText)
  if (days.length === 0) return undefined

  const { groups, listed, defaultMode, ways, clubLines } = readModes(source)
  // "Last Thursday" (#2627): its own flag, because published readers read
  // weeksOfMonth as numbers 1-5. Only for one day: "2nd Thursday and last
  // Friday" cannot say which day the last week belongs to, so no cadence.
  const lastMention = LAST_WEEK.test(dayText)
  const lastWeek = lastMention && days.length === 1
  let cadence: Cadence | undefined
  if (lastMention) cadence = lastWeek ? 'monthly' : undefined
  else if (BIWEEKLY.test(dayText)) cadence = 'biweekly'
  else if (groups.length > 0) {
    const weeks = new Set(groups.flatMap(g => g.weeks))
    if (!EVERY_SECOND.test(dayText) || weeks.size > 1) cadence = 'monthly'
  } else if (!UNCERTAIN_CADENCE.test(dayText)) cadence = 'weekly'

  // Months the whole club meets, for entries split by line.
  const dayMonths = seasonMonthsIn(
    source.meetingDay,
    source.meetingTime,
    ...clubLines
  )

  const slots = timeSlotsIn(source.meetingTime)
  const perDay = daySlotsIn(source.meetingTime)
  const slotFor = (day: MeetingWeekday, index: number): Slot =>
    (perDay
      ? (perDay.byDay.get(day) ?? perDay.fallback)
      : slots.length === days.length
        ? slots[index]
        : slots[0]) ?? {}

  // Two or more times that pair with no day: only the first is published,
  // so say it is not the whole story (#2627).
  const uncertain =
    !perDay && slots.length > 1 && slots.length !== days.length
      ? true
      : undefined
  const timeZone = timeZoneIn(source.meetingTime)
  const restricted = isRestricted(source.meetingDay, source.meetingTime, listed)
    ? true
    : undefined
  const months = seasonMonthsIn(source.meetingDay, source.meetingTime, listed)
  const exceptHolidays = skipsHolidays(
    source.meetingDay,
    source.meetingTime,
    listed
  )
    ? true
    : undefined

  const entries: MeetingScheduleEntry[] = []
  days.forEach((day, index) => {
    const { startTime, endTime } = slotFor(day, index)
    if (ways) {
      // A line's weekdays limit it only when they are meeting days.
      const onDay = ways.filter(way => {
        const named = way.days.filter(d => days.includes(d))
        return named.length === 0 || named.includes(day)
      })
      if (onDay.length === 0) {
        entries.push(
          compact({
            day,
            cadence,
            startTime,
            endTime,
            timeZone,
            mode: defaultMode,
            restricted,
            uncertain,
            months: dayMonths,
            exceptHolidays,
          })
        )
      }
      for (const way of onDay) {
        const own = wayEntry(way)
        // What the day text says still holds for a way with no weeks.
        const fromDay = way.weeks.length === 0
        entries.push(
          compact({
            day,
            startTime,
            endTime,
            timeZone,
            restricted,
            uncertain,
            exceptHolidays,
            ...own,
            cadence:
              own.cadence ??
              (lastWeek || cadence === 'biweekly' ? cadence : undefined),
            lastWeek: own.lastWeek ?? (fromDay && lastWeek ? true : undefined),
            months: own.months ?? dayMonths,
          } as MeetingScheduleEntry)
        )
      }
    } else if (cadence === 'monthly') {
      const monthly: WeekGroup[] = groups.length > 0 ? groups : [{ weeks: [] }]
      for (const [k, group] of monthly.entries()) {
        entries.push(
          compact({
            day,
            cadence,
            weeksOfMonth: group.weeks.length > 0 ? group.weeks : undefined,
            lastWeek: lastWeek && k === 0 ? true : undefined,
            startTime,
            endTime,
            timeZone,
            mode: group.mode ?? defaultMode,
            restricted,
            uncertain,
            months,
            exceptHolidays,
          })
        )
      }
    } else {
      entries.push(
        compact({
          day,
          cadence,
          startTime,
          endTime,
          timeZone,
          mode: defaultMode,
          restricted,
          uncertain,
          months,
          exceptHolidays,
        })
      )
    }
  })
  return entries
}
