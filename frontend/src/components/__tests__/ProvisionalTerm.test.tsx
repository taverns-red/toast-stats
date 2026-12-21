/* The word "provisional" beside a count explains itself on hover, keyboard
   focus and touch. Inside another control it is plain text. */
import React from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DistinguishedCount } from '../DistinguishedCount'

afterEach(() => cleanup())

const TEXT =
  'A provisional club is not fully Distinguished yet. It meets every requirement except the April renewals.'

describe('provisional term', () => {
  it('reads "+N provisional" and opens its explanation on keyboard focus', async () => {
    const user = userEvent.setup()
    render(<DistinguishedCount confirmed={1} provisional={14} />)
    expect(screen.getByTestId('distinguished-provisional')).toHaveTextContent(
      '+14 provisional'
    )
    await user.tab()
    const term = screen.getByRole('button', { name: 'provisional' })
    expect(term).toHaveFocus()
    expect(screen.getByRole('tooltip')).toHaveTextContent(TEXT)
    expect(term).toHaveAttribute(
      'aria-describedby',
      screen.getByRole('tooltip').id
    )
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('opens on a tap', () => {
    render(<DistinguishedCount confirmed={1} provisional={14} />)
    fireEvent.click(screen.getByRole('button', { name: 'provisional' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(TEXT)
  })

  it('adds no control inside another control, and keeps the explanation', () => {
    render(
      <DistinguishedCount
        confirmed={1}
        provisional={14}
        {...({ plain: true } as object)}
      />
    )
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByTestId('distinguished-provisional')).toHaveTextContent(
      /meets everything except the April renewals/
    )
  })
})
