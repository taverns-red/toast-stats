/**
 * Does a Find-a-Club listing name a meeting place (#3458)? Ported from Red
 * District's `namesMeetingPlace`, so the two sites agree. Held to the shared
 * cases by FacMeetingPlace.test.ts. Only a yes or no leaves this module.
 */
import {
  stripLinks,
  stripMeetingCredentials,
  stripPhoneNumbers,
  clubMeetingFormat,
} from '@taverns-red/shared-contracts'
import type { MeetingScheduleEntry } from '@taverns-red/shared-contracts'
import {
  listingMode,
  meetingModeFromText,
  type MeetingScheduleSource,
} from './FacMeetingSchedule.js'

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

const CIVIC_NUMBER =
  /\b\d{1,6}[a-z]?,?(?:\s+[\w'.-]+){0,3}?\s+(?:rue|st|street|ave|avenue|rd|road|dr|drive|blvd|boul|boulevard|ch|chemin|rte|route|way|lane|ln|cres|crescent|pl|place|pkwy|parkway|ct|court|cote|hwy|highway|terrace|square|driveway)\b/
const PLACE_NOUN =
  /\b(?:centre|center|centres|hall|church|eglise|paroisse|parish|chapel|campus|library|bibliotheque|school|ecole|college|cegep|university|universite|room|salle|complex|complexe|pavillon|community|communautaire|plant|building|batiment|edifice|restaurant|cafe|pub|hotel|tower|floor|etage|residence|manor|mall|arena)\b/
const NO_PLACE =
  /^(?:contact(?: us)?|to be determined|tbd|tba|n\/?a|suspended|see website|varies|various)$/
/** A contact instruction: not a meeting place. Matched on folded text. */
const CONTACT_CUE =
  /\bcontact\w*|\bcall(?:ing)?\b|\be-?mail\w*|\bcourriel\b|\btext\b|\bwhats\s?app\b|\bwechat\b|\btelegram\b|\bskype\b|\bline id\b|\bc\/o\b|\battn\b|@\w|\btel\b|\bphone\b|\btelephone\b|\bcommuniqu\w*|\becri(?:re|vez)\b|\bappel(?:er|ez)\b|\bdemand(?:er|ez)\b|\bjoindre\b|\bjoignez\b|\bs'adresser\b|\baux soins de\b|\ba\/s\b|\bhost:|\borgani[sz]er:|\bco-?ordinator:|\bhote\s*:|\bresponsable\s*:/
const ROLE_THEN_WORD =
  /\b(?:hosted\s+by|organi[sz]ed\s+by|host|organi[sz]er|co-?ordinator|h[oô]te|anim[ée]e?\s+par|responsable|rejoindre|rejoignez|joindre|joignez)\s+(?:(?:avec|à|au|aux)\s+)?([A-ZÀ-ÖØ-Ý][\w'’À-ÿ-]*)/gi
const ROLE_NOT_A_NAME =
  /^(?:street|st|avenue|ave|road|rd|drive|dr|way|lane|place|hall|house)$/i
const CONTACT_VERB_THEN_WORD =
  /\b(?:contact|call|text|email|ask(?:\s+for)?)\s+([A-Z][a-z]+)/gi
const NOT_A_NAME = new Set(
  'us the club our for to via me officers nous zoom teams google webex'.split(
    ' '
  )
)

/** A capitalised word after a contact verb or role: a person's name. */
function namesSomeone(clause: string): boolean {
  const isName = (word: string): boolean =>
    /^[A-ZÀ-ÖØ-Ý]/.test(word) && !NOT_A_NAME.has(word.toLowerCase())
  for (const [, word = ''] of clause.matchAll(ROLE_THEN_WORD)) {
    if (isName(word) && !ROLE_NOT_A_NAME.test(word)) return true
  }
  for (const [, word = ''] of clause.matchAll(CONTACT_VERB_THEN_WORD)) {
    if (isName(word)) return true
  }
  return false
}

const isContact = (clause: string): boolean =>
  namesSomeone(clause) || CONTACT_CUE.test(fold(clause))

/** Links, passcodes and phone numbers out. */
const scrub = (clause: string): string =>
  stripPhoneNumbers(stripMeetingCredentials(stripLinks(clause))).trim()

/** The clauses that can name a place, contact instructions left out. */
function placeClauses(text: string): string[] {
  return text
    .split(/<br\s*\/?>/i)
    .flatMap(line => line.replace(/<[^>]*>/g, ' ').split(/[,;]/))
    .filter(clause => !isContact(clause))
    .map(scrub)
    .filter(clause => clause !== '' && !isContact(clause))
}

/** A civic number with a street word, or a number then a name. */
function isAddress(text: string | null | undefined): boolean {
  const folded = fold(text ?? '')
  return (
    CIVIC_NUMBER.test(folded) || /^\s*\d{1,6}[a-z]?[\s,-]+[a-z]{2}/.test(folded)
  )
}

function namesVenue(folded: string): boolean {
  const bare = folded
    .replace(/[^a-z/ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return (
    bare.replace(/[^a-z]/g, '').length >= 3 &&
    !NO_PLACE.test(bare) &&
    (CIVIC_NUMBER.test(folded) || PLACE_NOUN.test(folded))
  )
}

/**
 * The Location, less its contact clauses, names a venue or an address, or the
 * Street is an address. A Location that is only a contact instruction says
 * where to ask, so the Street beside it does not count.
 */
export function namesMeetingPlace(
  location: string | null | undefined,
  street: string | null | undefined
): boolean {
  if (typeof location !== 'string' || location.trim() === '') {
    return isAddress(street)
  }
  const kept = placeClauses(location)
  if (kept.length === 0) return false
  const folded = fold(kept.join(', '))
  return namesVenue(folded) || isAddress(folded) || isAddress(street)
}

/** Online services the schedule parser doesn't read as online. */
const ONLINE_SERVICE =
  /google\s*meet(?:\s+(?:meeting\s+)?room)?|\bdiscord\b|\bvisio[\s-]?conf[ée]rence\w*|\br[ée]unions?\s+[àa]\s+distance/gi

/** A street word after a civic number, or a building noun. */
const namesStreetOrBuilding = (text: string): boolean =>
  CIVIC_NUMBER.test(fold(text)) || PLACE_NOUN.test(fold(text))

/**
 * Do the listing's words say online only? Such a club has no meeting place to
 * show, whatever old address it keeps (FacMeetingPlace.test.ts).
 */
export function saysOnlineOnly(
  listing: MeetingScheduleSource,
  schedule: readonly MeetingScheduleEntry[] | undefined
): boolean {
  const mode = schedule ? clubMeetingFormat(schedule) : listingMode(listing)
  if (mode === 'online') return true
  const location = listing.location?.trim() ?? ''
  const words = [listing.meetingDay, listing.meetingTime, location]
  const saysInPerson = words.some(text => {
    const said = meetingModeFromText(text)
    return said === 'hybrid' || said === 'in-person'
  })
  if (!saysInPerson && words.some(text => text?.match(ONLINE_SERVICE))) {
    return !namesMeetingPlace(location.replace(ONLINE_SERVICE, ' '), null)
  }
  // With no Location the Street may hold only words: "2 online meetings".
  const street = listing.street ?? ''
  return (
    location === '' &&
    meetingModeFromText(street) === 'online' &&
    !namesStreetOrBuilding(street)
  )
}
