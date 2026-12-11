/**
 * The content gate refuses a free-text club `location` in files the run
 * wrote (#3472). Clubs type a contact person into TI's Location, and #3471
 * (#3460) stopped the collector writing it; this keeps a regression from
 * reaching the public CDN. Only dates written in the current run are
 * checked: a check with `expectedSha256` is a run-manifest object. Past
 * dates stay as they are until the cleanup in #3460 runs.
 *
 * The failure names the date, file and club id, and never the text.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import {
  checkObject,
  classifyObject,
  type CheckContext,
  type StoredObject,
} from '../promotionContentGate.js'

const CTX: CheckContext = {
  latestSnapshotDate: null,
  availableDates: [],
  clubHistoryShards: { staging: [], prod: [] },
}

// A synthetic name stands in for what a club types there.
const TEXT = 'Call Pat Example on site'

const plain = (value: unknown): StoredObject => ({
  bytes: Buffer.from(JSON.stringify(value)),
})

/** Check `value` as a run-manifest object (written this run) or not. */
function gate(p: string, value: unknown, written: boolean): string | null {
  const object = plain(value)
  const sha = createHash('sha256').update(object.bytes).digest('hex')
  return checkObject(
    {
      path: p,
      kind: classifyObject(p)!,
      ...(written ? { expectedSha256: sha } : {}),
    },
    object,
    null,
    CTX
  )
}

const SNAPSHOT = 'snapshots/2026-10-08/district_61.json'
const ANALYTICS = 'snapshots/2026-10-08/analytics/district_61_analytics.json'
const REPORTS = 'snapshots/2026-10-20/district_61_reports.json'

const snapshot = (club: Record<string, unknown>) => ({
  districtId: '61',
  data: { clubs: [{ clubId: '180' }, club] },
})
const analytics = (club: Record<string, unknown>) => ({
  metadata: {
    schemaVersion: '1.0.0',
    computedAt: '2026-10-09T12:00:00.000Z',
    snapshotDate: '2026-10-08',
    districtId: '61',
  },
  data: { districtId: '61', allClubs: [{ clubId: '180' }, club] },
})

const recorded = (): {
  sections: Record<string, { records: Array<Record<string, unknown>> }>
} =>
  JSON.parse(
    readFileSync(
      path.join(
        process.cwd(),
        'scripts/lib/__tests__/fixtures/district-reports/district_61_reports.json'
      ),
      'utf-8'
    )
  )

describe('checkObject — no free-text location in files written this run (#3472)', () => {
  it('holds a snapshot whose clubs[] carry a location, naming date, file and club', () => {
    const failure = gate(
      SNAPSHOT,
      snapshot({ clubId: '1234', location: TEXT }),
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('2026-10-08')
    expect(failure).toContain('district_61.json')
    expect(failure).toContain('1234')
    expect(failure).not.toContain('Pat')
    expect(failure).not.toContain(TEXT)
  })

  it('holds a clubs[] row that has the key even when it is empty', () => {
    expect(
      gate(SNAPSHOT, snapshot({ clubId: '1234', location: '' }), true)
    ).toMatch(/#3472/)
  })

  it('holds an analytics file whose allClubs[] carry a location', () => {
    const failure = gate(
      ANALYTICS,
      analytics({ clubId: '1234', location: TEXT }),
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('district_61_analytics.json')
    expect(failure).toContain('1234')
    expect(failure).not.toContain('Pat')
  })

  it('holds a reports sidecar with a non-empty location, never printing it', () => {
    const v = recorded()
    const record = v.sections['aprilDuesRenewal']!.records[0]!
    record['location'] = TEXT
    const failure = gate(REPORTS, v, true)
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('2026-10-20')
    expect(failure).toContain('district_61_reports.json')
    expect(failure).toContain(String(record['club']))
    expect(failure).not.toContain('Pat')
  })

  it('passes a reports sidecar whose location is the empty string', () => {
    const v = recorded()
    for (const s of Object.values(v.sections)) {
      for (const r of s.records ?? []) if ('location' in r) r['location'] = ''
    }
    expect(gate(REPORTS, v, true)).toBeNull()
  })

  it('passes clubs[] and allClubs[] with no location key', () => {
    expect(gate(SNAPSHOT, snapshot({ clubId: '2' }), true)).toBeNull()
    expect(gate(ANALYTICS, analytics({ clubId: '2' }), true)).toBeNull()
  })

  it('does not check a file the run did not write (past dates)', () => {
    expect(
      gate(SNAPSHOT, snapshot({ clubId: '2', location: TEXT }), false)
    ).toBeNull()
    expect(
      gate(ANALYTICS, analytics({ clubId: '2', location: TEXT }), false)
    ).toBeNull()
    const v = recorded()
    v.sections['aprilDuesRenewal']!.records[0]!['location'] = TEXT
    expect(gate(REPORTS, v, false)).toBeNull()
  })
})
