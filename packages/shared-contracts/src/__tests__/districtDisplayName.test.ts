import { describe, expect, it } from 'vitest'
import { districtDisplayName } from '../index.js'

describe('districtDisplayName', () => {
  it('drops the leading zero TI puts on a single-digit district id', () => {
    expect(districtDisplayName('09')).toBe('District 9')
    expect(districtDisplayName('01')).toBe('District 1')
  })

  it('leaves multi-digit ids as they are', () => {
    expect(districtDisplayName('61')).toBe('District 61')
    expect(districtDisplayName('201')).toBe('District 201')
    expect(districtDisplayName('9')).toBe('District 9')
  })

  it('keeps letter districts', () => {
    expect(districtDisplayName('F')).toBe('District F')
  })

  // #3335: U is TI's bucket for clubs in no district, so it isn't "District U".
  it('calls the undistricted bucket "Undistricted", from any spelling', () => {
    expect(districtDisplayName('U')).toBe('Undistricted')
    expect(districtDisplayName(' U ')).toBe('Undistricted')
    expect(districtDisplayName('District U')).toBe('Undistricted')
    expect(districtDisplayName('Undistricted')).toBe('Undistricted')
  })

  it('names any other one-word id the way the old template did', () => {
    expect(districtDisplayName('test-district')).toBe('District test-district')
  })

  it('normalizes a stored "District 09" name the same way', () => {
    expect(districtDisplayName('District 09')).toBe('District 9')
    expect(districtDisplayName('District 61')).toBe('District 61')
    expect(districtDisplayName('District F')).toBe('District F')
  })

  it('capitalizes a lowercase "district 9"', () => {
    expect(districtDisplayName('district 9')).toBe('District 9')
    expect(districtDisplayName('district 09')).toBe('District 9')
  })

  it('splits "District09" instead of prefixing it again', () => {
    expect(districtDisplayName('District09')).toBe('District 9')
    expect(districtDisplayName('District61')).toBe('District 61')
  })

  it('leaves descriptive names and empty input alone', () => {
    expect(districtDisplayName('District 57 Carolinas')).toBe(
      'District 57 Carolinas'
    )
    expect(districtDisplayName('Founders District')).toBe('Founders District')
    expect(districtDisplayName('')).toBe('')
    expect(districtDisplayName(undefined)).toBe('')
  })
})
