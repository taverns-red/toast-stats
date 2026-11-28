import { describe, it, expect, afterEach } from 'vitest'
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'
import { Tooltip, InfoIcon } from '../Tooltip'

afterEach(() => cleanup())

describe('Tooltip opens by keyboard and by tap on any child (#3281)', () => {
  it('a non-focusable icon child becomes a named, focusable trigger', async () => {
    const user = userEvent.setup()
    render(
      <Tooltip
        content="Awards summed across clubs"
        label="About awards"
        delay={0}
      >
        <InfoIcon />
      </Tooltip>
    )

    await user.tab()

    const trigger = screen.getByRole('button', { name: 'About awards' })
    expect(trigger).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Awards summed across clubs'
    )
    expect(trigger).toHaveAttribute('aria-describedby')
  })

  it('a non-focusable text child is named by its text', async () => {
    const user = userEvent.setup()
    render(
      <Tooltip content="Rank among all districts" delay={0}>
        <span>#3 of 120</span>
      </Tooltip>
    )

    await user.tab()

    expect(screen.getByRole('button', { name: '#3 of 120' })).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toBeInTheDocument()
  })

  it('Escape closes it and leaves focus on the trigger; Enter and Space toggle it', async () => {
    const user = userEvent.setup()
    render(
      <Tooltip content="Explained" label="About this" delay={0}>
        <InfoIcon />
      </Tooltip>
    )
    await user.tab()
    const trigger = screen.getByRole('button', { name: 'About this' })
    await screen.findByRole('tooltip')

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{Enter}')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    await user.keyboard(' ')
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
  })

  it('a tap opens it at once and a second tap closes it', () => {
    const { container } = render(
      <Tooltip content="Tapped open" label="About taps">
        <InfoIcon />
      </Tooltip>
    )
    const icon = container.querySelector('svg')!

    fireEvent.click(icon)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Tapped open')

    fireEvent.click(icon)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('a press outside closes a tapped-open tooltip', () => {
    const { container } = render(
      <div>
        <Tooltip content="Tapped open" label="About taps">
          <InfoIcon />
        </Tooltip>
        <p>Elsewhere</p>
      </div>
    )
    fireEvent.click(container.querySelector('svg')!)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()

    fireEvent.pointerDown(screen.getByText('Elsewhere'))
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('a focusable child stays the only tab stop', async () => {
    const user = userEvent.setup()
    render(
      <Tooltip content="More about it" delay={0}>
        <button type="button" aria-label="More info">
          <InfoIcon />
        </button>
      </Tooltip>
    )

    await user.tab()
    expect(screen.getByRole('button', { name: 'More info' })).toHaveFocus()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(await screen.findByRole('tooltip')).toBeInTheDocument()

    await user.tab()
    expect(document.body).toHaveFocus()
  })

  it('keyboard focus opens it at once, so a screen reader hears the description', async () => {
    const user = userEvent.setup()
    render(
      <Tooltip content="Read on focus" label="About focus">
        <InfoIcon />
      </Tooltip>
    )

    await user.tab()

    const trigger = screen.getByRole('button', { name: 'About focus' })
    expect(trigger).toHaveAttribute('aria-describedby')
    expect(screen.getByRole('tooltip')).toHaveTextContent('Read on focus')
  })

  it('holding Enter down does not flicker it', async () => {
    const user = userEvent.setup()
    render(
      <Tooltip content="Held" label="About holding" delay={0}>
        <InfoIcon />
      </Tooltip>
    )
    await user.tab()
    const trigger = screen.getByRole('button', { name: 'About holding' })
    await screen.findByRole('tooltip')

    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(screen.getByRole('tooltip')).toBeInTheDocument()

    fireEvent.keyDown(trigger, { key: 'Enter', repeat: true })
    expect(screen.getByRole('tooltip')).toBeInTheDocument()

    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.keyDown(trigger, { key: ' ', repeat: true })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('a trigger it owns keeps its line height and a 44px hit area', () => {
    const { container } = render(
      <div>
        <Tooltip content="Owned" label="About owned">
          <InfoIcon />
        </Tooltip>
        <Tooltip content="Not owned">
          <button type="button">Own button</button>
        </Tooltip>
      </div>
    )

    const owned = screen.getByRole('button', { name: 'About owned' })
    expect(owned).toHaveClass(
      'info-tooltip__trigger',
      'info-tooltip__trigger--fit'
    )
    const ownButton = screen.getByRole('button', { name: 'Own button' })
    expect(ownButton.parentElement).not.toHaveClass('info-tooltip__trigger')
    expect(container.querySelectorAll('.info-tooltip__trigger')).toHaveLength(1)
  })

  it('mouse hover still opens it and leaving closes it', async () => {
    const { container } = render(
      <Tooltip content="Hovered" label="About hover" delay={0}>
        <InfoIcon />
      </Tooltip>
    )
    const icon = container.querySelector('svg')!

    fireEvent.mouseOver(icon)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Hovered')

    fireEvent.mouseOut(icon)
    await waitFor(() =>
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    )
  })
})
