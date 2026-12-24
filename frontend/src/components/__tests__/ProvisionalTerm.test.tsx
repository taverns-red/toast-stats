/* The word "provisional" explains itself. In repeated rows it has a hover-only
   tooltip (no tab stop, no tap target); a one-off place such as the note
   under a table also opens on focus and tap. */
import React from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  DistinguishedBasisNote,
  DistinguishedCount,
} from '../DistinguishedCount'
import { BottomSheet } from '../BottomSheet'

afterEach(() => cleanup())

const TEXT =
  'A provisional club is not fully Distinguished yet. It meets every requirement except the April renewals.'

describe('provisional term', () => {
  it('in a row has a hover tooltip and a screen-reader note, not a button', async () => {
    render(<DistinguishedCount confirmed={1} provisional={14} />)
    const extra = screen.getByTestId('distinguished-provisional')
    expect(extra).toHaveTextContent('+14 provisional')
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByTitle(TEXT)).toBeNull()
    await userEvent.setup().hover(screen.getByText('provisional'))
    expect(screen.getByRole('tooltip')).toHaveTextContent(TEXT)
    expect(extra).toHaveTextContent(
      /meets everything except the April renewals/
    )
  })

  it('in the note opens its explanation on keyboard focus', async () => {
    const user = userEvent.setup()
    render(<DistinguishedBasisNote />)
    await user.tab()
    const term = screen.getByRole('button', { name: 'provisional' })
    expect(term).toHaveFocus()
    expect(screen.getByRole('tooltip')).toHaveTextContent(TEXT)
    expect(screen.getByRole('tooltip')).toHaveClass('text-left')
    expect(term).toHaveAttribute(
      'aria-describedby',
      screen.getByRole('tooltip').id
    )
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('in the note opens on a tap', () => {
    render(<DistinguishedBasisNote />)
    fireEvent.click(screen.getByRole('button', { name: 'provisional' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(TEXT)
  })

  it('in a sheet, Escape closes the tooltip before the sheet', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <BottomSheet isOpen onClose={onClose} title="Distinguished clubs">
        <DistinguishedBasisNote />
      </BottomSheet>
    )
    await user.click(screen.getByRole('button', { name: 'provisional' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
