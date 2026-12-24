/**
 * The content gate holds a rankings file that shows 0 Distinguished clubs in
 * every district while the date's own club rows confirm at least one (#3650).
 * All zeros is legitimate early in a program year, so the clubs decide.
 */

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { runContentGate } from '../promotionContentGateIo.js'
import type { GateBucket } from '../promotionContentGateIo.js'
import type { RunManifestEntry } from '../runManifest.js'

const DATE = '2025-03-31'
const RANKINGS = `snapshots/${DATE}/all-districts-rankings.json`
const districtFile = (id: string) => `snapshots/${DATE}/district_${id}.json`

const json = (value: unknown) => Buffer.from(JSON.stringify(value))

const rankings = (counts: number[]) =>
  json({
    metadata: {},
    rankings: counts.map((distinguishedClubs, i) => ({
      districtId: `9${i + 1}`,
      distinguishedClubs,
    })),
  })

const district = (aprilRenewals: number, dcpGoals = 7) =>
  json({
    data: {
      snapshotDate: DATE,
      clubs: [
        {
          clubId: '9101',
          dcpGoals,
          membershipCount: 25,
          membershipBase: 20,
          aprilRenewals,
        },
      ],
    },
  })

function bucket(objects: Record<string, Buffer>): GateBucket {
  return {
    async getFiles(query) {
      const prefix = String(query.prefix ?? '')
      const delimiter = query.delimiter as string | undefined
      const prefixes = new Set<string>()
      const items: Array<Record<string, string>> = []
      for (const name of Object.keys(objects).sort()) {
        if (!name.startsWith(prefix)) continue
        const rest = name.slice(prefix.length)
        const cut = delimiter ? rest.indexOf(delimiter) : -1
        if (cut >= 0) prefixes.add(prefix + rest.slice(0, cut + 1))
        else
          items.push({
            name,
            size: String(objects[name]!.length),
            md5Hash: objects[name]!.toString('base64'),
          })
      }
      const shaped = items.map(i =>
        query.fields ? i : { name: i.name, metadata: i }
      )
      return query.autoPaginate === false
        ? [shaped, null, { prefixes: [...prefixes] }]
        : [shaped]
    },
    file(name) {
      return {
        async download() {
          const o = objects[name]
          if (!o) throw new Error(`No such object: ${name}`)
          return [o]
        },
      }
    },
  } as GateBucket
}

const gate = (staged: Record<string, Buffer>) =>
  runContentGate(bucket(staged), bucket({}), () => {}, { random: () => 0 })

const zeroFailures = async (staged: Record<string, Buffer>) =>
  (await gate(staged)).failures.filter(f => /confirm/.test(f.reason))

describe('runContentGate: all-zero rankings against the club rows (#3650)', () => {
  it('holds a date where a club is confirmed and every district shows 0', async () => {
    const staged = {
      [RANKINGS]: rankings([0, 0]),
      [districtFile('91')]: district(10),
      [districtFile('92')]: district(22),
    }
    expect((await gate(staged)).promote).toBe(false)
    expect((await zeroFailures(staged)).map(f => f.path)).toEqual([
      `${RANKINGS} ↔ district club rows`,
    ])
  })

  describe('only for rankings this run would move', () => {
    const staged = {
      [RANKINGS]: rankings([0, 0]),
      [districtFile('91')]: district(10),
      [districtFile('92')]: district(22),
      [`snapshots/${DATE}/region-rollups.json`]: json({ regions: [] }),
    }
    const confirmFailures = async (
      prod: Record<string, Buffer>,
      manifest?: RunManifestEntry[]
    ) =>
      (
        await runContentGate(bucket(staged), bucket(prod), () => {}, {
          random: () => 0,
          ...(manifest && { manifest }),
        })
      ).failures.filter(f => /confirm/.test(f.reason))

    const sameRankings = { [RANKINGS]: staged[RANKINGS]! }

    it('is skipped when only the region rollups differ', async () => {
      expect(await confirmFailures(sameRankings)).toEqual([])
    })

    it('runs when the rankings differ', async () => {
      expect(await confirmFailures({ [RANKINGS]: rankings([0]) })).toHaveLength(
        1
      )
    })

    it('runs when the run manifest lists the rankings', async () => {
      const sha256 = createHash('sha256')
        .update(staged[RANKINGS]!)
        .digest('hex')
      expect(
        await confirmFailures(sameRankings, [
          { path: RANKINGS, sha256, date: DATE, stage: 'transform' },
        ])
      ).toHaveLength(1)
    })
  })

  it('passes an all-zero date whose clubs confirm nothing', async () => {
    expect(
      await zeroFailures({
        [RANKINGS]: rankings([0, 0]),
        [districtFile('91')]: district(10),
        [districtFile('92')]: district(22, 2),
      })
    ).toEqual([])
  })

  it('does not read club rows once any district has a count', async () => {
    expect(
      await zeroFailures({
        [RANKINGS]: rankings([0, 3]),
        [districtFile('91')]: Buffer.from('{not json'),
      })
    ).toEqual([])
  })

  it('holds when a ranked district has no club rows to read', async () => {
    const result = await gate({
      [RANKINGS]: rankings([0, 0]),
      [districtFile('91')]: district(10),
    })
    expect(result.promote).toBe(false)
    expect((await zeroFailures({ [RANKINGS]: rankings([0, 0]) })).length).toBe(
      1
    )
  })

  it('excuses a district the date records as failed', async () => {
    expect(
      await zeroFailures({
        [RANKINGS]: rankings([0, 0]),
        [districtFile('91')]: district(10),
        [`snapshots/${DATE}/metadata.json`]: json({ failedDistricts: ['92'] }),
      })
    ).toEqual([])
  })

  it('counts only districts the rankings list', async () => {
    expect(
      await zeroFailures({
        [RANKINGS]: rankings([0]),
        [districtFile('91')]: district(10),
        [districtFile('99')]: district(22),
      })
    ).toEqual([])
  })

  it('passes a July date before any April renewal', async () => {
    const july = '2026-07-31'
    expect(
      await zeroFailures({
        [`snapshots/${july}/all-districts-rankings.json`]: rankings([0, 0]),
        [`snapshots/${july}/district_91.json`]: district(0),
        [`snapshots/${july}/district_92.json`]: district(0),
      })
    ).toEqual([])
  })

  it('fails closed on a district file it cannot read', async () => {
    const result = await gate({
      [RANKINGS]: rankings([0, 0]),
      [districtFile('91')]: Buffer.from('{not json'),
    })
    expect(result.promote).toBe(false)
    expect(result.failures.map(f => f.path).join()).toContain(
      'district club rows'
    )
  })
})
