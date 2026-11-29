/**
 * The area name the What Changed feed uses, from TI's raw area id ("Area 01").
 * Shared by the area-status lines and the club-visit lines so the two agree
 * on one page.
 */
export function areaEntityName(areaId: string): string {
  return `Area ${areaId}`
}
