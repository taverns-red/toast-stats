/**
 * InfoTooltip opens below its trigger when a scrolling ancestor would clip it
 * above (#3446).
 *
 * The clubs table's scroller (`.dt-scroll`, overflow-x auto, which makes
 * overflow-y auto too) cut off the top of a first-row reason panel: the panel
 * sits above the button, and the scroller's top edge was only a few px above
 * the row. jsdom has no layout, so `getBoundingClientRect` is stubbed with
 * the boxes measured on the PR preview: scroller top 100, trigger top 110,
 * panel 96 px tall.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom'
import InfoTooltip from '../InfoTooltip'

type Box = { top: number; left: number; width: number; height: number }

const rect = ({ top, left, width, height }: Box): DOMRect =>
  ({
    top,
    left,
    width,
    height,
    bottom: top + height,
    right: left + width,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

let real: typeof HTMLElement.prototype.getBoundingClientRect
let triggerTop = 110

beforeEach(() => {
  real = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.dataset.testid === 'scroller')
      return rect({ top: 100, left: 0, width: 600, height: 400 })
    if (this.getAttribute('role') === 'tooltip')
      return rect({ top: triggerTop - 104, left: 200, width: 224, height: 96 })
    if (this.tagName === 'BUTTON')
      return rect({ top: triggerTop, left: 305, width: 14, height: 14 })
    return rect({ top: 0, left: 0, width: 0, height: 0 })
  }
})

afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = real
  triggerTop = 110
})

const renderInScroller = () =>
  render(
    <div data-testid="scroller" style={{ overflowX: 'auto' }}>
      <InfoTooltip label="the health of Alpha" text="Fewer than 8 members." />
    </div>
  )

const open = () =>
  fireEvent.click(
    screen.getByRole('button', { name: 'About the health of Alpha' })
  )

describe('InfoTooltip flips below when clipped above (#3446)', () => {
  it('opens below the trigger near the top of a scroller', () => {
    renderInScroller()
    open()
    expect(screen.getByRole('tooltip')).toHaveAttribute(
      'data-placement',
      'below'
    )
  })

  it('stays above when the scroller has room above the trigger', () => {
    triggerTop = 300
    renderInScroller()
    open()
    expect(screen.getByRole('tooltip')).not.toHaveAttribute(
      'data-placement',
      'below'
    )
  })
})
