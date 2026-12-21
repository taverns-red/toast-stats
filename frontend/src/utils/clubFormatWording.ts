/**
 * Text shown beside a club's meeting format (#3458). Red District's wording,
 * unchanged: clubFormatWording.test.ts compares it with the vendored
 * club-format-wording.md. Edit it there first.
 */
export const CLUB_FORMAT_LABELS = {
  'in-person': 'In person',
  online: 'Online',
  hybrid: 'Hybrid',
} as const

export const FORMAT_NOT_LISTED_NOTE =
  'Format not listed. Contact the club to find out whether it meets online, in person or both.'

export const VIRTUAL_ATTENDANCE_NOTE =
  'This club lists a meeting place, and its listing says you can also attend online. Ask the club how.'

export const LISTED_WRONG = {
  en: {
    title: 'Listed wrong?',
    body: 'Update your club\'s meeting location in Toastmasters Club Central and write exactly one of these: "Online only", "Hybrid: <place>" or "In person: <place>". The change shows here within a day.',
  },
  fr: {
    title: 'Mal indiqué?',
    body: "Modifiez le lieu de réunion de votre club dans Club Central de Toastmasters et écrivez exactement l'une de ces mentions : « En ligne seulement », « Hybride : <lieu> » ou « En personne : <lieu> ». Le changement s'affiche ici d'ici un jour.",
  },
} as const
