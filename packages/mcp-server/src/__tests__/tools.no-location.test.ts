/**
 * #3460 — no MCP tool returns Find a Club's free-text Location.
 *
 * Clubs type a contact person there, so the collector stops publishing it,
 * but snapshots already on the CDN still carry it. Every tool that returns
 * club records drops the field, whatever the file holds. The name below is
 * fictional.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseToolText } from '../tools/envelope.js'
import { TOOLS } from '../tools/tools.js'
import { BASE, makeClient } from './_fixture-fetch.js'
import { FIXTURE_ROUTES } from './_fixture-routes.js'

const NAME = 'Jane Example'
const SNAPSHOT_PATH = '/snapshots/2026-06-08/district_61.json'
const fixtureDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '__fixtures__'
)
const read = (file: string): string =>
  readFileSync(join(fixtureDir, file), 'utf8')

/** The committed snapshot with a Location on every club row, as old files have. */
function snapshotWithLocation(): string {
  const snap = JSON.parse(read('district-snapshot.json')) as {
    data: {
      clubs: Record<string, unknown>[]
      clubPerformance?: Record<string, unknown>[]
    }
  }
  for (const club of snap.data.clubs) {
    club['location'] = `Library room 2\nask ${NAME}`
  }
  for (const row of snap.data.clubPerformance ?? []) {
    row['location'] = `(${NAME})`
  }
  return JSON.stringify(snap)
}

const fetchWithLocation = (async (input: string | URL | Request) => {
  const path = String(input).replace(BASE, '')
  if (path === SNAPSHOT_PATH) {
    return new Response(snapshotWithLocation(), { status: 200 })
  }
  const file = FIXTURE_ROUTES[path]
  if (!file) return new Response('not found', { status: 404 })
  return new Response(read(file), { status: 200 })
}) as typeof fetch

async function call(name: string, args: Record<string, unknown>) {
  const tool = TOOLS.find(t => t.name === name)
  if (!tool) throw new Error(`tool not registered: ${name}`)
  const result = await tool.handler(makeClient(fetchWithLocation), args)
  return {
    text: result.content[0]!.text,
    env: parseToolText(result) as {
      available: boolean
      data: { data: { clubs: Record<string, unknown>[] } }
    },
  }
}

/** Every key anywhere in a JSON value. */
function keysOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach(v => keysOf(v, out))
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.push(k)
      keysOf(v, out)
    }
  }
  return out
}

describe('MCP tools never return location (#3460)', () => {
  it('the planted snapshot carries the name (precondition)', () => {
    expect(snapshotWithLocation()).toContain(NAME)
  })

  it('get-district-snapshot drops location from every record', async () => {
    const { text, env } = await call('get-district-snapshot', {
      districtId: '61',
      date: '2026-06-08',
    })
    expect(env.available).toBe(true)
    expect(env.data.data.clubs.length).toBeGreaterThan(0)
    expect(keysOf(env)).not.toContain('location')
    expect(text).not.toContain(NAME)
    // Everything else is still returned.
    expect(env.data.data.clubs[0]).toHaveProperty('clubName')
    expect(env.data.data.clubs[0]).toHaveProperty('address')
  })

  // #3593: files published before the collector change carry the street.
  it('get-district-snapshot drops the street and keeps the city', async () => {
    expect(snapshotWithLocation()).toContain('"street"')
    const { env } = await call('get-district-snapshot', {
      districtId: '61',
      date: '2026-06-08',
    })
    expect(keysOf(env)).not.toContain('street')
    expect(keysOf(env)).toContain('city')
  })

  it('get-club-health returns no location', async () => {
    const { text, env } = await call('get-club-health', { districtId: '61' })
    expect(env.available).toBe(true)
    expect(keysOf(env)).not.toContain('location')
    expect(text).not.toContain(NAME)
  })
})
