import { expect, type Page } from '@playwright/test'

/* #3100 (M2) — "What it takes" prints Toastmasters International's published
 * reinstatement contact: renewals@toastmasters.org and +1 720-439-5050. They
 * are TI's own office, not a person, so the growth pages' privacy checks
 * (no email, no phone) allow exactly these two and nothing else. */

export const TI_RENEWALS_EMAIL = 'renewals@toastmasters.org'
export const TI_RENEWALS_PHONE = '+1 720-439-5050'

/** The page text with TI's renewals contact taken out, for privacy checks. */
export function withoutTiRenewalsContact(text: string): string {
  return text
    .split(TI_RENEWALS_EMAIL)
    .join('')
    .split(TI_RENEWALS_PHONE)
    .join('')
}

/** The mailto and tel links exist once each and flow inside their sentence:
 *  no taller than 1.35 times the paragraph's line height (#3497). WCAG 2.5.8
 *  exempts in-sentence links from the 44px target size. */
export async function assertTiRenewalsLinks(page: Page): Promise<void> {
  const steps = page.getByTestId('growth-reinstate-requirements')
  const links = [
    steps.locator('a[href="mailto:renewals@toastmasters.org"]'),
    steps.locator('a[href="tel:+17204395050"]'),
  ]
  for (const link of links) {
    await expect(link).toHaveCount(1)
    const { height, lineHeight } = await link.evaluate(a => {
      const p = a.parentElement!
      const style = getComputedStyle(p)
      const lh = parseFloat(style.lineHeight)
      return {
        height: a.getBoundingClientRect().height,
        lineHeight: Number.isNaN(lh) ? parseFloat(style.fontSize) * 1.2 : lh,
      }
    })
    expect(height).toBeGreaterThan(0)
    expect(height).toBeLessThanOrEqual(lineHeight * 1.35)
  }
}
