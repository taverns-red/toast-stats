import React from 'react'
import { districtDisplayName } from '@taverns-red/shared-contracts'
import { hasDescriptiveName } from '../utils/districtName'

/** Link text whose accessible name always says "District" and contains the
 *  visible label (WCAG 2.5.3, #2648): "D93 (District 93)". */
export const DistrictLinkText: React.FC<{ id: string; name: string }> = ({
  id,
  name,
}) => {
  if (hasDescriptiveName(name)) {
    return /district/i.test(name) ? (
      <>{districtDisplayName(name)}</>
    ) : (
      <>
        <span className="sr-only">{districtDisplayName(id)}, </span>
        {name}
      </>
    )
  }
  if (id === 'U') return <>Undistricted</>
  const n = /^\d+$/.test(id) ? Number(id) : id
  return (
    <>
      D{n} <span className="sr-only">({districtDisplayName(id)})</span>
    </>
  )
}

export default DistrictLinkText
