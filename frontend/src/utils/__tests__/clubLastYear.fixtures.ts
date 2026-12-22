import type { ClubFigures } from '../clubLastYear'

export interface RowOptions {
  level1?: number
  level2?: number
  addLevel2?: number
  level3?: number
  level4?: number
  addLevel4?: number
  newMembers?: number
  addNewMembers?: number
  round1?: number
  round2?: number
  duesOct?: number
  duesApr?: number
  officerList?: number
}

/** A club-performance row with every goal column present. */
export function goalRow(o: RowOptions = {}): Record<string, string> {
  const cell = (n: number | undefined) => String(n ?? 0)
  return {
    'Club Number': '00009000001',
    'Level 1s': cell(o.level1),
    'Level 2s': cell(o.level2),
    'Add. Level 2s': cell(o.addLevel2),
    'Level 3s': cell(o.level3),
    'Level 4s, Path Completions, or DTM Awards': cell(o.level4),
    'Add. Level 4s, Path Completions, or DTM award': cell(o.addLevel4),
    'New Members': cell(o.newMembers),
    'Add. New Members': cell(o.addNewMembers),
    'Off. Trained Round 1': cell(o.round1),
    'Off. Trained Round 2': cell(o.round2),
    'Mem. dues on time Oct': cell(o.duesOct),
    'Mem. dues on time Apr': cell(o.duesApr),
    'Off. List On Time': cell(o.officerList),
  }
}

export function figures(o: Partial<ClubFigures> = {}): ClubFigures {
  return {
    members: 20,
    newMembers: 4,
    octoberRenewals: 15,
    aprilRenewals: 0,
    goals: 3,
    status: 'Active',
    ...o,
  }
}
