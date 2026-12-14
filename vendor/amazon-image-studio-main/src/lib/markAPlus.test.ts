import { describe, it, expect } from 'vitest'
import { getAPlusModuleSpecs, insertAPlusModuleSpecAfter } from './listingPlanner'
describe('Mark uniform A+ templates', () => {
  for (const [type, width, height] of [['standard',970,600],['standard-large',970,600],['premium',1464,600],['mobile',1200,900]] as const) {
    it(`${type}: seven defaults and matching inserted module`, () => {
      const defaults = getAPlusModuleSpecs(type)
      expect(defaults).toHaveLength(7)
      const expanded = insertAPlusModuleSpecAfter(type, defaults, 0)
      expect(expanded).toHaveLength(8)
      expect(expanded.every(s => s.uploadWidth === width && s.uploadHeight === height)).toBe(true)
      expect(new Set(expanded.map(s => s.slot)).size).toBe(8)
    })
  }
})
import { getAPlusModuleGenerationSize, getAPlusPlanGenerationSize } from './listingPlanner'
it('requests exact A+ pixels regardless of 2K/4K and old session sizes', () => {
  for (const [type,size] of [['premium','1464x600'],['mobile','1200x900'],['standard','970x600'],['standard-large','970x600']] as const) {
    for (const spec of getAPlusModuleSpecs(type)) {
      expect(getAPlusModuleGenerationSize(spec, '2K')).toBe(size)
      expect(getAPlusModuleGenerationSize(spec, '4K')).toBe(size)
      expect(getAPlusPlanGenerationSize({slot:spec.slot,uploadSize:'220x220'},'4K')).toBe(size)
    }
  }
})