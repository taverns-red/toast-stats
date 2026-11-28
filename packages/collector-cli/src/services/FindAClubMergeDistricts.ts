/**
 * The districts `collector-cli merge-find-a-club` merges when it is given no
 * --districts list: those with both a FAC file and a snapshot file, less
 * any the date's rankings don't name (FindAClubMergeDistricts.test.ts).
 */

import { readdir } from 'node:fs/promises'
import { onlyRanked, readRankedDistricts } from './rankedDistricts.js'

const FILE_PATTERN = /^district_(.+)\.json$/

async function districtIds(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => []))
    .map(f => FILE_PATTERN.exec(f)?.[1])
    .filter((id): id is string => Boolean(id))
}

export async function discoverFacMergeDistricts(
  facDir: string,
  snapshotDir: string
): Promise<string[]> {
  const snapshotIds = new Set(await districtIds(snapshotDir))
  const paired = (await districtIds(facDir)).filter(id => snapshotIds.has(id))
  return onlyRanked(paired, await readRankedDistricts(snapshotDir)).sort()
}
