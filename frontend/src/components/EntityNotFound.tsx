import { districtDisplayName } from '@taverns-red/shared-contracts'
import React from 'react'
import NotFoundPanel from './NotFoundPanel'
import { buildDistrictSectionUrl } from '../config/districtSections'
import { areaNotInDivision, unitNotInDistrict } from '../utils/displayFormat'

interface DivisionNotFoundProps {
  districtId: string
  divId: string
}

/** Not-found panel for a division id the district does not have. */
export const DivisionNotFound: React.FC<DivisionNotFoundProps> = ({
  districtId,
  divId,
}) => (
  <NotFoundPanel
    heading={unitNotInDistrict(`Division ${divId.toUpperCase()}`, districtId)}
    message="Check the division letter in the link, or open the district to see its divisions."
    suggestionsLead={`Go to ${districtDisplayName(districtId)}:`}
    suggestions={[
      {
        label: `${districtDisplayName(districtId)} divisions`,
        to: buildDistrictSectionUrl(districtId, 'divisions'),
      },
      {
        label: `${districtDisplayName(districtId)} overview`,
        to: buildDistrictSectionUrl(districtId, ''),
      },
    ]}
  />
)

interface AreaNotFoundProps extends DivisionNotFoundProps {
  areaId: string
}

/** Not-found panel for an area id the division does not have. */
export const AreaNotFound: React.FC<AreaNotFoundProps> = ({
  districtId,
  divId,
  areaId,
}) => (
  <NotFoundPanel
    heading={areaNotInDivision(
      areaId.toUpperCase(),
      divId.toUpperCase(),
      districtId
    )}
    message="Check the area number in the link, or open the division to see its areas."
    suggestionsLead="Go to:"
    suggestions={[
      {
        label: `Division ${divId.toUpperCase()}`,
        to: `/district/${districtId}/division/${divId}`,
      },
      {
        label: `${districtDisplayName(districtId)} divisions`,
        to: buildDistrictSectionUrl(districtId, 'divisions'),
      },
    ]}
  />
)
