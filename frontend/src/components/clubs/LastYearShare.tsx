/** The link to copy for a club's "This year and last year" page (#3619). */
import { useState } from 'react'

export function LastYearShare({ clubId }: { clubId: string }) {
  const [status, setStatus] = useState('')
  const url = `${window.location.origin}/club/${clubId}/last-year?from=${clubId}`

  const copy = () => {
    const failed = () => setStatus('Select the link to copy it.')
    if (!navigator.clipboard) return failed()
    navigator.clipboard.writeText(url).then(() => setStatus('Copied'), failed)
  }

  return (
    <section aria-labelledby="last-year-share">
      <h2 id="last-year-share">Share this page</h2>
      <p className="club-last-year__sub">
        Bring it to your next club meeting, or invite another club to look at
        its own numbers.
      </p>
      <div className="club-last-year__share">
        <output className="club-last-year__url">{url}</output>
        <button type="button" className="club-last-year__copy" onClick={copy}>
          Copy link
        </button>
        <span role="status">{status}</span>
      </div>
    </section>
  )
}
