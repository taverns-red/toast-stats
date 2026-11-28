/**
 * The districts `collector-cli merge-find-a-club` merges when it is given no
 * --districts list: those with both a FAC file and a snapshot file.
 */

import { readdir } from 'node:fs/promises'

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
  return (await districtIds(facDir)).filter(id => snapshotIds.has(id)).sort()
}
