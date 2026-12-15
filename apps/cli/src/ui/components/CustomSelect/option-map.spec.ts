import { describe, expect, it } from 'vitest'
import OptionMap from './option-map.js'
import { normalizeFullWidthDigits, normalizeFullWidthSpace } from './input-routing.js'

describe('reference selector dependencies', () => {
  it('links the full option order and preserves independent identities', () => {
    const map = new OptionMap([{ value: 'a', label: 'Same' }, { value: 'b', label: 'Same' }, { value: 'c', label: 'Other' }])
    expect(map.first?.value).toBe('a')
    expect(map.last?.value).toBe('c')
    expect(map.get('b')?.previous?.value).toBe('a')
    expect(map.get('b')?.next?.value).toBe('c')
    expect(map.get('c')?.index).toBe(2)
    expect(new OptionMap([]).first).toBeUndefined()
  })
  it('normalizes full-width terminal selection keys', () => {
    expect(normalizeFullWidthDigits('１２３')).toBe('123')
    expect(normalizeFullWidthSpace('　')).toBe(' ')
  })
})
