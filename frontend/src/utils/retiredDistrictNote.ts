import { districtDisplayName } from '@taverns-red/shared-contracts'
import { formatLongDate } from './dateFormatting'

/** Ron's note for a closed club filed under a retired district. The id is
 *  printed as the row label and club hero print it, so "09" reads
 *  "District 9" (rollupReinstate.test: "names the district as its row label
 *  does"). */
export function retiredDistrictNote(
  districtId: string,
  retiredOn: string
): string {
  return `${districtDisplayName(districtId)} was retired on ${formatLongDate(retiredOn)}.`
}
