import { LISTED_WRONG } from '../../utils/clubFormatWording'

/** #3458 rule 4 — how a club fixes a wrong format, shown beside it. */
export function ListedWrongNote() {
  const { en, fr } = LISTED_WRONG
  return (
    <details className="listed-wrong">
      <summary>{en.title}</summary>
      <p>{en.body}</p>
      <p>
        <strong lang="fr-CA">{fr.title}</strong>{' '}
        <span lang="fr-CA">{fr.body}</span>
      </p>
    </details>
  )
}
